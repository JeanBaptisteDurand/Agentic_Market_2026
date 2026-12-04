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
 * - a `bash_script`, or a `pre_launch_script` (it runs as root in the VM before the containers,
 *   and could open a remote shell with any words) unless its sha256 is in
 *   `allowedPreLaunchScripts` (pinned by the operator after reading it; none by default).
 * For a skill (`skill:<id>`), or any compose with a `gate` or `worker` service, the skill machine's
 * own checks run too (`checkSkillCompose`, `checkSkillComposeBinding`): the worker without network
 * (I3) behind the supervisor, an allowlist of its settings, the manifest bound to the role.
 */
import { createHash } from "node:crypto";
import { parse } from "yaml";
import { checkSkillCompose, checkSkillComposeBinding } from "./skillComposeCheck.ts";

export type ComposeCheck = { ok: boolean; errors: string[]; warnings: string[] };

type Service = Record<string, unknown>;

const DIGEST_PINNED = /@sha256:[0-9a-f]{64}$/;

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

/** Checks the docker compose file (YAML or JSON text) of a machine. */
export function checkDockerCompose(text: string, options: { role?: string } = {}): ComposeCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return { ok: false, errors: ["the docker compose file is not valid YAML"], warnings };
  }
  if (!isObject(doc) || !isObject(doc["services"])) return { ok: false, errors: ["the docker compose file has no services"], warnings };
  const services = doc["services"] as Record<string, unknown>;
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
  }
  // a skill machine: by its role, or by its services (a compose cannot pass as another role to skip these)
  if (options.role?.startsWith("skill:") || "worker" in services || "gate" in services) {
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
