/**
 * The compose of a sealed skill machine (operator side; spec S5 § 3, I3, I13, I14), built on the
 * deploy lane's helpers (`@am/enclave-deploy`: the hardened service template, the app-compose,
 * the I14 checks), with what a skill adds:
 *
 * - **gate** (our image, by digest): dstack's socket, the network, `/in` writable, `/out` and
 *   `/ctl` read-only; the gate config and the manifest's exact bytes in its environment (measured);
 * - **worker** (the image the verifier built from the creator's source, by digest, I13):
 *   `network_mode: none` (no interface but loopback, so no DNS either), no socket of any kind,
 *   `/in` read-only, `/out` and `/ctl` writable and nothing else, read-only root, Docker's init.
 *   The supervisor starts as root with three capabilities only (KILL, SETUID, SETGID: to sweep
 *   the container and to run the creator's command as 10001, with none); memory, CPU and process
 *   limits; no secret in its environment (I3);
 * - the three shared folders are tmpfs volumes (in memory, never on disk), owned by the side that
 *   writes them: `jobs-in` by the gate's user (1000), `jobs-out` by the command's (10001),
 *   `jobs-ctl` by the supervisor's (root): the command can never write a done report.
 *
 * `checkSkillCompose` re-reads a compose (ours, or the one a machine serves in `/attestation`) and
 * refuses anything that would let the worker reach a network or the gate's files.
 */
import { appComposeFor, checkAppCompose, checkDockerCompose, deterministicJson, dockerComposeYaml, ComposeError, DEFAULT_PORT } from "@am/enclave-deploy";
import { getComposeHash } from "@phala/dstack-sdk/get-compose-hash";
import type { Hex } from "viem";
import { parse, stringify } from "yaml";
import { COMMAND_UID, SUPERVISOR_UID } from "../worker/supervisor.ts";
import { loadSkill } from "./config.ts";

export const GATE_UID = 1000;
/** The user of the creator's command (the supervisor runs it under this user). */
export const WORKER_UID = COMMAND_UID;
export { SUPERVISOR_UID };
/** The worker container's capabilities: all dropped, then these three for the supervisor only. */
export const WORKER_CAPS = ["KILL", "SETGID", "SETUID"] as const;
/**
 * The shared folders. `nocopy`: Docker never fills a volume from the image's folder at that path,
 * nor gives the volume that folder's owner (an image with a root-owned `/in` would otherwise take
 * `/in` from the gate); the tmpfs options alone set each owner.
 */
export const GATE_VOLUMES = ["/var/run/dstack.sock:/var/run/dstack.sock", "jobs-in:/in:nocopy", "jobs-out:/out:ro,nocopy", "jobs-ctl:/ctl:ro,nocopy"] as const;
export const WORKER_VOLUMES = ["jobs-in:/in:ro,nocopy", "jobs-out:/out:nocopy", "jobs-ctl:/ctl:nocopy"] as const;

/** Settings passed encrypted, not measured (the same list as the deploy lane's). */
const OPTIONAL_SECRETS = ["PUBLIC_URL", "HEDERA_JSON_RPC_BACKUP_URL", "MACHINE_OPERATOR"];

export type SkillMachineComposeInput = {
  /** The CVM name at Phala. */
  name: string;
  imageVersion: string;
  enclaveRegistry: string;
  skillRegistry: string;
  /** The gate image (`@am/skill-base` built with enclave/deploy/docker/machine.Dockerfile), by digest. */
  gateImage: string;
  /** The worker image the verifier built from source (I13), by digest. */
  workerImage: string;
  /** The gate config (`skills/<id>/machine/gate.json`). */
  gateConfig: unknown;
  /** The manifest's exact bytes (the ones registered on `SkillRegistry`). */
  manifestBytes: Uint8Array;
  /** The inference gateway (video-cut's plan). */
  gatewayUrl?: string;
  publicUrl?: string;
  port?: number;
  facilitatorUrls?: string[];
  /** Non-secret settings of the worker's command (`SKILL_WORKER_ENV`), for example the attacker's origin of trapped-demo. */
  workerEnv?: Record<string, string>;
  limits?: { memory?: string; cpus?: number; pids?: number; inSize?: string; outSize?: string };
};

export type BuiltSkillCompose = {
  role: string;
  dockerCompose: string;
  appCompose: Record<string, unknown>;
  appComposeJson: string;
  composeHash: Hex;
  check: { ok: boolean; errors: string[]; warnings: string[] };
};

const SIZE = /^\d{1,5}[km]$/;

function todo(name: string, value: string): string {
  if (/todo/i.test(value)) throw new ComposeError(`${name} is still a TODO`);
  return value;
}

export function skillMachineCompose(input: SkillMachineComposeInput): BuiltSkillCompose {
  const skill = loadSkill(input.gateConfig, input.manifestBytes);
  const role = `skill:${skill.manifest.name}`;
  for (const [name, value] of [["enclaveRegistry", input.enclaveRegistry], ["skillRegistry", input.skillRegistry]] as const) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(todo(name, value))) throw new ComposeError(`${name} must be an address`);
  }
  if (skill.config.driver === "video-cut" && !input.gatewayUrl) throw new ComposeError("gatewayUrl is needed by the video-cut driver");
  const port = input.port ?? DEFAULT_PORT;
  const limits = { memory: "1536m", cpus: 1.5, pids: 256, inSize: "96m", outSize: "256m", ...input.limits };
  for (const size of [limits.memory, limits.inSize, limits.outSize]) if (!SIZE.test(size)) throw new ComposeError(`not a size: ${size}`);
  const secrets = OPTIONAL_SECRETS.filter((s) => !(s === "PUBLIC_URL" && input.publicUrl));
  const gateEnv: Record<string, string> = {
    PORT: String(port),
    IMAGE_VERSION: todo("imageVersion", input.imageVersion),
    ENCLAVE_REGISTRY: input.enclaveRegistry.toLowerCase(),
    SKILL_REGISTRY: input.skillRegistry.toLowerCase(),
    SKILL_GATE_CONFIG: JSON.stringify(skill.config, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v)),
    SKILL_MANIFEST_B64: Buffer.from(input.manifestBytes).toString("base64"),
    SKILL_IN_DIR: "/in",
    SKILL_OUT_DIR: "/out",
    SKILL_CTL_DIR: "/ctl",
    ...(input.gatewayUrl ? { GATEWAY_URL: todo("gatewayUrl", input.gatewayUrl) } : {}),
    ...(input.publicUrl ? { PUBLIC_URL: todo("publicUrl", input.publicUrl) } : {}),
    ...(input.facilitatorUrls ? { FACILITATOR_URLS: input.facilitatorUrls.join(",") } : {}),
    ...Object.fromEntries(secrets.map((n) => [n, `\${${n}}`])),
  };
  const workerEnv: Record<string, string> = {
    SKILL_WORKER_TIMEOUT_MS: String(skill.config.worker.timeoutMs),
    ...(input.workerEnv && Object.keys(input.workerEnv).length > 0 ? { SKILL_WORKER_ENV: JSON.stringify(input.workerEnv) } : {}),
  };
  for (const [name, value] of Object.entries(input.workerEnv ?? {})) {
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(name)) throw new ComposeError(`not an environment name: ${name}`);
    if (value.includes("${")) throw new ComposeError("the worker's environment takes no secret reference");
    todo(name, value);
  }
  const base = parse(
    dockerComposeYaml({
      gate: { image: todo("gateImage", input.gateImage), ports: [`${port}:${port}`], environment: gateEnv, volumes: [...GATE_VOLUMES] },
      worker: { image: todo("workerImage", input.workerImage), networkNone: true, environment: workerEnv, volumes: [...WORKER_VOLUMES] },
    }),
  ) as { services: Record<string, Record<string, unknown>> };
  const worker = base.services["worker"]!;
  Object.assign(worker, { user: `${SUPERVISOR_UID}:${SUPERVISOR_UID}`, cap_add: [...WORKER_CAPS], init: true, mem_limit: limits.memory, memswap_limit: limits.memory, cpus: limits.cpus, pids_limit: limits.pids });
  const doc = {
    services: base.services,
    volumes: {
      "jobs-in": { driver: "local", driver_opts: { type: "tmpfs", device: "tmpfs", o: `size=${limits.inSize},uid=${GATE_UID},gid=${GATE_UID},mode=0755` } },
      "jobs-out": { driver: "local", driver_opts: { type: "tmpfs", device: "tmpfs", o: `size=${limits.outSize},uid=${WORKER_UID},gid=${WORKER_UID},mode=0755` } },
      "jobs-ctl": { driver: "local", driver_opts: { type: "tmpfs", device: "tmpfs", o: `size=1m,uid=${SUPERVISOR_UID},gid=${SUPERVISOR_UID},mode=0755` } },
    },
  };
  const dockerCompose = stringify(doc, { lineWidth: 0 });
  const appCompose = appComposeFor(input.name, dockerCompose, secrets);
  const app = checkAppCompose(appCompose, { role });
  const docker = checkDockerCompose(dockerCompose, { role });
  const ours = checkSkillCompose(dockerCompose);
  return {
    role,
    dockerCompose,
    appCompose,
    appComposeJson: deterministicJson(appCompose),
    composeHash: `0x${getComposeHash(appCompose as Parameters<typeof getComposeHash>[0])}`,
    check: {
      ok: app.ok && docker.ok && ours.ok,
      errors: [...new Set([...app.errors, ...docker.errors, ...ours.errors])],
      warnings: [...new Set([...app.warnings, ...docker.warnings])],
    },
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The only keys the worker service may have (an allowlist: anything else is refused). */
const WORKER_KEYS = new Set(["image", "restart", "network_mode", "environment", "volumes", "read_only", "tmpfs", "cap_drop", "cap_add", "security_opt", "logging", "user", "init", "mem_limit", "memswap_limit", "cpus", "pids_limit"]);
/** The only environment of the worker container: the supervisor's time limit and the command's own settings. */
const WORKER_ENV_KEYS = new Set(["SKILL_WORKER_TIMEOUT_MS", "SKILL_WORKER_ENV"]);
/** The worker's logs stay in the machine (the deploy lane's template); no other driver (some send them over a network). */
const WORKER_LOGGING = { driver: "json-file", options: { "max-size": "10m", "max-file": "3" } };
/** Keys the gate service may not have: our image runs our entry point, with no extra power. */
const GATE_FORBIDDEN = ["entrypoint", "command", "network_mode", "privileged", "cap_add", "pid", "ipc", "devices", "volumes_from", "user", "userns_mode", "runtime"];

/** Checks the worker's environment: only our two keys, no secret reference, valid values. */
function checkWorkerEnv(env: unknown, errors: string[]): void {
  if (env === undefined) return;
  if (!isObject(env)) {
    errors.push("worker: environment must be a mapping");
    return;
  }
  for (const [key, value] of Object.entries(env)) {
    if (!WORKER_ENV_KEYS.has(key)) errors.push(`worker: environment ${key} is not allowed (only ${[...WORKER_ENV_KEYS].join(", ")})`);
    if (typeof value !== "string" || value.includes("${")) errors.push("worker: no secret in its environment");
  }
  const timeout = env["SKILL_WORKER_TIMEOUT_MS"];
  if (timeout !== undefined && !(typeof timeout === "string" && /^\d{4,6}$/.test(timeout) && Number(timeout) >= 1_000 && Number(timeout) <= 600_000)) {
    errors.push("worker: SKILL_WORKER_TIMEOUT_MS must be 1000 to 600000");
  }
  const extra = env["SKILL_WORKER_ENV"];
  if (extra !== undefined) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(String(extra));
    } catch {
      // refused below
    }
    if (!isObject(parsed) || !Object.values(parsed).every((v) => typeof v === "string")) errors.push("worker: SKILL_WORKER_ENV must be a JSON object of strings");
    else {
      for (const name of Object.keys(parsed)) {
        if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(name) || name.startsWith("SKILL_WORKER_") || name.startsWith("SKILL_BASE_")) errors.push(`worker: SKILL_WORKER_ENV may not set ${name}`);
      }
    }
  }
}

/**
 * The skill's own checks on a docker compose (beyond I14): I3 for the worker, the supervisor's
 * clean-up out of the command's reach, and nothing shared with the gate but the three folders.
 * The worker service is checked against an allowlist of keys and exact values (no `entrypoint`
 * or `command`, which would skip the supervisor; no extra `security_opt`, which could turn off
 * seccomp or AppArmor; no `shm_size`, `ipc`, `runtime`, `group_add`…). Errors name the rule broken.
 */
export function checkSkillCompose(text: string): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return { ok: false, errors: ["not valid YAML"] };
  }
  if (!isObject(doc) || !isObject(doc["services"])) return { ok: false, errors: ["no services"] };
  for (const key of Object.keys(doc)) if (key !== "services" && key !== "volumes") errors.push(`top level: ${key} is not allowed`);
  const services = doc["services"];
  const names = Object.keys(services).sort();
  if (names.join(",") !== "gate,worker") errors.push(`a skill machine has exactly two services, gate and worker (found ${names.join(", ")})`);
  const worker = services["worker"];
  const gate = services["gate"];
  if (isObject(worker)) {
    for (const key of Object.keys(worker)) if (!WORKER_KEYS.has(key)) errors.push(`worker: ${key} is not allowed`);
    if (worker["network_mode"] !== "none") errors.push("worker: network_mode must be none (I3)");
    if (!sameJson(worker["volumes"], [...WORKER_VOLUMES])) errors.push(`worker: its volumes must be exactly ${WORKER_VOLUMES.join(", ")} (no socket, no other folder)`);
    if (worker["read_only"] !== true) errors.push("worker: read_only must be true");
    if (worker["init"] !== true) errors.push("worker: init must be true (Docker's init as PID 1)");
    if (worker["restart"] !== undefined && worker["restart"] !== "unless-stopped") errors.push("worker: restart must be unless-stopped");
    const tmpfs = worker["tmpfs"];
    if (tmpfs !== undefined && !(Array.isArray(tmpfs) && tmpfs.length === 1 && typeof tmpfs[0] === "string" && /^\/tmp:size=\d{1,5}[km]$/.test(tmpfs[0]))) errors.push("worker: tmpfs may only be /tmp with a size");
    if (!sameJson(worker["cap_drop"], ["ALL"])) errors.push("worker: cap_drop must be exactly ALL");
    const added = worker["cap_add"];
    if (!Array.isArray(added) || [...added].sort().join(",") !== WORKER_CAPS.join(",")) errors.push(`worker: cap_add must be exactly ${WORKER_CAPS.join(", ")} (the supervisor's)`);
    if (!sameJson(worker["security_opt"], ["no-new-privileges:true"])) errors.push("worker: security_opt must be exactly no-new-privileges:true (no seccomp, AppArmor or systempaths change)");
    if (worker["logging"] !== undefined && !sameJson(worker["logging"], WORKER_LOGGING)) errors.push("worker: logging must stay json-file in the machine");
    if (worker["user"] !== `${SUPERVISOR_UID}:${SUPERVISOR_UID}`) errors.push(`worker: user must be ${SUPERVISOR_UID}:${SUPERVISOR_UID} (the supervisor runs the command as ${WORKER_UID})`);
    for (const key of ["mem_limit", "cpus", "pids_limit"]) if (worker[key] === undefined) errors.push(`worker: ${key} must be set`);
    for (const key of ["mem_limit", "memswap_limit"]) if (worker[key] !== undefined && !(typeof worker[key] === "string" && SIZE.test(worker[key]))) errors.push(`worker: ${key} must be a size`);
    if (worker["cpus"] !== undefined && !(typeof worker["cpus"] === "number" && worker["cpus"] > 0 && worker["cpus"] <= 16)) errors.push("worker: cpus must be a number from 0 to 16");
    if (worker["pids_limit"] !== undefined && !(Number.isInteger(worker["pids_limit"]) && (worker["pids_limit"] as number) > 0 && (worker["pids_limit"] as number) <= 4096)) errors.push("worker: pids_limit must be 1 to 4096");
    checkWorkerEnv(worker["environment"], errors);
    if (typeof worker["image"] !== "string" || !/@sha256:[0-9a-f]{64}$/.test(worker["image"])) errors.push("worker: image must be pinned by its sha256 digest (I13)");
  } else {
    errors.push("no worker service");
  }
  if (isObject(gate)) {
    if (!sameJson(gate["volumes"], [...GATE_VOLUMES])) errors.push(`gate: its volumes must be exactly ${GATE_VOLUMES.join(", ")}`);
    for (const key of GATE_FORBIDDEN) if (gate[key] !== undefined) errors.push(`gate: ${key} is not allowed`);
    if (!sameJson(gate["security_opt"], ["no-new-privileges:true"])) errors.push("gate: security_opt must be exactly no-new-privileges:true");
  } else {
    errors.push("no gate service");
  }
  const volumes = doc["volumes"];
  const tmpfsVolume = (name: string, uid: number) => {
    const v = isObject(volumes) ? volumes[name] : undefined;
    const opts = isObject(v) && isObject(v["driver_opts"]) ? v["driver_opts"] : null;
    const exact = new RegExp(`^size=\\d{1,5}[km],uid=${uid},gid=${uid},mode=0755$`);
    const ok = isObject(v) && Object.keys(v).sort().join(",") === "driver,driver_opts" && v["driver"] === "local" && opts !== null
      && Object.keys(opts).sort().join(",") === "device,o,type" && opts["type"] === "tmpfs" && opts["device"] === "tmpfs" && typeof opts["o"] === "string" && exact.test(opts["o"]);
    if (!ok) errors.push(`volume ${name}: a local tmpfs owned by ${uid}, mode 0755, nothing else`);
  };
  tmpfsVolume("jobs-in", GATE_UID);
  tmpfsVolume("jobs-out", WORKER_UID);
  tmpfsVolume("jobs-ctl", SUPERVISOR_UID);
  if (!isObject(volumes) || Object.keys(volumes).sort().join(",") !== "jobs-ctl,jobs-in,jobs-out") errors.push("only the volumes jobs-in, jobs-out and jobs-ctl");
  return { ok: errors.length === 0, errors };
}
