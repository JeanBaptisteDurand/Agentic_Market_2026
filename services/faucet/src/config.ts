/**
 * The faucet's settings, from the environment (README). The key is read here and handed to the
 * transfer module only; it is never printed, never in a response and never in an error.
 */
import { HEDERA_TESTNET_EXTERNAL, isEntityId, parseHbar, parseUsdc } from "@am/sdk";
import type { FaucetOptions } from "./app.ts";

type Env = Readonly<Record<string, string | undefined>>;

export type FaucetConfig = {
  host: string;
  port: number;
  trustProxy: boolean;
  stateDir: string;
  mirrorNodeUrl: string;
  options: FaucetOptions;
  /** Null when the account is not configured: the service runs and answers 503. */
  account: { accountId: string; privateKeyHex: string } | null;
};

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`${name} must be an integer from ${min} to ${max}`);
  return value;
}

export function loadConfig(env: Env): FaucetConfig {
  const accountId = env.FAUCET_ACCOUNT_ID?.trim();
  const key = env.FAUCET_PRIVATE_KEY?.trim();
  if (accountId && !isEntityId(accountId)) throw new TypeError("FAUCET_ACCOUNT_ID must be a Hedera account id like 0.0.1234");
  if (key && !/^(0x)?[0-9a-fA-F]{64}$/.test(key)) throw new TypeError("FAUCET_PRIVATE_KEY must be 32 bytes in hex (ECDSA)");
  const usdc = parseUsdc(env.FAUCET_USDC?.trim() || "0.50");
  const tinybars = parseHbar(env.FAUCET_HBAR?.trim() || "1");
  if (usdc > 2_000_000n || tinybars > 500_000_000n) throw new RangeError("FAUCET_USDC is at most 2 and FAUCET_HBAR at most 5 per grant");
  return {
    host: env.FAUCET_HOST?.trim() || "127.0.0.1",
    port: int(env, "FAUCET_PORT", 8790, 0, 65_535),
    trustProxy: env.FAUCET_TRUST_PROXY === "1" || env.FAUCET_TRUST_PROXY === "true",
    stateDir: env.FAUCET_STATE_DIR?.trim() || "data/faucet",
    mirrorNodeUrl: env.MIRROR_NODE_URL?.trim() || "https://testnet.mirrornode.hedera.com",
    options: {
      tinybars,
      usdc,
      dailyGrants: int(env, "FAUCET_DAILY_GRANTS", 40, 1, 10_000),
      dailyUsdc: parseUsdc(env.FAUCET_DAILY_USDC?.trim() || "20"),
      windowMs: int(env, "FAUCET_WINDOW_HOURS", 24, 1, 24 * 30) * 60 * 60 * 1000,
      perNetwork: int(env, "FAUCET_PER_NETWORK", 3, 1, 1000),
    },
    account: accountId && key ? { accountId, privateKeyHex: key } : null,
  };
}

export const USDC_TOKEN_ID = HEDERA_TESTNET_EXTERNAL.usdc.tokenId;
