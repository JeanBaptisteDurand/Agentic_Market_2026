/**
 * The indexer's settings, from the environment. None of them is a secret: the indexer reads
 * the public mirror node only (no JSON-RPC relay, so no keyed URL ever reaches this service).
 *
 * | Variable | Default | Meaning |
 * |---|---|---|
 * | `API_HOST`, `API_PORT` | `127.0.0.1`, `8788` | where to listen (behind the reverse proxy) |
 * | `API_DEPLOYMENTS_FILE` | `<repo>/deployments/hedera-testnet.json` | contracts and topics (lane A) |
 * | `API_ACCOUNTS_FILE` | `<repo>/services/api/config/accounts.hedera-testnet.json` | our public accounts, for the revenue classes (I12) |
 * | `API_MANIFEST_DIRS` | `<repo>/skills` | where the exact manifest bytes are (`<dir>/<skill>/manifest.json` or `<dir>/*.json`), comma-separated |
 * | `MIRROR_NODE_URL` | the public testnet mirror node | |
 * | `API_REFRESH_MS` | `8000` (5000 to 60000) | how often the cache is rebuilt (spec S4 § 2: every 5 to 10 s) |
 * | `API_DEMO_OWNER` | none | the demo fleet's owner account (`0.0.x`), opened by default on the site |
 * | `API_SITE_URL` | none | the site's https origin, for `liveAgentUrl` in `/api/templates` |
 * | `API_PREVIOUS_RECEIPT_VOTES` | none | the `ReceiptVotes` deployments the current one replaces (`0.0.x`, comma-separated, 4 at most; the deploy script's `PREVIOUS_RECEIPT_VOTES_ADDRESS` chain): their votes count too, each receipt once |
 * | `API_FAUCET_SERVED_FILE` | none | the faucet's `served.jsonl` (same machine): its grants, `sent` or `pending`, count as funded by us (I12), on top of the faucet's transfers read on the mirror node |
 */
import { fileURLToPath } from "node:url";
import { HEDERA_TESTNET, isEntityId } from "@am/sdk";

/** The repository root (this file is `services/api/src/config.ts`). */
export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export type ApiConfig = {
  host: string;
  port: number;
  deploymentsFile: string;
  accountsFile: string;
  manifestDirs: string[];
  mirrorNodeUrl: string;
  refreshMs: number;
  demoOwner: string | null;
  siteUrl: string | null;
  /** Earlier `ReceiptVotes` deployments (`0.0.x`), newest first. */
  previousReceiptVotes: string[];
  /** The faucet's `served.jsonl`; null when not on this machine. */
  faucetServedFile: string | null;
};

/** At most this many earlier `ReceiptVotes` deployments are read. */
export const MAX_PREVIOUS_RECEIPT_VOTES = 4;

export class ConfigError extends Error {
  override name = "ConfigError";
}

export const DEFAULT_REFRESH_MS = 8000;
export const MIN_REFRESH_MS = 5000;
export const MAX_REFRESH_MS = 60_000;

function int(value: string | undefined, fallback: number, what: string, min: number, max: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  if (!/^\d+$/.test(value.trim())) throw new ConfigError(`${what} must be a whole number`);
  const n = Number(value.trim());
  if (n < min || n > max) throw new ConfigError(`${what} must be between ${min} and ${max}`);
  return n;
}

/** An http(s) origin or base URL without credentials, query or fragment. */
function baseUrl(value: string, what: string, options: { httpsOnly: boolean }): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`${what} is not a URL`);
  }
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && (local || !options.httpsOnly))) {
    throw new ConfigError(`${what} must be an https URL`);
  }
  if (url.username || url.password || url.search || url.hash) throw new ConfigError(`${what} must not carry credentials, a query or a fragment`);
  return url.href.replace(/\/+$/, "");
}

export function configFromEnv(env: Record<string, string | undefined> = process.env): ApiConfig {
  const demoOwner = env.API_DEMO_OWNER?.trim() || null;
  if (demoOwner !== null && !isEntityId(demoOwner)) throw new ConfigError("API_DEMO_OWNER must be a Hedera account id like 0.0.1234");
  const siteUrl = env.API_SITE_URL?.trim() ? baseUrl(env.API_SITE_URL.trim(), "API_SITE_URL", { httpsOnly: true }) : null;
  if (siteUrl !== null && !siteUrl.startsWith("https://")) throw new ConfigError("API_SITE_URL must be https (it is published in liveAgentUrl)");
  const previousReceiptVotes = (env.API_PREVIOUS_RECEIPT_VOTES ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
  if (previousReceiptVotes.some((x) => !isEntityId(x))) throw new ConfigError("API_PREVIOUS_RECEIPT_VOTES must list contract ids like 0.0.1234, comma-separated");
  if (previousReceiptVotes.length > MAX_PREVIOUS_RECEIPT_VOTES) throw new ConfigError(`API_PREVIOUS_RECEIPT_VOTES lists more than ${MAX_PREVIOUS_RECEIPT_VOTES} deployments`);
  const manifestDirs = (env.API_MANIFEST_DIRS?.trim() ? env.API_MANIFEST_DIRS.split(",") : [`${REPO_ROOT}skills`])
    .map((d) => d.trim())
    .filter((d) => d.length > 0);
  return {
    host: env.API_HOST?.trim() || "127.0.0.1",
    port: int(env.API_PORT, 8788, "API_PORT", 1, 65_535),
    deploymentsFile: env.API_DEPLOYMENTS_FILE?.trim() || `${REPO_ROOT}deployments/hedera-testnet.json`,
    accountsFile: env.API_ACCOUNTS_FILE?.trim() || `${REPO_ROOT}services/api/config/accounts.hedera-testnet.json`,
    manifestDirs,
    mirrorNodeUrl: env.MIRROR_NODE_URL?.trim()
      ? baseUrl(env.MIRROR_NODE_URL.trim(), "MIRROR_NODE_URL", { httpsOnly: true })
      : HEDERA_TESTNET.mirrorNodeUrl,
    refreshMs: int(env.API_REFRESH_MS, DEFAULT_REFRESH_MS, "API_REFRESH_MS", MIN_REFRESH_MS, MAX_REFRESH_MS),
    demoOwner,
    siteUrl,
    previousReceiptVotes,
    faucetServedFile: env.API_FAUCET_SERVED_FILE?.trim() || null,
  };
}
