/**
 * The data seller's compose (operator side; spec S2 § 4, I14), built on the deploy lane's helpers
 * and checked by its I14 checks: one service, its image pinned by digest, dstack's socket, every
 * capability dropped, a read-only root, logs kept inside (`public_logs: false`,
 * `public_sysinfo: false`, `public_tcbinfo: true`).
 *
 * The settings are written in the clear (measured in the compose hash): the gateway URL, the price
 * policy, the AI caps. Only the kit's optional secrets are passed encrypted (`PUBLIC_URL` when not
 * known in advance, `HEDERA_JSON_RPC_BACKUP_URL`, `MACHINE_OPERATOR`): `secrets` may name nothing
 * else, so no measured setting can be moved out of the compose hash. **No keyed RPC URL in the
 * clear:** the primary relay and the mirror node can only be the keyless public ones (Hashio,
 * thirdweb, the public testnet mirror); any other URL setting with credentials, a query string, a
 * key word or a long opaque path segment (an API key in the path) is refused; a keyed relay can
 * only be the encrypted backup.
 *
 * The image: `enclave/deploy/docker/machine.Dockerfile` with `PACKAGE=@am/data-seller` and
 * `ENTRY=enclave/data-seller/src/main.ts` (the deploy README, § 1).
 */
import { appComposeFor, checkAppCompose, checkDockerCompose, ComposeError, deterministicJson, dockerComposeYaml, DEFAULT_PORT, type BuiltCompose, type CommonMachineInput } from "@am/enclave-deploy";
import { HEDERA_TESTNET } from "@am/sdk";
import { getComposeHash } from "@phala/dstack-sdk/get-compose-hash";
import { DataSellerEnvSchema } from "./env.ts";
import { DATA_SELLER_ROLE } from "./seller.ts";

export const DATA_SELLER_IMAGE_ENTRY = "enclave/data-seller/src/main.ts";

/** The only names the machine reads from the encrypted environment (the kit's optional secrets). */
const OPTIONAL_SECRETS = ["PUBLIC_URL", "HEDERA_JSON_RPC_BACKUP_URL", "MACHINE_OPERATOR"];
/** Kit settings that must never be measured in the clear. */
const NEVER_CLEAR = new Set(["HEDERA_JSON_RPC_BACKUP_URL", "MACHINE_OPERATOR", "TEE"]);
/** The relay and the mirror node in the clear: the keyless public ones only. */
const KEYLESS_ENDPOINTS: Record<string, readonly string[]> = {
  HEDERA_JSON_RPC_URL: [HEDERA_TESTNET.hashioUrl, HEDERA_TESTNET.thirdwebUrl],
  MIRROR_NODE_URL: [HEDERA_TESTNET.mirrorNodeUrl],
};

export type DataSellerComposeInput = CommonMachineInput & {
  image: string;
  /** The data seller's settings (`env.ts`): `GATEWAY_URL`, `SNAPSHOT_PRICE`, `AI_DAILY_CAP`… */
  settings?: Record<string, string>;
};

/** A path segment that looks like an API key: long, opaque, letters mixed with digits. */
function opaqueSegment(segment: string): boolean {
  return segment.length >= 16 && /^[A-Za-z0-9_~-]+$/.test(segment) && /\d/.test(segment) && /[A-Za-z]/.test(segment);
}

/** A URL that carries credentials, a query or a key (also as a plain path segment) is not a setting for the clear. */
function keyedUrl(value: string): boolean {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return true;
    if (/key|token|secret/i.test(url.pathname)) return true;
    return url.pathname.split("/").some((segment) => opaqueSegment(decodeURIComponent(segment)));
  } catch {
    return true;
  }
}

const sameUrl = (a: string, b: string) => a.replace(/\/+$/, "").toLowerCase() === b.replace(/\/+$/, "").toLowerCase();

export function dataSellerCompose(input: DataSellerComposeInput): BuiltCompose {
  const port = input.port ?? DEFAULT_PORT;
  if (/todo/i.test(input.imageVersion) || /todo/i.test(input.enclaveRegistry) || /todo/i.test(input.image)) throw new ComposeError("the image, its version and EnclaveRegistry must be filled in (TODO left)");
  if (!/^0x[0-9a-fA-F]{40}$/.test(input.enclaveRegistry)) throw new ComposeError("enclaveRegistry must be an address");
  const settings = { ...input.extraEnv, ...input.settings };
  // the settings must be the machine's own (they are read by `readDataSellerEnv` at boot)
  const parsed = DataSellerEnvSchema.safeParse(settings);
  if (!parsed.success) throw new ComposeError(`bad data seller settings: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  const clear: Record<string, string> = {
    PORT: String(port),
    IMAGE_VERSION: input.imageVersion,
    ENCLAVE_REGISTRY: input.enclaveRegistry.toLowerCase(),
    ...(input.publicUrl ? { PUBLIC_URL: input.publicUrl } : {}),
    ...(input.facilitatorUrls ? { FACILITATOR_URLS: input.facilitatorUrls.join(",") } : {}),
    ...settings,
  };
  for (const [name, value] of Object.entries(clear)) {
    if (NEVER_CLEAR.has(name)) throw new ComposeError(`${name} is never written in the clear`);
    const keyless = KEYLESS_ENDPOINTS[name];
    if (keyless !== undefined && !keyless.some((url) => sameUrl(url, value.trim())))
      throw new ComposeError(`${name} can only be a keyless public endpoint in the clear (${keyless.join(", ")}): put any other relay in HEDERA_JSON_RPC_BACKUP_URL, encrypted`);
    for (const part of value.split(",")) if (keyedUrl(part.trim())) throw new ComposeError(`${name} holds a URL with a key or credentials: pass it encrypted, never measured in the clear`);
  }
  // only the kit's optional secrets may be encrypted: a measured setting never leaves the compose hash
  for (const name of input.secrets ?? []) {
    if (!OPTIONAL_SECRETS.includes(name)) throw new ComposeError(`${name} is not one of the machine's secrets (${OPTIONAL_SECRETS.join(", ")}): a setting is measured in the clear, never passed encrypted`);
    if (name in clear) throw new ComposeError(`${name} is set in the clear: it cannot also be passed encrypted`);
  }
  const secrets = [...new Set([...OPTIONAL_SECRETS.filter((s) => !(s === "PUBLIC_URL" && input.publicUrl)), ...(input.secrets ?? [])])];
  const environment = { ...clear, ...Object.fromEntries(secrets.map((n) => [n, `\${${n}}`])) };
  const yaml = dockerComposeYaml({ "data-seller": { image: input.image, ports: [`${port}:${port}`], environment, dstackSocket: true } });
  const appCompose = appComposeFor(input.name, yaml, secrets);
  const app = checkAppCompose(appCompose, { role: DATA_SELLER_ROLE });
  const docker = checkDockerCompose(yaml, { role: DATA_SELLER_ROLE });
  return {
    role: DATA_SELLER_ROLE,
    dockerCompose: yaml,
    appCompose,
    appComposeJson: deterministicJson(appCompose),
    composeHash: `0x${getComposeHash(appCompose as Parameters<typeof getComposeHash>[0])}`,
    check: { ok: app.ok && docker.ok, errors: [...new Set([...app.errors, ...docker.errors])], warnings: [...new Set([...app.warnings, ...docker.warnings])] },
  };
}
