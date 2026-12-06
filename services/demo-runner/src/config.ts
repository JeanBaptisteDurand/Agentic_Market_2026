/**
 * The demo runner's settings, from the environment (README). The demo account's key is read here
 * and handed to the payment signer only; it is never printed, never in a response or an error.
 */
import { AI_PACK_UNITS, aiUnitPrice, isEntityId, parseUsdc } from "@am/sdk";
import { MAX_TOTAL_USDC } from "./budget.ts";

/** DeepSeek V4.1 Flash: 0.15 USDC a pack of 10 size units (docs/contracts/enclave-api.md). */
export const DEFAULT_AI_MODEL = "deepseek/deepseek-v4.1-flash-1017";

type Env = Readonly<Record<string, string | undefined>>;

export type DemoRunnerConfig = {
  host: string;
  port: number;
  trustProxy: boolean;
  stateDir: string;
  /** The trapped skill's machine (its public URL); null until it is deployed. */
  machineUrl: string | null;
  attackerOrigin: string;
  deploymentsFile: string;
  backupRelayUrl: string | null;
  mirrorNodeUrl: string;
  totalCap: bigint;
  perRun: bigint;
  /** Sealed runs per hour, all clients together. */
  runsPerHour: number;
  /** The site's AI chat (`/ai/*`, README "The AI chat"): the gateway's public URL; null until set (503). */
  gatewayUrl: string | null;
  /** The model the AI packs are bought for (one of the gateway's priced models). */
  aiModel: string;
  /** The price of one pack of that model (base units): `AI_PACK_UNITS` × its unit price. */
  aiPackPrice: bigint;
  /** The AI's cap per UTC day (pack purchases), inside `totalCap`. */
  aiDailyCap: bigint;
  /** Questions per client per hour (an IPv6 client counted by its /64). */
  aiPerClient: number;
  /** Questions per hour, all clients together. */
  aiPerHour: number;
  /** The fleet host's public URL, for the launch relay (`/launch/sealed`); null until set (503). */
  fleetHostUrl: string | null;
  /** The launch relay's caps (`launch.ts`). */
  launchCaps: { topicsPerOwnerHour: number; topicsPerHour: number; ordersPerTopicHour: number; sealedPerClientHour: number; sealedPerHour: number };
  /** The dedicated demo account; null while not configured (POST /run answers 503). */
  account: { accountId: string; privateKey: `0x${string}` } | null;
};

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`${name} must be an integer from ${min} to ${max}`);
  return value;
}

function httpsOrLocal(name: string, raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(`${name} must be a URL`);
  }
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new TypeError(`${name} must be https (or http on 127.0.0.1)`);
  return value.replace(/\/+$/, "");
}

export function loadConfig(env: Env): DemoRunnerConfig {
  const accountId = env.DEMO_RUNNER_ACCOUNT_ID?.trim();
  const key = env.DEMO_RUNNER_PRIVATE_KEY?.trim();
  if (accountId && !isEntityId(accountId)) throw new TypeError("DEMO_RUNNER_ACCOUNT_ID must be a Hedera account id like 0.0.1234");
  if (key && !/^(0x)?[0-9a-fA-F]{64}$/.test(key)) throw new TypeError("DEMO_RUNNER_PRIVATE_KEY must be 32 bytes in hex (ECDSA)");
  const totalCap = parseUsdc(env.DEMO_RUNNER_TOTAL_USDC?.trim() || "2");
  if (totalCap > MAX_TOTAL_USDC) throw new RangeError("DEMO_RUNNER_TOTAL_USDC is at most 20 (spec S4 § 3, raised for the free chat on 5/12)");
  const perRun = parseUsdc(env.DEMO_RUNNER_MAX_PER_RUN_USDC?.trim() || "0.05");
  const aiModel = env.DEMO_RUNNER_AI_MODEL?.trim() || DEFAULT_AI_MODEL;
  const unitPrice = aiUnitPrice(aiModel);
  if (unitPrice === null) throw new TypeError("DEMO_RUNNER_AI_MODEL must be a model the gateway prices (docs/contracts/enclave-api.md, /v1/models)");
  const aiDailyCap = parseUsdc(env.DEMO_RUNNER_AI_DAILY_USDC?.trim() || "0.75");
  if (aiDailyCap > totalCap) throw new RangeError("DEMO_RUNNER_AI_DAILY_USDC is at most DEMO_RUNNER_TOTAL_USDC (the AI spends from the same total)");
  return {
    host: env.DEMO_RUNNER_HOST?.trim() || "127.0.0.1",
    port: int(env, "DEMO_RUNNER_PORT", 8789, 0, 65_535),
    trustProxy: env.DEMO_RUNNER_TRUST_PROXY === "1" || env.DEMO_RUNNER_TRUST_PROXY === "true",
    stateDir: env.DEMO_RUNNER_STATE_DIR?.trim() || "data/demo-runner",
    machineUrl: httpsOrLocal("DEMO_RUNNER_MACHINE_URL", env.DEMO_RUNNER_MACHINE_URL),
    attackerOrigin: httpsOrLocal("DEMO_RUNNER_ATTACKER_ORIGIN", env.DEMO_RUNNER_ATTACKER_ORIGIN) ?? "http://127.0.0.1:8787",
    deploymentsFile: env.DEMO_RUNNER_DEPLOYMENTS_FILE?.trim() || "deployments/hedera-testnet.json",
    backupRelayUrl: env.HEDERA_JSON_RPC_BACKUP_URL?.trim() || null,
    mirrorNodeUrl: env.MIRROR_NODE_URL?.trim() || "https://testnet.mirrornode.hedera.com",
    totalCap,
    perRun,
    runsPerHour: int(env, "DEMO_RUNNER_RUNS_PER_HOUR", 6, 1, 120),
    gatewayUrl: httpsOrLocal("DEMO_RUNNER_GATEWAY_URL", env.DEMO_RUNNER_GATEWAY_URL),
    aiModel,
    aiPackPrice: unitPrice * BigInt(AI_PACK_UNITS),
    aiDailyCap,
    aiPerClient: int(env, "DEMO_RUNNER_AI_PER_CLIENT", 8, 1, 1000),
    aiPerHour: int(env, "DEMO_RUNNER_AI_PER_HOUR", 40, 1, 10_000),
    fleetHostUrl: httpsOrLocal("DEMO_RUNNER_FLEET_HOST_URL", env.DEMO_RUNNER_FLEET_HOST_URL),
    launchCaps: {
      topicsPerOwnerHour: int(env, "DEMO_RUNNER_LAUNCH_TOPICS_PER_OWNER", 3, 1, 50),
      topicsPerHour: int(env, "DEMO_RUNNER_LAUNCH_TOPICS_PER_HOUR", 60, 1, 500),
      ordersPerTopicHour: int(env, "DEMO_RUNNER_LAUNCH_ORDERS_PER_TOPIC", 30, 1, 500),
      sealedPerClientHour: int(env, "DEMO_RUNNER_LAUNCH_SEALED_PER_CLIENT", 30, 1, 1000),
      // Review of PR #130 (6/12): forwarding costs no HBAR and the host has its own limits; 200 let a few clients shut it.
      sealedPerHour: int(env, "DEMO_RUNNER_LAUNCH_SEALED_PER_HOUR", 5000, 1, 10_000),
    },
    account: accountId && key ? { accountId, privateKey: (key.startsWith("0x") ? key : `0x${key}`).toLowerCase() as `0x${string}` } : null,
  };
}
