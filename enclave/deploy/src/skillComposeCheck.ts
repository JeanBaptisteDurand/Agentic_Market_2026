/**
 * The skill machine's own compose checks (spec S5 § 3; I3, I13, I14), run on top of the I14
 * checks by `checkDockerCompose` for every compose of a `skill:<id>` role, or with a `gate` or
 * `worker` service: so the deploy wrapper, the admission script (on the app-compose a VM
 * measured) and `@am/skill-base/compose` (which builds it) all run them, and none can skip them.
 *
 * - The worker service is checked against an allowlist of keys and exact values: no network
 *   (I3), only the three shared folders, read-only root, the supervisor's three capabilities, no
 *   `entrypoint` or `command` (they would skip the supervisor), no extra `security_opt`, limits.
 * - The gate: exactly its four volumes, no entry point override nor extra power.
 * - The three shared folders are tmpfs volumes owned by their writer.
 * - The binding (`checkSkillComposeBinding`): the manifest in the gate's measured environment
 *   names the role's skill, agrees with the gate config, and names the worker image the compose
 *   runs (unless the manifest still has a placeholder image: a warning).
 */
import { readCompose } from "./composeRead.ts";

/** The gate's user (the image's `node`). */
export const GATE_UID = 1000;
/** The supervisor's user in the worker container (root, three capabilities only). */
export const SUPERVISOR_UID = 0;
/** The user of the creator's command (the supervisor runs it under this user, no capability). */
export const COMMAND_UID = 10001;
/** The owner of `/out` (`jobs-out`): the command's user. */
export const WORKER_UID = COMMAND_UID;
/** The worker container's capabilities: all dropped, then these three for the supervisor only. */
export const WORKER_CAPS = ["KILL", "SETGID", "SETUID"] as const;
/**
 * The shared folders. `nocopy`: Docker never fills a volume from the image's folder at that path,
 * nor gives the volume that folder's owner (an image with a root-owned `/in` would otherwise take
 * `/in` from the gate); the tmpfs options alone set each owner.
 */
export const GATE_VOLUMES = ["/var/run/dstack.sock:/var/run/dstack.sock", "jobs-in:/in:nocopy", "jobs-out:/out:ro,nocopy", "jobs-ctl:/ctl:ro,nocopy"] as const;
export const WORKER_VOLUMES = ["jobs-in:/in:ro,nocopy", "jobs-out:/out:nocopy", "jobs-ctl:/ctl:nocopy"] as const;
/** A compose size (`96m`, `512k`), never zero: Docker's `mem_limit` and tmpfs's `size` read 0 as no limit. */
export const COMPOSE_SIZE = /^[1-9]\d{0,4}[km]$/;
const SIZE = COMPOSE_SIZE;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The only keys the worker service may have (an allowlist: anything else is refused). */
const WORKER_KEYS = new Set(["image", "restart", "network_mode", "environment", "volumes", "read_only", "tmpfs", "cap_drop", "cap_add", "security_opt", "logging", "user", "init", "mem_limit", "memswap_limit", "cpus", "pids_limit"]);
/** The only environment of the worker container: the supervisor's time limit and the command's own settings. */
const WORKER_ENV_KEYS = new Set(["SKILL_WORKER_TIMEOUT_MS", "SKILL_WORKER_ENV"]);
/** The worker's logs stay in the machine (the deploy lane's template); no other driver (some send them over a network). */
const WORKER_LOGGING = { driver: "json-file", options: { "max-size": "10m", "max-file": "3" } } as const;

/** True when `value` is a mapping with exactly the keys of `expected`, in any order, each with exactly its value. */
function sameMapping(value: unknown, expected: Readonly<Record<string, string>>): boolean {
  if (!isObject(value)) return false;
  const keys = Object.keys(value).sort();
  const wanted = Object.keys(expected).sort();
  return keys.length === wanted.length && keys.every((k, i) => k === wanted[i] && value[k] === expected[k]);
}

/** The worker's logging, compared by value whatever the key order: exactly `WORKER_LOGGING`, nothing else. */
function isWorkerLogging(value: unknown): boolean {
  if (!isObject(value)) return false;
  const keys = Object.keys(value).sort();
  return keys.join(",") === "driver,options" && value["driver"] === WORKER_LOGGING.driver && sameMapping(value["options"], WORKER_LOGGING.options);
}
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
    // any `$`: Docker Compose interpolates `$NAME` as well as `${NAME}` (red team goal 7)
    if (typeof value !== "string" || value.includes("$")) errors.push("worker: no secret in its environment (no $ at all)");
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
  const read = readCompose(text);
  if (read === null) return { ok: false, errors: ["not valid YAML"] };
  // an explicit tag (`!reset`), a directive, a parser warning or a merge key: refused, as for I14
  const errors: string[] = [...read.errors];
  const doc = read.doc;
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
    if (tmpfs !== undefined && !(Array.isArray(tmpfs) && tmpfs.length === 1 && typeof tmpfs[0] === "string" && /^\/tmp:size=[1-9]\d{0,4}[km]$/.test(tmpfs[0]))) errors.push("worker: tmpfs may only be /tmp with a size");
    if (!sameJson(worker["cap_drop"], ["ALL"])) errors.push("worker: cap_drop must be exactly ALL");
    const added = worker["cap_add"];
    if (!Array.isArray(added) || [...added].sort().join(",") !== WORKER_CAPS.join(",")) errors.push(`worker: cap_add must be exactly ${WORKER_CAPS.join(", ")} (the supervisor's)`);
    if (!sameJson(worker["security_opt"], ["no-new-privileges:true"])) errors.push("worker: security_opt must be exactly no-new-privileges:true (no seccomp, AppArmor or systempaths change)");
    if (worker["logging"] !== undefined && !isWorkerLogging(worker["logging"])) errors.push("worker: logging must stay json-file in the machine");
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
    const exact = new RegExp(`^size=[1-9]\\d{0,4}[km],uid=${uid},gid=${uid},mode=0755$`);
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

/** A manifest image that is not a real one yet (`*.invalid/…`, or 64 zeros): the verifier has not built it. */
export const PLACEHOLDER_IMAGE = /\.invalid\/|@sha256:0{64}$/;

/**
 * The binding between the compose and its skill: the manifest in the gate's measured environment
 * (`SKILL_MANIFEST_B64`, the bytes whose keccak256 the gate finds on `SkillRegistry`, I5) is this
 * role's skill, the gate config (`SKILL_GATE_CONFIG`) names the same id and version, and the worker
 * image is the manifest's `image` (the verifier's, I13). A placeholder manifest image is a warning.
 */
export function checkSkillComposeBinding(text: string, role?: string): { ok: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  // the tag refusals are checkSkillCompose's (this one only reads the binding)
  const read = readCompose(text);
  if (read === null) return { ok: false, errors: ["not valid YAML"], warnings };
  const doc = read.doc;
  const services = isObject(doc) && isObject(doc["services"]) ? doc["services"] : {};
  const gate = services["gate"];
  const worker = services["worker"];
  const env = isObject(gate) && isObject(gate["environment"]) ? gate["environment"] : {};
  let manifest: Record<string, unknown> | null = null;
  try {
    const decoded = JSON.parse(Buffer.from(String(env["SKILL_MANIFEST_B64"] ?? ""), "base64").toString("utf8")) as unknown;
    if (isObject(decoded)) manifest = decoded;
  } catch {
    // reported below
  }
  if (manifest === null) return { ok: false, errors: ["gate: SKILL_MANIFEST_B64 must hold the skill's manifest (base64 of its JSON)"], warnings };
  const id = typeof manifest["name"] === "string" ? manifest["name"] : null;
  const version = typeof manifest["version"] === "string" ? manifest["version"] : null;
  if (role !== undefined && role !== `skill:${id}`) errors.push(`the manifest is skill:${String(id)}, not ${role}`);
  let config: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(String(env["SKILL_GATE_CONFIG"] ?? "")) as unknown;
    if (isObject(parsed)) config = parsed;
  } catch {
    // reported below
  }
  if (config === null) errors.push("gate: SKILL_GATE_CONFIG must be the gate config (JSON)");
  else if (config["skill"] !== id || config["version"] !== version) errors.push("gate: the gate config and the manifest name different skills");
  const image = isObject(worker) ? worker["image"] : undefined;
  const declared = manifest["image"];
  if (typeof declared !== "string") errors.push("the manifest has no image");
  else if (PLACEHOLDER_IMAGE.test(declared)) warnings.push("the manifest's image is still a placeholder: the worker image is bound by the compose hash only (SkillRegistry imageId)");
  else if (declared !== image) errors.push("worker: its image is not the manifest's image (the one the verifier built, I13)");
  return { ok: errors.length === 0, errors, warnings };
}
