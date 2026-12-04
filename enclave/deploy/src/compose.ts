/**
 * The compose of each machine role (spec S2 § 1 "Les journaux restent dans la machine", § 3, § 4):
 * the docker compose file given to `phala deploy -c`, and a preview of the dstack app-compose
 * that will be measured (its sha256 is the compose hash in RTMR3, and in MRCONFIGID when the VMM
 * sets it).
 *
 * Every template:
 * - pins each image by its sha256 digest;
 * - writes the non-secret settings in the clear (so they are measured: the facilitators, the
 *   contracts, RedPill's base URL and its accepted compose hashes, the version);
 * - takes secrets only from the encrypted environment (`${NAME}`, listed in `allowed_envs`);
 * - mounts dstack's socket (the proof), drops every capability, forbids new privileges, keeps a
 *   read-only root file system, and keeps the logs inside (`public_logs: false`,
 *   `public_sysinfo: false`, `public_tcbinfo: true`);
 * - never has a `dev-box`, `privileged`, `pid: host`, `network_mode: host` or `uts: host` (I14).
 *
 * The real compose hash is the one the VM measured: the admission script reads it (and the exact
 * app-compose) from the machine's `/attestation` and checks it again.
 */
import { getComposeHash } from "@phala/dstack-sdk/get-compose-hash";
import type { Hex } from "viem";
import { stringify } from "yaml";
import { checkAppCompose, checkDockerCompose, type ComposeCheck } from "./composeCheck.ts";

export const DSTACK_SOCKET_MOUNT = "/var/run/dstack.sock:/var/run/dstack.sock";
export const DEFAULT_PORT = 8080;

export type ServiceSpec = {
  image: string;
  ports?: string[];
  environment?: Record<string, string>;
  /** Mount dstack's socket (the machine asks for its proof). */
  dstackSocket?: boolean;
  /** No network at all (a skill's worker, I3). */
  networkNone?: boolean;
  volumes?: string[];
};

export type BuiltCompose = {
  role: string;
  /** The docker compose file (YAML) for `phala deploy -c`. */
  dockerCompose: string;
  /** A preview of the app-compose dstack will measure. */
  appCompose: Record<string, unknown>;
  /** Its deterministic JSON (sorted keys, no spaces): sha256 of these bytes is `composeHash`. */
  appComposeJson: string;
  composeHash: Hex;
  /** The I14 checks, already run. */
  check: ComposeCheck;
};

const DIGEST = /^[a-z0-9.-]+(?::\d+)?(?:\/[a-z0-9._-]+)+@sha256:[0-9a-f]{64}$/;

export class ComposeError extends Error {
  override name = "ComposeError";
}

function service(spec: ServiceSpec): Record<string, unknown> {
  if (!DIGEST.test(spec.image)) throw new ComposeError(`image must be pinned by digest (registry/name@sha256:<64 hex>): ${spec.image}`);
  const volumes = [...(spec.dstackSocket ? [DSTACK_SOCKET_MOUNT] : []), ...(spec.volumes ?? [])];
  return {
    image: spec.image,
    restart: "unless-stopped",
    ...(spec.networkNone ? { network_mode: "none" } : {}),
    ...(spec.ports && spec.ports.length > 0 ? { ports: spec.ports } : {}),
    ...(spec.environment && Object.keys(spec.environment).length > 0 ? { environment: spec.environment } : {}),
    ...(volumes.length > 0 ? { volumes } : {}),
    read_only: true,
    tmpfs: ["/tmp:size=64m"],
    cap_drop: ["ALL"],
    security_opt: ["no-new-privileges:true"],
    logging: { driver: "json-file", options: { "max-size": "10m", "max-file": "3" } },
  };
}

/** The docker compose YAML of some services (and named volumes). */
export function dockerComposeYaml(services: Record<string, ServiceSpec>, namedVolumes: string[] = []): string {
  const doc: Record<string, unknown> = { services: Object.fromEntries(Object.entries(services).map(([name, spec]) => [name, service(spec)])) };
  if (namedVolumes.length > 0) doc["volumes"] = Object.fromEntries(namedVolumes.map((v) => [v, {}]));
  return stringify(doc, { lineWidth: 0 });
}

/** The deterministic JSON dstack's `getComposeHash` hashes (sorted keys, no spaces). */
export function deterministicJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(deterministicJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const fields = Object.keys(obj)
      .sort()
      .filter((k) => obj[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${deterministicJson(obj[k])}`);
    return `{${fields.join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The app-compose of a machine: dstack's flags, with logs and system information private. */
export function appComposeFor(name: string, dockerCompose: string, allowedEnvs: string[]): Record<string, unknown> {
  return {
    manifest_version: 2,
    name,
    runner: "docker-compose",
    docker_compose_file: dockerCompose,
    kms_enabled: true,
    gateway_enabled: true,
    public_logs: false,
    public_sysinfo: false,
    public_tcbinfo: true,
    local_key_provider_enabled: false,
    key_provider_id: "",
    allowed_envs: [...allowedEnvs].sort(),
    no_instance_id: false,
    secure_time: false,
  };
}

function build(role: string, name: string, dockerCompose: string, allowedEnvs: string[]): BuiltCompose {
  const appCompose = appComposeFor(name, dockerCompose, allowedEnvs);
  const check = checkAppCompose(appCompose, { role });
  const docker = checkDockerCompose(dockerCompose, { role });
  return {
    role,
    dockerCompose,
    appCompose,
    appComposeJson: deterministicJson(appCompose),
    composeHash: `0x${getComposeHash(appCompose as Parameters<typeof getComposeHash>[0])}`,
    check: { ok: check.ok && docker.ok, errors: [...new Set([...check.errors, ...docker.errors])], warnings: [...new Set([...check.warnings, ...docker.warnings])] },
  };
}

const secretRefs = (names: string[]): Record<string, string> => Object.fromEntries(names.map((n) => [n, `\${${n}}`]));

function checkSetting(name: string, value: string): string {
  if (/todo/i.test(value)) throw new ComposeError(`${name} is still a TODO`);
  return value;
}

export type CommonMachineInput = {
  /** The CVM name at Phala. */
  name: string;
  /** The machine image version, shown in `/attestation`. */
  imageVersion: string;
  /** `EnclaveRegistry` (0x…): the machine reads its admission there. */
  enclaveRegistry: string;
  /** The machine's public URL when known in advance (a custom domain); else passed encrypted. */
  publicUrl?: string;
  port?: number;
  facilitatorUrls?: string[];
  /** Extra measured settings. */
  extraEnv?: Record<string, string>;
  /** Extra secrets, passed encrypted. */
  secrets?: string[];
};

function commonEnv(input: CommonMachineInput, port: number): Record<string, string> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(checkSetting("enclaveRegistry", input.enclaveRegistry))) throw new ComposeError("enclaveRegistry must be an address");
  return {
    PORT: String(port),
    IMAGE_VERSION: checkSetting("imageVersion", input.imageVersion),
    ENCLAVE_REGISTRY: input.enclaveRegistry.toLowerCase(),
    ...(input.publicUrl ? { PUBLIC_URL: checkSetting("publicUrl", input.publicUrl) } : {}),
    ...(input.facilitatorUrls ? { FACILITATOR_URLS: input.facilitatorUrls.join(",") } : {}),
    ...input.extraEnv,
  };
}

/**
 * Settings passed encrypted (not measured, so one image serves every operator): the public URL
 * when not known in advance, a keyed backup relay, and the operator the machine names on
 * `EnclaveRegistry` (`MACHINE_OPERATOR`: it may only revoke the key, never admit or use it).
 */
const OPTIONAL_SECRETS = ["PUBLIC_URL", "HEDERA_JSON_RPC_BACKUP_URL", "MACHINE_OPERATOR"];

export type GatewayComposeInput = CommonMachineInput & {
  image: string;
  redpillBaseUrl?: string;
  /** RedPill's accepted gateway compose hashes (64 hex digits each): an admitted, measured setting. */
  redpillAcceptedComposeHashes: string[];
  creditProof?: "optional" | "required";
  receiptAudit?: "sync" | "async";
  /** The gateway's daily provider budget in dollars (`PROVIDER_DAILY_BUDGET_USD`; the image's default is 20). A measured setting. */
  providerDailyBudgetUsd?: number;
};

/** The private inference gateway (role `inference`). */
export function gatewayCompose(input: GatewayComposeInput): BuiltCompose {
  const port = input.port ?? DEFAULT_PORT;
  for (const h of input.redpillAcceptedComposeHashes) if (!/^(0x)?[0-9a-f]{64}$/i.test(h)) throw new ComposeError(`not a compose hash: ${h}`);
  const budget = input.providerDailyBudgetUsd;
  if (budget !== undefined && !(Number.isFinite(budget) && budget > 0 && budget <= 10_000)) throw new ComposeError("the provider daily budget must be a number of dollars above 0 and at most 10000");
  const secrets = ["REDPILL_API_KEY", ...OPTIONAL_SECRETS.filter((s) => !(s === "PUBLIC_URL" && input.publicUrl)), ...(input.secrets ?? [])];
  const environment = {
    ...commonEnv(input, port),
    REDPILL_BASE_URL: input.redpillBaseUrl ?? "https://api.redpill.ai/v1",
    REDPILL_ACCEPTED_COMPOSE_HASHES: input.redpillAcceptedComposeHashes.map((h) => h.replace(/^0x/, "").toLowerCase()).join(","),
    // a credit token is bound to its payer (spec S2 § 2): a bare token is refused unless set otherwise
    CREDIT_PROOF: input.creditProof ?? "required",
    RECEIPT_AUDIT: input.receiptAudit ?? "sync",
    ...(budget !== undefined ? { PROVIDER_DAILY_BUDGET_USD: String(budget) } : {}),
    ...secretRefs(secrets),
  };
  const yaml = dockerComposeYaml({ gateway: { image: input.image, ports: [`${port}:${port}`], environment, dstackSocket: true } });
  return build("inference", input.name, yaml, secrets);
}

export type FleetHostComposeInput = CommonMachineInput & {
  image: string;
  /**
   * The owner accounts (`0.0.x`) allowed to launch an agent (`OWNER_ALLOWLIST`, measured): the
   * team's demo owner accounts. Absent: any owner whose launch signature checks.
   */
  ownerAllowlist?: string[];
  /** Live agents of one owner account at once (`MAX_AGENTS_PER_OWNER`, measured; the host's default is 3). */
  maxAgentsPerOwner?: number;
};

/**
 * The fleet host's launch limits: written only from their own fields, in the clear (measured in the
 * compose hash). Never passed encrypted nor through `extraEnv`: only a new measured compose (a new
 * `AllowImage` and admission) can widen them.
 */
export const FLEET_HOST_MEASURED_LIMITS = ["OWNER_ALLOWLIST", "MAX_AGENTS_PER_OWNER"] as const;
const OWNER_ACCOUNT = /^0\.0\.[0-9]{1,12}$/;

function fleetHostLimits(input: FleetHostComposeInput): Record<string, string> {
  for (const name of FLEET_HOST_MEASURED_LIMITS) {
    if (input.secrets?.includes(name)) throw new ComposeError(`${name} cannot be passed encrypted: it is a measured setting (ownerAllowlist, maxAgentsPerOwner)`);
    if (input.extraEnv !== undefined && name in input.extraEnv) throw new ComposeError(`${name} is set by its own field (ownerAllowlist, maxAgentsPerOwner), not by extraEnv`);
  }
  const env: Record<string, string> = {};
  const list = input.ownerAllowlist;
  if (list !== undefined) {
    if (!Array.isArray(list) || list.length === 0) throw new ComposeError("ownerAllowlist must list at least one owner account (0.0.x), or be left out");
    for (const account of list) {
      if (typeof account !== "string" || !OWNER_ACCOUNT.test(checkSetting("ownerAllowlist", account))) throw new ComposeError(`ownerAllowlist: not an account id (0.0.x): ${String(account)}`);
    }
    if (new Set(list).size !== list.length) throw new ComposeError("ownerAllowlist names an account twice");
    env["OWNER_ALLOWLIST"] = list.join(",");
  }
  const perOwner = input.maxAgentsPerOwner;
  if (perOwner !== undefined) {
    if (!(Number.isInteger(perOwner) && perOwner >= 1 && perOwner <= 50)) throw new ComposeError("maxAgentsPerOwner must be a whole number from 1 to 50");
    env["MAX_AGENTS_PER_OWNER"] = String(perOwner);
  }
  return env;
}

/** The fleet host (role `fleet-host`, lane C's image). */
export function fleetHostCompose(input: FleetHostComposeInput): BuiltCompose {
  const port = input.port ?? DEFAULT_PORT;
  const limits = fleetHostLimits(input);
  const secrets = [...OPTIONAL_SECRETS.filter((s) => !(s === "PUBLIC_URL" && input.publicUrl)), ...(input.secrets ?? [])];
  const environment = { ...commonEnv(input, port), ...limits, ...secretRefs(secrets) };
  const yaml = dockerComposeYaml({ "fleet-host": { image: input.image, ports: [`${port}:${port}`], environment, dstackSocket: true } });
  return build("fleet-host", input.name, yaml, secrets);
}

/*
 * A sealed skill (role `skill:<id>`) has its own compose builder, on these helpers:
 * `skillMachineCompose` of `@am/skill-base/compose` (the gate and the worker behind its supervisor,
 * limits, users, tmpfs volumes). `src/cli/compose.ts --role skill` runs it.
 */
