/**
 * The I14 checks on a machine's compose (spec S2 § 3 step 1, § 4 and § 5; ARCHITECTURE I14):
 * run on the compose we build, and again by the admission script on the app-compose a VM
 * actually measured (served in its `/attestation`), before `allowImage` and `admit`.
 *
 * Errors (the compose is never allowed):
 * - `public_logs` and `public_sysinfo` not `false`; `public_tcbinfo` not `true`;
 * - any service with `privileged: true`, `pid: host`, `network_mode: host` or `uts: host` (the four
 *   marks of Phala's `dev-box`, the SSH container that `phala deploy --dev-os` adds), or `ipc: host`;
 * - a service named `dev-box`, a published port 22, a mounted Docker socket;
 * - an image not pinned by its sha256 digest;
 * - (gap H1 of docs/invariants.md, closed) every service but a skill's worker is checked against an
 *   allowlist of keys (`MACHINE_SERVICE_KEYS`, what our builders write): so `cap_add`, `devices`,
 *   `device_cgroup_rules`, `userns_mode`, `cgroup`, `cgroup_parent`, `volumes_from`, `runtime`,
 *   `networks`, `extends`, a YAML merge key (`<<`) and any other key are refused; `security_opt`
 *   must be exactly `[no-new-privileges:true]`; `network_mode` absent or `none`; `privileged`
 *   absent or `false`; no host bind mount but the dstack socket (a volume is that socket or a
 *   named volume); logs stay in the machine (`json-file` or `local`). At the top level only
 *   `services` and `volumes`, and outside a skill machine every named volume is empty (`{}`: a
 *   `driver_opts` bind could mount the VM's root). The skill worker has its own, stricter
 *   allowlist (`checkSkillCompose`). `ports` holds only `"<n>:<n>"` strings, never port 22.
 * - (H1, review) the YAML is read the way Docker reads it, or refused: no explicit tag on any node
 *   (Docker drops a node tagged `!reset`, our parser kept it), no `%YAML` or `%TAG` directive (YAML
 *   1.1 reads `22:22` as a number), no `<<` merge key at any depth (Docker merges it), no parser
 *   warning, a single document.
 * - a `bash_script`, or a `pre_launch_script` (it runs as root in the VM before the containers,
 *   and could open a remote shell with any words) unless its sha256 is in
 *   `allowedPreLaunchScripts` (pinned by the operator after reading it; none by default).
 * For a skill (`skill:<id>`), or any compose with a `gate` or `worker` service, the skill machine's
 * own checks run too (`checkSkillCompose`, `checkSkillComposeBinding`): the worker without network
 * (I3) behind the supervisor, an allowlist of its settings, the manifest bound to the role.
 */
import { createHash } from "node:crypto";
import { isScalar, parseDocument, visit } from "yaml";
import { checkSkillCompose, checkSkillComposeBinding } from "./skillComposeCheck.ts";

export type ComposeCheck = { ok: boolean; errors: string[]; warnings: string[] };

type Service = Record<string, unknown>;

const DIGEST_PINNED = /@sha256:[0-9a-f]{64}$/;

/**
 * The only keys a machine service may have (the gateway, the fleet host, the data seller, a skill's
 * gate): what `dockerComposeYaml` writes. Anything else is refused, whatever its value.
 */
export const MACHINE_SERVICE_KEYS: ReadonlySet<string> = new Set(["image", "restart", "ports", "environment", "volumes", "read_only", "tmpfs", "cap_drop", "security_opt", "logging", "network_mode", "privileged"]);
/** Keys named in the refusal (each gives a container power over the VM); any other key not allowed is refused too. */
const ESCAPE_KEYS = ["cap_add", "devices", "device_cgroup_rules", "userns_mode", "cgroup", "cgroup_parent", "volumes_from", "runtime"] as const;
const DSTACK_SOCKET = "/var/run/dstack.sock";
/** `name:/path` or `name:/path:opts`, a named volume (never a host path: no `/`, `.` or `~` first, no variable). */
const NAMED_VOLUME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*:\/[^:$]*(?::[a-z,]+)?$/;
const LOG_DRIVERS = new Set(["json-file", "local"]);
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** A published port mapping as our builders write it: `"<host port>:<container port>"`. */
const PORT_MAPPING = /^([1-9][0-9]{0,4}):([1-9][0-9]{0,4})$/;

/** A port list our builders could have written: `"<n>:<n>"` strings, in range, never port 22 on either side. */
function allowedPorts(ports: unknown): boolean {
  if (!Array.isArray(ports)) return false;
  return ports.every((p) => {
    const m = typeof p === "string" ? PORT_MAPPING.exec(p) : null;
    if (m === null) return false;
    const [published, target] = [Number(m[1]), Number(m[2])];
    return published <= 65535 && target <= 65535 && published !== 22 && target !== 22;
  });
}

/**
 * Reads the compose text the way Docker Compose would, or says why it cannot be trusted to (H1,
 * review): a parse error ends the check; an explicit tag (`!reset`, `!override`, `!!str`…), a
 * directive (`%YAML 1.1` changes how scalars read), a parser warning or a `<<` merge key anywhere
 * is an error, since Docker and our parser would see different files.
 */
function readCompose(text: string): { doc: unknown; errors: string[] } | null {
  const parsed = parseDocument(text);
  if (parsed.errors.length > 0) return null;
  const errors: string[] = [];
  if (parsed.directives?.yaml.explicit === true) errors.push("a %YAML directive is not allowed (the file must read as YAML 1.2)");
  if (Object.keys(parsed.directives?.tags ?? {}).some((handle) => handle !== "!!")) errors.push("a %TAG directive is not allowed");
  for (const w of parsed.warnings) errors.push(`YAML warning: ${w.code} (Docker may read this file differently)`);
  const tags = new Set<string>();
  let merge = false;
  visit(parsed, {
    Node(_key, node) {
      if (typeof node.tag === "string") tags.add(node.tag);
    },
    Pair(_key, pair) {
      if (isScalar(pair.key) && pair.key.value === "<<") merge = true;
    },
  });
  for (const tag of tags) errors.push(`an explicit YAML tag (${tag}) is not allowed (Docker gives !reset and !override their own meaning)`);
  if (merge) errors.push("a YAML merge key (<<) is not allowed at any depth (Docker merges it, our parser does not)");
  try {
    return { doc: parsed.toJS(), errors };
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Port mappings that publish the container's port 22 (`"22:22"`, `"2222:22"`, `{ target: 22 }`…). */
function publishesSsh(ports: unknown): boolean {
  if (!Array.isArray(ports)) return false;
  return ports.some((p) => {
    if (typeof p === "number") return p === 22;
    if (typeof p === "string") return /(^|:)22(\/tcp)?$/.test(p.trim());
    if (isObject(p)) return Number(p["target"]) === 22;
    return false;
  });
}

function mountsDockerSocket(volumes: unknown): boolean {
  if (!Array.isArray(volumes)) return false;
  return volumes.some((v) => (typeof v === "string" ? v.includes("docker.sock") : isObject(v) && String(v["source"] ?? "").includes("docker.sock")));
}

/** A volume of a machine service: the dstack socket (short form, exactly) or a named volume. */
function allowedVolume(v: unknown): boolean {
  if (typeof v === "string") return v === `${DSTACK_SOCKET}:${DSTACK_SOCKET}` || NAMED_VOLUME.test(v);
  if (!isObject(v)) return false;
  // the long form: a named volume only (`type: volume`), with no other key than these
  if (!Object.keys(v).every((k) => k === "type" || k === "source" || k === "target" || k === "read_only")) return false;
  return v["type"] === "volume" && typeof v["source"] === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(v["source"]) && typeof v["target"] === "string" && /^\/[^:$]*$/.test(v["target"]) && (v["read_only"] === undefined || typeof v["read_only"] === "boolean");
}

/** The allowlist of a machine service (H1): errors name the setting refused. */
function checkMachineService(name: string, s: Service, errors: string[]): void {
  for (const key of ESCAPE_KEYS) if (key in s) errors.push(`service ${name}: ${key} is not allowed (it gives the container power over the VM)`);
  for (const key of Object.keys(s)) {
    if (!MACHINE_SERVICE_KEYS.has(key) && !(ESCAPE_KEYS as readonly string[]).includes(key)) errors.push(`service ${name}: ${key} is not allowed (only ${[...MACHINE_SERVICE_KEYS].join(", ")})`);
  }
  if ("ports" in s && !allowedPorts(s["ports"])) errors.push(`service ${name}: ports must be a list of "<n>:<n>" strings, never port 22`);
  if ("security_opt" in s && !sameJson(s["security_opt"], ["no-new-privileges:true"])) errors.push(`service ${name}: security_opt must be exactly no-new-privileges:true (no seccomp, AppArmor, label or systempaths change)`);
  if (!("security_opt" in s)) errors.push(`service ${name}: security_opt must be exactly no-new-privileges:true`);
  if ("network_mode" in s && s["network_mode"] !== "none") errors.push(`service ${name}: network_mode may only be absent or none`);
  if ("privileged" in s && s["privileged"] !== false) errors.push(`service ${name}: privileged may only be absent or false`);
  const volumes = s["volumes"];
  if (volumes !== undefined) {
    if (!Array.isArray(volumes)) errors.push(`service ${name}: volumes must be a list`);
    else for (const v of volumes) if (!allowedVolume(v)) errors.push(`service ${name}: volume ${JSON.stringify(v)} is not allowed (only the dstack socket and named volumes; no host folder)`);
  }
  const logging = s["logging"];
  if (logging !== undefined && !(isObject(logging) && typeof logging["driver"] === "string" && LOG_DRIVERS.has(logging["driver"]) && Object.keys(logging).every((k) => k === "driver" || k === "options"))) {
    errors.push(`service ${name}: logging must stay in the machine (json-file or local)`);
  }
}

/** Checks the docker compose file (YAML or JSON text) of a machine. */
export function checkDockerCompose(text: string, options: { role?: string } = {}): ComposeCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const read = readCompose(text);
  if (read === null) return { ok: false, errors: ["the docker compose file is not valid YAML"], warnings };
  const doc = read.doc;
  errors.push(...read.errors);
  if (!isObject(doc) || !isObject(doc["services"])) return { ok: false, errors: ["the docker compose file has no services"], warnings };
  const services = doc["services"] as Record<string, unknown>;
  // a skill machine: by its role, or by its services (a compose cannot pass as another role to skip these)
  const skill = options.role?.startsWith("skill:") === true || "worker" in services || "gate" in services;
  // H1: the top level holds only services and named volumes; outside a skill machine (whose
  // volumes are checked by checkSkillCompose) every named volume is empty, with no driver option.
  for (const key of Object.keys(doc)) if (key !== "services" && key !== "volumes") errors.push(`top level: ${key} is not allowed (only services and volumes)`);
  if (!skill && doc["volumes"] !== undefined) {
    const named = doc["volumes"];
    if (!isObject(named)) errors.push("top level: volumes must be a mapping");
    else for (const [v, def] of Object.entries(named)) if (!(def === null || (isObject(def) && Object.keys(def).length === 0))) errors.push(`volume ${v}: a named volume takes no driver or option`);
  }
  let socket = false;
  for (const [name, raw] of Object.entries(services)) {
    if (!isObject(raw)) {
      errors.push(`service ${name}: not a mapping`);
      continue;
    }
    const s = raw as Service;
    if (name === "dev-box") errors.push("a dev-box service (the SSH container of --dev-os) is present");
    if (s["privileged"] === true || s["privileged"] === "true") errors.push(`service ${name}: privileged: true`);
    if (s["pid"] === "host") errors.push(`service ${name}: pid: host`);
    if (s["network_mode"] === "host") errors.push(`service ${name}: network_mode: host`);
    if (s["uts"] === "host") errors.push(`service ${name}: uts: host`);
    if (s["ipc"] === "host") errors.push(`service ${name}: ipc: host`);
    if (publishesSsh(s["ports"])) errors.push(`service ${name}: publishes port 22`);
    if (mountsDockerSocket(s["volumes"])) errors.push(`service ${name}: mounts the Docker socket`);
    const image = s["image"];
    if (typeof image !== "string" || !DIGEST_PINNED.test(image)) errors.push(`service ${name}: image not pinned by its sha256 digest`);
    if (Array.isArray(s["volumes"]) && s["volumes"].some((v) => typeof v === "string" && v.startsWith("/var/run/dstack.sock:"))) socket = true;
    // H1: an allowlist for every service but a skill's worker (checkSkillCompose has its own, stricter)
    if (!(skill && name === "worker")) checkMachineService(name, s, errors);
  }
  if (skill) {
    const worker = services["worker"];
    if (!isObject(worker)) errors.push("a skill machine needs a worker service");
    else if (worker["network_mode"] !== "none") errors.push("service worker: network_mode must be none (I3)");
    if (options.role !== undefined && !options.role.startsWith("skill:")) errors.push(`a compose with a gate or worker service is a skill machine, not ${options.role}`);
    errors.push(...checkSkillCompose(text).errors);
    const binding = checkSkillComposeBinding(text, options.role);
    errors.push(...binding.errors);
    warnings.push(...binding.warnings);
  }
  if (!socket) warnings.push("no service mounts /var/run/dstack.sock: the machine cannot ask dstack for its proof");
  return { ok: errors.length === 0, errors, warnings };
}

/** Checks a dstack app-compose (the measured document: flags plus the docker compose file). */
export function checkAppCompose(appCompose: string | Record<string, unknown>, options: { role?: string; allowedPreLaunchScripts?: readonly string[] } = {}): ComposeCheck {
  let doc: unknown = appCompose;
  if (typeof appCompose === "string") {
    try {
      doc = JSON.parse(appCompose);
    } catch {
      return { ok: false, errors: ["the app-compose is not JSON"], warnings: [] };
    }
  }
  if (!isObject(doc)) return { ok: false, errors: ["the app-compose is not an object"], warnings: [] };
  const errors: string[] = [];
  if (doc["public_logs"] !== false) errors.push("public_logs must be false (the containers' logs stay inside)");
  if (doc["public_sysinfo"] !== false) errors.push("public_sysinfo must be false");
  if (doc["public_tcbinfo"] !== true) errors.push("public_tcbinfo must be true (the proof stays readable)");
  const runner = doc["runner"];
  if (runner !== "docker-compose") errors.push(`runner must be docker-compose, not ${String(runner)}`);
  if (typeof doc["bash_script"] === "string" && doc["bash_script"] !== "") errors.push("a bash_script runs outside the compose");
  const preLaunch = doc["pre_launch_script"];
  if (preLaunch !== undefined && preLaunch !== null && preLaunch !== "") {
    const hash = typeof preLaunch === "string" ? `0x${createHash("sha256").update(preLaunch).digest("hex")}` : null;
    const allowed = (options.allowedPreLaunchScripts ?? []).map((h) => `0x${h.replace(/^0x/i, "").toLowerCase()}`);
    if (hash === null || !allowed.includes(hash)) errors.push(`a pre_launch_script runs as root before the containers${hash ? ` (sha256 ${hash} not allowed)` : ""}`);
  }
  const compose = doc["docker_compose_file"];
  if (typeof compose !== "string") return { ok: false, errors: [...errors, "the app-compose has no docker_compose_file"], warnings: [] };
  const inner = checkDockerCompose(compose, options);
  const all = [...errors, ...inner.errors];
  return { ok: all.length === 0, errors: all, warnings: inner.warnings };
}
