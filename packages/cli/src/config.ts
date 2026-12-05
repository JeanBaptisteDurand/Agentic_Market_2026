/**
 * Where the CLI keeps its files and which endpoints it talks to (spec S3 § 5).
 *
 * - The config folder is `~/.config/<name>/` (`BRAND.name`); the environment variable
 *   `<NAME>_CONFIG_DIR` moves it (tests use a temporary folder, never the real home).
 * - Settings come, by priority, from the environment (`<NAME>_…`), then `config.json` in the
 *   config folder, then `deployments/hedera-testnet.json` (contract addresses), then defaults.
 * - The JSON-RPC relays default to the public ones (Hashio, then thirdweb): the package is
 *   public, so it never carries a keyed URL. A person may set their own relay.
 * - Hedera testnet only (chain 296): a relay that answers another chain id is refused.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AI_MODELS,
  BRAND,
  DeploymentsSchema,
  HEDERA_TESTNET,
  HEDERA_TESTNET_EXTERNAL,
  INIT_WALLET_CAPS,
  PUBLIC_RELAYS,
  UsdcDecimalSchema,
  aiUnitPrice,
  parseUsdc,
  type Deployments,
  type SpendCaps,
} from "@am/sdk";
import { z } from "zod";
import { readTextIfExists } from "./secureFile.ts";

export type Env = Record<string, string | undefined>;

/** `SEALCELL` today: the prefix of every environment variable the CLI reads. */
export const ENV_PREFIX = BRAND.name.toUpperCase().replace(/[^A-Z0-9]/g, "_");

export function envName(suffix: string): string {
  return `${ENV_PREFIX}_${suffix}`;
}

/**
 * Our live deployment on Hedera testnet: the public site, which serves the indexer (`/api/...`) and the
 * demo credit (`/api/demo-credit`). The one address the CLI knows by default; every machine's URL is
 * discovered from its `/api/machines` (`discovery.ts`) and checked on Hedera before use (I1, I16).
 * `SEALCELL_API_URL` and `apiBaseUrl` in `config.json` override it.
 */
export const DEFAULT_API_BASE_URL = "https://sealy-ia-harness.xyz";
/** Kept for readers of the old name: the default is now our live site. */
export const PLACEHOLDER_API_BASE_URL = DEFAULT_API_BASE_URL;
/** No machine URL is hard-coded: until discovery fills it, a machine's URL is a name that never resolves (RFC 2606). */
export const PLACEHOLDER_GATEWAY_URL = "https://gateway.domain-not-chosen.invalid";
export const PLACEHOLDER_FLEET_HOST_URL = "https://fleet-host.domain-not-chosen.invalid";

/** The default local port of the bridge. */
export const DEFAULT_BRIDGE_PORT = 8402;
/** The default model: DeepSeek V4.1 Flash, 0.15 USDC per pack of 10 requests (spec S2 § 2). */
export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";
/** The marketplace that lists the panel module (packages/claude-plugin README); pin a tag (`#v0.x`) at the freeze. */
export const DEFAULT_MARKETPLACE = "JeanBaptisteDurand/Agentic_Market_2026";

/** The files of the config folder. */
export const FILES = {
  settings: "config.json",
  initWallet: "wallet.json",
  ownerWallet: "owner.json",
  bridgeToken: "bridge-token",
  receipts: "receipts.jsonl",
  spend: "spend.json",
  leaks: "leaks.json",
  credits: "credits.json",
  agents: "agents.json",
  skills: "skills",
} as const;

const UrlSchema = z.string().url();
const AddressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected an EVM address");

/** `config.json` in the config folder. Unknown fields are ignored. */
export const SettingsSchema = z.object({
  version: z.literal(1),
  apiBaseUrl: UrlSchema.optional(),
  gatewayUrl: UrlSchema.optional(),
  /** The gateway's machine key (EVM address); without it, the bridge reads the key the gateway claims, then checks it on chain. */
  gatewayKey: AddressSchema.optional(),
  faucetUrl: UrlSchema.optional(),
  fleetHostUrl: UrlSchema.optional(),
  jsonRpcUrls: z.array(UrlSchema).min(1).optional(),
  mirrorNodeUrl: UrlSchema.optional(),
  bridgePort: z.number().int().min(1).max(65535).optional(),
  model: z.string().min(1).max(80).optional(),
  /** I11 caps in Circle USDC (token units). Raise `perCall` explicitly to buy a 0.50 GLM-5.3 pack. */
  caps: z.object({ perCall: UsdcDecimalSchema, daily: UsdcDecimalSchema }).optional(),
  marketplace: z.string().min(3).max(200).optional(),
  deploymentsPath: z.string().min(1).optional(),
  contracts: z
    .object({ EnclaveRegistry: AddressSchema.optional(), SkillRegistry: AddressSchema.optional(), ReceiptVotes: AddressSchema.optional() })
    .optional(),
  /** Skill id → its sealed machine's URL, when the store API does not give it. */
  skillMachines: z.record(z.string(), UrlSchema).optional(),
  /**
   * The settings written by discovery (`gatewayUrl`, `fleetHostUrl`, `skillMachines.<id>`): a later
   * discovery may update them; a setting not listed here is the person's and is never overwritten.
   */
  discovered: z.array(z.string().min(1).max(120)).max(256).optional(),
});
export type Settings = z.infer<typeof SettingsSchema>;

export type ContractAddresses = {
  enclaveRegistry: string | null;
  skillRegistry: string | null;
  receiptVotes: string | null;
};

export type ResolvedConfig = {
  home: string;
  configDir: string;
  apiBaseUrl: string;
  gatewayUrl: string;
  gatewayKey: string | null;
  faucetUrl: string;
  fleetHostUrl: string;
  jsonRpcUrls: string[];
  mirrorNodeUrl: string;
  bridgePort: number;
  model: string;
  caps: SpendCaps;
  marketplace: string;
  contracts: ContractAddresses;
  identityRegistry: string;
  skillMachines: Record<string, string>;
  /** Where generated `SKILL.md` files go (read by the coding assistant and by OpenCode). */
  skillsDir: string;
  /** `deployments/hedera-testnet.json` when it exists (the fleet tools read `AgentVaultFactory` there). */
  deployments: Deployments | null;
};

export function resolveConfigDir(env: Env = process.env, home: string = homedir()): string {
  const override = env[envName("CONFIG_DIR")];
  if (override !== undefined && override !== "") return override;
  return join(home, ".config", BRAND.name);
}

export function configPath(configDir: string, file: keyof typeof FILES): string {
  return join(configDir, FILES[file]);
}

/** Reads `config.json` (null when absent); a malformed file is an error that names the file, never its content. */
export async function readSettings(configDir: string): Promise<Settings | null> {
  const text = await readTextIfExists(configPath(configDir, "settings"));
  if (text === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${configPath(configDir, "settings")} is not valid JSON`);
  }
  const parsed = SettingsSchema.safeParse(json);
  if (!parsed.success) throw new Error(`${configPath(configDir, "settings")}: ${parsed.error.issues[0]?.path.join(".")}: ${parsed.error.issues[0]?.message}`);
  return parsed.data;
}

/** The repository's deployments file, next to this package in the monorepo (copied into the npm package at publish). */
export const REPO_DEPLOYMENTS_PATH = fileURLToPath(new URL("../../../deployments/hedera-testnet.json", import.meta.url));

/** Reads a deployments file; null when it does not exist yet. */
export async function readDeployments(path: string): Promise<Deployments | null> {
  const text = await readTextIfExists(path);
  if (text === null) return null;
  const parsed = DeploymentsSchema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`${path} does not match the deployments format: ${parsed.error.issues[0]?.message}`);
  return parsed.data;
}

function splitList(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function capsFrom(settings: Settings | null, env: Env): SpendCaps {
  const perCall = env[envName("CAP_PER_CALL")] ?? settings?.caps?.perCall;
  const daily = env[envName("CAP_DAILY")] ?? settings?.caps?.daily;
  return {
    perCall: perCall !== undefined ? parseUsdc(perCall) : INIT_WALLET_CAPS.perCall,
    daily: daily !== undefined ? parseUsdc(daily) : INIT_WALLET_CAPS.daily,
  };
}

const trimSlash = (url: string): string => url.replace(/\/+$/, "");

/** Everything the commands need, resolved once. */
export async function resolveConfig(options: { env?: Env; home?: string } = {}): Promise<ResolvedConfig> {
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? homedir();
  const configDir = resolveConfigDir(env, home);
  const settings = await readSettings(configDir);

  const deploymentsPath = env[envName("DEPLOYMENTS")] ?? settings?.deploymentsPath ?? REPO_DEPLOYMENTS_PATH;
  const deployments = await readDeployments(deploymentsPath);

  const apiBaseUrl = trimSlash(env[envName("API_URL")] ?? settings?.apiBaseUrl ?? DEFAULT_API_BASE_URL);
  const rpcEnv = env[envName("RPC_URLS")];
  const jsonRpcUrls = rpcEnv !== undefined && rpcEnv !== "" ? splitList(rpcEnv) : (settings?.jsonRpcUrls ?? PUBLIC_RELAYS.map((r) => (typeof r === "string" ? r : r.url)));
  for (const url of jsonRpcUrls) UrlSchema.parse(url);

  const portText = env[envName("BRIDGE_PORT")];
  const bridgePort = portText !== undefined && portText !== "" ? Number(portText) : (settings?.bridgePort ?? DEFAULT_BRIDGE_PORT);
  if (!Number.isInteger(bridgePort) || bridgePort < 1 || bridgePort > 65535) throw new Error(`bad bridge port: ${portText}`);

  const model = env[envName("MODEL")] ?? settings?.model ?? DEFAULT_MODEL;
  const contract = (name: "EnclaveRegistry" | "SkillRegistry" | "ReceiptVotes"): string | null =>
    env[envName(name.replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase())] ?? settings?.contracts?.[name] ?? deployments?.contracts[name]?.address ?? null;

  return {
    home,
    configDir,
    apiBaseUrl,
    gatewayUrl: trimSlash(env[envName("GATEWAY_URL")] ?? settings?.gatewayUrl ?? PLACEHOLDER_GATEWAY_URL),
    gatewayKey: env[envName("GATEWAY_KEY")] ?? settings?.gatewayKey ?? null,
    faucetUrl: trimSlash(env[envName("FAUCET_URL")] ?? settings?.faucetUrl ?? `${apiBaseUrl}/api/demo-credit`),
    fleetHostUrl: trimSlash(env[envName("FLEET_HOST_URL")] ?? settings?.fleetHostUrl ?? PLACEHOLDER_FLEET_HOST_URL),
    jsonRpcUrls,
    mirrorNodeUrl: trimSlash(env[envName("MIRROR_URL")] ?? settings?.mirrorNodeUrl ?? HEDERA_TESTNET.mirrorNodeUrl),
    bridgePort,
    model,
    caps: capsFrom(settings, env),
    marketplace: env[envName("MARKETPLACE")] ?? settings?.marketplace ?? DEFAULT_MARKETPLACE,
    contracts: {
      enclaveRegistry: contract("EnclaveRegistry"),
      skillRegistry: contract("SkillRegistry"),
      receiptVotes: contract("ReceiptVotes"),
    },
    identityRegistry: deployments?.external.erc8004.identity ?? HEDERA_TESTNET_EXTERNAL.erc8004.identity,
    skillMachines: settings?.skillMachines ?? {},
    skillsDir: env[envName("SKILLS_DIR")] ?? join(home, ".claude", "skills"),
    deployments,
  };
}

/**
 * The models the gateway sells (spec S2 § 2): id → display name. Only the models with a unit price
 * (`AI_UNIT_PRICES`): `AI_MODELS` also names GLM-5.3 Flash, which the gateway does not sell, and the
 * bridge's `/v1/models` and OpenCode's model list must never offer it (local rehearsal 2, B12).
 */
export function soldModels(): Array<{ id: string; name: string }> {
  return Object.entries(AI_MODELS)
    .filter(([id]) => aiUnitPrice(id) !== null)
    .map(([id, name]) => ({ id, name }));
}

export function isSoldModel(id: string): boolean {
  return Object.hasOwn(AI_MODELS, id) && aiUnitPrice(id) !== null;
}
