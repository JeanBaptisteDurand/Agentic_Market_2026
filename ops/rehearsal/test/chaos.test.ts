/**
 * The chaos rehearsal's fault helpers (`ops/rehearsal/src/faults.ts`), offline: a fake `docker` that records
 * every call. The guard is the point: only the fault targets of THIS lane's local network (the tool's compose
 * project, started from this checkout's install, the ids listed at the start) are ever paused or restarted.
 */
import { describe, expect, it } from "vitest";
import { createNetworkFaults, FAULT_TARGETS, parseInspect, refusal, switchableFacilitator, toolPackageDir, waitUntil, type DockerRun } from "../src/faults.ts";
import type { FacilitatorLike } from "../src/facilitator.ts";

const MINE = "/work/ops/rehearsal/.local/tool/node_modules/@hashgraph/hedera-local";

type Fake = { id: string; name: string; service: string; project: string; workingDir: string; state: string };

/** A Docker engine in memory: `ps`, `inspect`, `pause`, `unpause`, `restart`; every call recorded. */
function fakeDocker(containers: Fake[]): { run: DockerRun; calls: string[][]; byName: (n: string) => Fake } {
  const calls: string[][] = [];
  const run: DockerRun = (args) => {
    calls.push(args);
    const [verb, ...rest] = args;
    if (verb === "ps") {
      const filter = rest[rest.indexOf("--filter") + 1] ?? "";
      const project = /com\.docker\.compose\.project=(.*)$/.exec(filter)?.[1];
      return { status: 0, stdout: containers.filter((c) => c.state !== "exited" && (project === undefined || c.project === project)).map((c) => c.id).join("\n") };
    }
    if (verb === "inspect") {
      const found = rest.map((id) => containers.find((c) => c.id === id)).filter((c): c is Fake => c !== undefined);
      return { status: 0, stdout: JSON.stringify(found.map((c) => ({ Id: c.id, Name: `/${c.name}`, State: { Status: c.state }, Config: { Labels: { "com.docker.compose.project": c.project, "com.docker.compose.service": c.service, "com.docker.compose.project.working_dir": c.workingDir } } }))) };
    }
    const id = rest.at(-1)!;
    const c = containers.find((x) => x.id === id);
    if (!c) return { status: 1, stderr: "no such container" };
    if (verb === "pause") c.state = "paused";
    else if (verb === "unpause") c.state = "running";
    else if (verb !== "restart") return { status: 1, stderr: "unknown verb" };
    return { status: 0, stdout: "" };
  };
  return { run, calls, byName: (n) => containers.find((c) => c.name === n)! };
}

function network(): Fake[] {
  const mine = (id: string, name: string, service: string): Fake => ({ id, name, service, project: "hedera-local", workingDir: MINE, state: "running" });
  return [
    mine("r1", "json-rpc-relay", "relay"),
    mine("m1", "mirror-node-rest-internal", "rest"),
    mine("m2", "mirror-node-rest-java-internal", "rest-java"),
    mine("m3", "mirror-node-web3", "web3"),
    mine("i1", "mirror-node-importer", "importer"),
    mine("n1", "network-node", "network-node"),
    mine("d1", "mirror-node-db", "db"),
    // the machine's other projects, one of them named like ours
    { id: "x1", name: "json-rpc-relay-2", service: "relay", project: "hedera-local", workingDir: "/elsewhere/hedera-local", state: "running" },
    { id: "x2", name: "camagru-db", service: "db", project: "camagru", workingDir: "/Users/someone/camagru", state: "running" },
    { id: "x3", name: "relay", service: "relay", project: "other", workingDir: MINE, state: "running" },
  ];
}

describe("the fault guard: only this lane's local network, only the fault targets", () => {
  it("lists the fault targets of this checkout's tool only (never the database, another checkout's network or another project)", () => {
    const d = fakeDocker(network());
    const faults = createNetworkFaults({ run: d.run, workingDir: MINE });
    expect(faults.list()).toEqual({ relay: "json-rpc-relay", rest: "mirror-node-rest-internal", "rest-java": "mirror-node-rest-java-internal", web3: "mirror-node-web3", importer: "mirror-node-importer", "network-node": "network-node" });
  });

  it("pauses and unpauses exactly the target's containers, by id; releaseAll unpauses what is still paused", () => {
    const d = fakeDocker(network());
    const faults = createNetworkFaults({ run: d.run, workingDir: MINE });
    faults.list();
    expect(faults.pause("mirrorReads").sort()).toEqual(["mirror-node-rest-internal", "mirror-node-rest-java-internal", "mirror-node-web3"]);
    expect(faults.pause("relay")).toEqual(["json-rpc-relay"]);
    expect(faults.unpause("relay")).toEqual(["json-rpc-relay"]);
    expect(faults.releaseAll().sort()).toEqual(["mirror-node-rest-internal", "mirror-node-rest-java-internal", "mirror-node-web3"]);
    const touched = d.calls.filter((c) => ["pause", "unpause", "restart"].includes(c[0]!)).map((c) => c.at(-1));
    expect(new Set(touched)).toEqual(new Set(["r1", "m1", "m2", "m3"]));
    for (const id of ["d1", "x1", "x2", "x3"]) expect(touched).not.toContain(id);
    expect(faults.actions).toHaveLength(8);
  });

  it("refuses a container that changed since the start (another project took the name, a new container, another working directory)", () => {
    const containers = network();
    const d = fakeDocker(containers);
    const faults = createNetworkFaults({ run: d.run, workingDir: MINE });
    faults.list();
    d.byName("json-rpc-relay").workingDir = "/elsewhere/hedera-local";
    expect(() => faults.pause("relay")).toThrow(/not started by this lane's tool/);
    d.byName("network-node").project = "someone-else";
    expect(() => faults.restart("consensus")).toThrow(/not in the compose project hedera-local/);
    expect(d.calls.some((c) => c[0] === "pause" || c[0] === "restart")).toBe(false);
  });

  it("refuses everything when nothing was listed (no network of this lane)", () => {
    const d = fakeDocker(network().map((c) => ({ ...c, workingDir: "/elsewhere" })));
    const faults = createNetworkFaults({ run: d.run, workingDir: MINE });
    expect(faults.list()).toEqual({});
    for (const target of Object.keys(FAULT_TARGETS) as Array<keyof typeof FAULT_TARGETS>) expect(() => faults.pause(target)).toThrow(/no container of/);
  });

  it("refusal: names the reason for each kind of container it will not touch", () => {
    const listed = new Map([["relay", "r1"]]);
    const base = { id: "r1", name: "json-rpc-relay", service: "relay", project: "hedera-local", workingDir: MINE, state: "running" };
    expect(refusal(base, { workingDir: MINE, listed })).toBeNull();
    expect(refusal({ ...base, workingDir: `${MINE}/` }, { workingDir: MINE, listed })).toBeNull();
    expect(refusal({ ...base, project: "x" }, { workingDir: MINE, listed })).toMatch(/compose project/);
    expect(refusal({ ...base, service: "db" }, { workingDir: MINE, listed })).toMatch(/not a fault target/);
    expect(refusal({ ...base, id: "r2" }, { workingDir: MINE, listed })).toMatch(/not the container this run listed/);
  });

  it("parseInspect reads the compose labels (missing labels as empty strings)", () => {
    expect(parseInspect(JSON.stringify([{ Id: "a", Name: "/n", State: { Status: "paused" }, Config: { Labels: null } }]))).toEqual([{ id: "a", name: "n", service: "", project: "", workingDir: "", state: "paused" }]);
  });

  it("the tool's folder is the one local-node.sh installs (REHEARSAL_HOME, default ops/rehearsal/.local)", () => {
    expect(toolPackageDir("/x/home/")).toBe("/x/home/tool/node_modules/@hashgraph/hedera-local");
    expect(toolPackageDir()).toMatch(/ops\/rehearsal\/\.local\/tool\/node_modules\/@hashgraph\/hedera-local$/);
  });
});

describe("the facilitator behind a switch", () => {
  function inner(): FacilitatorLike & { settles: number } {
    const self = {
      settles: 0,
      calls: [] as FacilitatorLike["calls"],
      getSupported: async () => ({ kinds: [], extensions: [], signers: {} }),
      verify: async () => ({ isValid: true }),
      settle: async () => {
        self.settles++;
        return { success: true, transaction: `0.0.7@1.${self.settles}`, network: "hedera:testnet" };
      },
    };
    return self;
  }

  it("up: the inner facilitator; down: every call fails before reaching it", async () => {
    const i = inner();
    const f = switchableFacilitator(i);
    await expect(f.settle({}, {})).resolves.toMatchObject({ success: true });
    f.mode = "down";
    await expect(f.verify({}, {})).rejects.toThrow(/unreachable/);
    await expect(f.getSupported()).rejects.toThrow(/unreachable/);
    await expect(f.settle({}, {})).rejects.toThrow(/unreachable/);
    expect(i.settles).toBe(1);
  });

  it("settle-down: verify works, settle fails before submitting; settle-lost: submitted (it lands), the answer lost", async () => {
    const i = inner();
    const f = switchableFacilitator(i);
    f.mode = "settle-down";
    await expect(f.verify({}, {})).resolves.toMatchObject({ isValid: true });
    await expect(f.settle({}, {})).rejects.toThrow();
    expect(i.settles).toBe(0);
    f.mode = "settle-lost";
    await expect(f.settle({}, {})).rejects.toThrow(/lost after submitting/);
    expect(i.settles).toBe(1);
    expect(f.lost).toEqual(["0.0.7@1.1"]);
  });
});

describe("waitUntil", () => {
  it("waitUntil: how long until the probe held (a throwing probe counts as not yet), null past the limit", async () => {
    let t = 0;
    let n = 0;
    const now = () => t;
    const took = await waitUntil(
      async () => {
        t += 1000;
        n++;
        if (n === 1) throw new Error("down");
        return n >= 3;
      },
      { timeoutMs: 10_000, everyMs: 0, now },
    );
    expect(took).toBe(3000);
    t = 0;
    expect(await waitUntil(async () => ((t += 1000), false), { timeoutMs: 2500, everyMs: 0, now })).toBeNull();
  });
});
