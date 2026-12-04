/**
 * The faults of the chaos rehearsal (`run.ts chaos`, docs/chaos.md): what breaks the local network on
 * purpose, and what measures how it comes back.
 *
 * 1. **Containers of the local network** (the relay, the mirror node's read side or its importer, the
 *    consensus node): paused, unpaused, restarted. A container is touched only when every check holds,
 *    re-read from Docker right before each action:
 *    - it belongs to the compose project of the tool (`com.docker.compose.project=hedera-local`);
 *    - that project was started from THIS lane's install of the tool (`com.docker.compose.project.working_dir`
 *      = the hedera-local package under this checkout's `REHEARSAL_HOME`): another checkout's network, or
 *      another project that happens to be called `hedera-local`, is refused;
 *    - its compose service is one of the fault targets below (never a database, never a container of the
 *      machine's other projects, whatever its name);
 *    - it is the same container (id) the run listed when it started: a container created since is refused.
 *    Every container paused by this run is unpaused at the end, even after a failure (`releaseAll`).
 * 2. **The facilitator** (in process, `facilitator.ts`): a switch in front of it ("up", "down": every call
 *    fails as a network error; "settle-down": `/verify` works, `/settle` fails before anything is sent;
 *    "settle-lost": the real settlement is sent and lands on Hedera, then its answer is lost on the way back,
 *    the case of a hosted facilitator that times out after submitting).
 * 3. **Recovery time**: `waitUntil` asks a probe until it holds, and says how long it took.
 */
import { spawnSync } from "node:child_process";
import { REHEARSAL_DIR } from "./env.ts";
import type { FacilitatorLike } from "./facilitator.ts";

/** The tool's compose project (local-node.sh's TOOL_PROJECT). */
export const TOOL_PROJECT = "hedera-local";

/** The compose services a fault may touch, by what they are. Nothing else is ever paused or restarted. */
export const FAULT_TARGETS = {
  /** The JSON-RPC relay (container `json-rpc-relay`). */
  relay: ["relay"],
  /** The mirror node's read side: its REST API (Node and Java) and its web3 API (what the relay's `eth_call` runs on). */
  mirrorReads: ["rest", "rest-java", "web3"],
  /** The mirror node's importer: the read side keeps answering, more and more behind. */
  mirrorImporter: ["importer"],
  consensus: ["network-node"],
} as const;
export type FaultTarget = keyof typeof FAULT_TARGETS;

const ALLOWED_SERVICES: ReadonlySet<string> = new Set(Object.values(FAULT_TARGETS).flat());

/** The folder of this lane's installed tool: the compose project's working directory. */
export function toolPackageDir(home = process.env["REHEARSAL_HOME"] ?? `${REHEARSAL_DIR}.local`): string {
  return `${home.replace(/\/+$/, "")}/tool/node_modules/@hashgraph/hedera-local`;
}

export type DockerRun = (args: string[]) => { status: number | null; stdout?: string | null; stderr?: string | null };
const realDocker: DockerRun = (args) => spawnSync("docker", args, { encoding: "utf8", timeout: 180_000 });

/** One container of the local network, as Docker describes it. */
export type NetworkContainer = { id: string; name: string; service: string; project: string; workingDir: string; state: string };

/** Parses `docker inspect` JSON into the fields the guard reads (missing labels as empty strings). */
export function parseInspect(text: string): NetworkContainer[] {
  const list = JSON.parse(text) as Array<{ Id?: string; Name?: string; State?: { Status?: string }; Config?: { Labels?: Record<string, string> | null } }>;
  return list.map((c) => {
    const labels = c.Config?.Labels ?? {};
    return {
      id: c.Id ?? "",
      name: (c.Name ?? "").replace(/^\//, ""),
      service: labels["com.docker.compose.service"] ?? "",
      project: labels["com.docker.compose.project"] ?? "",
      workingDir: labels["com.docker.compose.project.working_dir"] ?? "",
      state: c.State?.Status ?? "",
    };
  });
}

/** Why the guard refuses to touch this container (null: it may). */
export function refusal(c: NetworkContainer, expected: { workingDir: string; listed: ReadonlyMap<string, string> }): string | null {
  if (c.project !== TOOL_PROJECT) return `${c.name} is not in the compose project ${TOOL_PROJECT} (project "${c.project}")`;
  if (c.workingDir.replace(/\/+$/, "") !== expected.workingDir.replace(/\/+$/, "")) return `${c.name} was not started by this lane's tool (${c.workingDir || "no working directory"})`;
  if (!ALLOWED_SERVICES.has(c.service)) return `${c.name} (service "${c.service}") is not a fault target`;
  if (expected.listed.get(c.service) !== c.id) return `${c.name} is not the container this run listed at its start`;
  return null;
}

/**
 * The containers of this lane's local network, and the only actions the chaos run may take on them.
 * `list()` is called once at the start of the run: the ids it finds are the only ones ever touched.
 */
export function createNetworkFaults(options: { run?: DockerRun; workingDir?: string } = {}) {
  const run = options.run ?? realDocker;
  const workingDir = options.workingDir ?? toolPackageDir();
  /** service -> container id, as listed at the start. */
  const listed = new Map<string, string>();
  const paused = new Set<string>();
  const actions: string[] = [];

  function inspect(ids: string[]): NetworkContainer[] {
    if (ids.length === 0) return [];
    const r = run(["inspect", ...ids]);
    if (r.status !== 0) throw new Error(`docker inspect failed: ${(r.stderr ?? "").slice(0, 200)}`);
    return parseInspect(r.stdout ?? "[]");
  }

  /** The services of `target`, re-checked right now (refuses with the reason). */
  function containersOf(target: FaultTarget): NetworkContainer[] {
    const ids = FAULT_TARGETS[target].map((s) => listed.get(s)).filter((x): x is string => x !== undefined);
    if (ids.length === 0) throw new Error(`no container of ${target} was listed at the start`);
    const found = inspect(ids);
    for (const c of found) {
      const why = refusal(c, { workingDir, listed });
      if (why !== null) throw new Error(`refused: ${why}`);
    }
    return found;
  }

  function act(verb: "pause" | "unpause" | "restart", c: NetworkContainer): void {
    const r = run(verb === "restart" ? ["restart", "--time", "10", c.id] : [verb, c.id]);
    if (r.status !== 0) throw new Error(`docker ${verb} ${c.name} failed: ${(r.stderr ?? "").slice(0, 200)}`);
    actions.push(`${new Date().toISOString()} ${verb} ${c.name}`);
  }

  return {
    actions,
    /** Lists the fault targets of this lane's network (compose project + working directory); returns service -> name. */
    list(): Record<string, string> {
      const r = run(["ps", "-q", "--filter", `label=com.docker.compose.project=${TOOL_PROJECT}`]);
      if (r.status !== 0) throw new Error("docker ps failed");
      const ids = (r.stdout ?? "").split("\n").map((x) => x.trim()).filter((x) => x !== "");
      const out: Record<string, string> = {};
      for (const c of inspect(ids)) {
        if (c.project !== TOOL_PROJECT || c.workingDir.replace(/\/+$/, "") !== workingDir.replace(/\/+$/, "") || !ALLOWED_SERVICES.has(c.service)) continue;
        listed.set(c.service, c.id);
        out[c.service] = c.name;
      }
      return out;
    },
    pause(target: FaultTarget): string[] {
      const cs = containersOf(target).filter((c) => c.state === "running");
      for (const c of cs) {
        act("pause", c);
        paused.add(c.id);
      }
      return cs.map((c) => c.name);
    },
    unpause(target: FaultTarget): string[] {
      const cs = containersOf(target).filter((c) => c.state === "paused");
      for (const c of cs) {
        act("unpause", c);
        paused.delete(c.id);
      }
      return cs.map((c) => c.name);
    },
    restart(target: FaultTarget): string[] {
      const cs = containersOf(target);
      for (const c of cs) act("restart", c);
      return cs.map((c) => c.name);
    },
    /** Unpauses everything this run paused (the end of the run, even after a failure). */
    releaseAll(): string[] {
      const ids = [...paused];
      const done: string[] = [];
      for (const c of inspect(ids)) {
        if (refusal(c, { workingDir, listed }) !== null || c.state !== "paused") continue;
        act("unpause", c);
        done.push(c.name);
      }
      paused.clear();
      return done;
    },
  };
}
export type NetworkFaults = ReturnType<typeof createNetworkFaults>;

export type FacilitatorMode = "up" | "down" | "settle-down" | "settle-lost";

/** A network error, as a hosted facilitator that does not answer gives one. */
export class FacilitatorDownError extends Error {
  override name = "FacilitatorDownError";
}

/**
 * The facilitator behind a switch. Its `calls` are the inner facilitator's (what really reached it), plus
 * one `lost` entry per settlement whose answer the switch dropped (it landed on Hedera).
 */
export function switchableFacilitator(inner: FacilitatorLike): FacilitatorLike & { mode: FacilitatorMode; lost: string[] } {
  const self = {
    mode: "up" as FacilitatorMode,
    lost: [] as string[],
    calls: inner.calls,
    async getSupported() {
      if (self.mode === "down") throw new FacilitatorDownError("facilitator unreachable (chaos)");
      return inner.getSupported();
    },
    async verify(payload: unknown, requirements: unknown) {
      if (self.mode === "down") throw new FacilitatorDownError("facilitator unreachable (chaos)");
      return inner.verify(payload, requirements);
    },
    async settle(payload: unknown, requirements: unknown) {
      if (self.mode === "down" || self.mode === "settle-down") throw new FacilitatorDownError("facilitator unreachable (chaos)");
      const r = await inner.settle(payload, requirements);
      if (self.mode === "settle-lost") {
        // sent and settled on Hedera; the answer never comes back to the machine
        if (r.transaction) self.lost.push(r.transaction);
        throw new FacilitatorDownError("facilitator answer lost after submitting (chaos)");
      }
      return r;
    },
  };
  return self;
}

/** Asks `probe` every `everyMs` until it returns true or `timeoutMs` passes; how long it took (null: never). */
export async function waitUntil(probe: () => Promise<boolean>, options: { timeoutMs: number; everyMs?: number; now?: () => number }): Promise<number | null> {
  const now = options.now ?? Date.now;
  const started = now();
  for (;;) {
    let ok = false;
    try {
      ok = await probe();
    } catch {
      ok = false;
    }
    if (ok) return now() - started;
    if (now() - started >= options.timeoutMs) return null;
    await new Promise((r) => setTimeout(r, options.everyMs ?? 2000));
  }
}
