/**
 * The demo runner's settings, from the environment (README). The demo account's key is read here
 * and handed to the payment signer only; it is never printed, never in a response or an error.
 */
import { isEntityId, parseUsdc } from "@am/sdk";
import { MAX_TOTAL_USDC } from "./budget.ts";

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
  if (totalCap > MAX_TOTAL_USDC) throw new RangeError("DEMO_RUNNER_TOTAL_USDC is at most 2 (spec S4 § 3)");
  const perRun = parseUsdc(env.DEMO_RUNNER_MAX_PER_RUN_USDC?.trim() || "0.05");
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
    account: accountId && key ? { accountId, privateKey: (key.startsWith("0x") ? key : `0x${key}`).toLowerCase() as `0x${string}` } : null,
  };
}
