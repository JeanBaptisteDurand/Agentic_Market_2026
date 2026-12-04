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
import {
  appComposeFor,
  checkAppCompose,
  checkDockerCompose,
  COMMAND_UID,
  COMPOSE_SIZE,
  ComposeError,
  DEFAULT_PORT,
  deterministicJson,
  dockerComposeYaml,
  GATE_UID,
  GATE_VOLUMES,
  SUPERVISOR_UID,
  WORKER_CAPS,
  WORKER_UID,
  WORKER_VOLUMES,
} from "@am/enclave-deploy";
import { getComposeHash } from "@phala/dstack-sdk/get-compose-hash";
import type { Hex } from "viem";
import { parse, stringify } from "yaml";
import { COMMAND_UID as SUPERVISOR_COMMAND_UID, SUPERVISOR_UID as SUPERVISOR_OWN_UID } from "../worker/supervisor.ts";
import { loadSkill } from "./config.ts";

// The checks live in the deploy package (so its wrapper and the admission run them too); the
// supervisor's users must be the ones they check.
if (SUPERVISOR_COMMAND_UID !== COMMAND_UID || SUPERVISOR_OWN_UID !== SUPERVISOR_UID) throw new Error("the supervisor's users differ from the compose checks'");
export { checkSkillCompose, checkSkillComposeBinding } from "@am/enclave-deploy";
export { GATE_UID, GATE_VOLUMES, SUPERVISOR_UID, WORKER_CAPS, WORKER_UID, WORKER_VOLUMES };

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

const SIZE = COMPOSE_SIZE;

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
    // any `$`: Docker Compose replaces `$NAME` as well as `${NAME}` with the machine's encrypted
    // environment, so `$HEDERA_JSON_RPC_BACKUP_URL` would hand the operator's secret to the creator's code (red team goal 7)
    if (value.includes("$")) throw new ComposeError("the worker's environment takes no $ (Docker Compose would replace it with a secret of the machine)");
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
  // the I14 checks, and for a skill role the skill machine's own (checkSkillCompose, the binding)
  const docker = checkDockerCompose(dockerCompose, { role });
  return {
    role,
    dockerCompose,
    appCompose,
    appComposeJson: deterministicJson(appCompose),
    composeHash: `0x${getComposeHash(appCompose as Parameters<typeof getComposeHash>[0])}`,
    check: {
      ok: app.ok && docker.ok,
      errors: [...new Set([...app.errors, ...docker.errors])],
      warnings: [...new Set([...app.warnings, ...docker.warnings])],
    },
  };
}

/** How the verifier's machine template names the worker image it will build (`@am/verifier`). */
export const WORKER_IMAGE_PLACEHOLDER = "{{WORKER_IMAGE}}";
/** The binding error the template's placeholder image always gives once the manifest names the real image. */
const IMAGE_BINDING_ERROR = "worker: its image is not the manifest's image (the one the verifier built, I13)";
const TEMPLATE_WORKER_IMAGE = `registry.invalid/worker-image-placeholder@sha256:${"f".repeat(64)}`;

/**
 * The skill machine's app-compose with the worker image written `{{WORKER_IMAGE}}`: what the
 * verifier puts in its machine template (`VERIFIER_MACHINE_TEMPLATE`, with the VM's registers), so
 * that the compose hash it measures for the image it built is exactly the one `skillMachineCompose`
 * gives for that image (I13).
 */
export function skillMachineTemplate(input: Omit<SkillMachineComposeInput, "workerImage">): { role: string; appCompose: Record<string, unknown> } {
  const built = skillMachineCompose({ ...input, workerImage: TEMPLATE_WORKER_IMAGE });
  // the platform allows the compose hash the verifier computes from this template: never for a
  // compose that fails the checks (red team goal 7). The placeholder image is the only expected
  // difference (a manifest that already names the real worker image does not bind it).
  const failed = built.check.errors.filter((e) => e !== IMAGE_BINDING_ERROR);
  if (failed.length > 0) throw new ComposeError(`the skill machine compose fails its checks: ${failed.join("; ")}`);
  const text = JSON.stringify(built.appCompose);
  if (text.split(TEMPLATE_WORKER_IMAGE).length !== 2) throw new ComposeError("the worker image must appear once in the compose");
  return { role: built.role, appCompose: JSON.parse(text.replace(TEMPLATE_WORKER_IMAGE, WORKER_IMAGE_PLACEHOLDER)) as Record<string, unknown> };
}
