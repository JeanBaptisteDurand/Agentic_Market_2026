/**
 * The guarded local mode (docs/rehearsal.md): our scripts run against a LOCAL Hedera network
 * (`@hashgraph/hedera-local` 2.40.2: consensus node, mirror node and JSON-RPC relay on this
 * machine, EVM chain id 298) only when BOTH hold:
 *
 * 1. the explicit setting `HEDERA_LOCAL_REHEARSAL=1` (exactly `1`; any other non-empty value is
 *    refused, so a typo never turns it on or off silently), with `HEDERA_NETWORK` unset or `local`;
 * 2. EVERY network address the scripts would use is on this machine: the JSON-RPC relay
 *    (`HEDERA_JSON_RPC_URL`, required), the mirror node (`MIRROR_NODE_URL`, required, and
 *    `HEDERA_MIRROR_NODE_URL` if set), the consensus node (`HEDERA_LOCAL_NODE`, default
 *    `127.0.0.1:50211`) and its mirror gRPC (`HEDERA_LOCAL_MIRROR_GRPC`, default
 *    `127.0.0.1:5600`). A keyed backup relay (`HEDERA_JSON_RPC_BACKUP_URL`) is refused: it is
 *    always remote.
 *
 * Before anything is signed, `assertLocalNetworkLive` (localLive.ts) then checks that the relay
 * answers chain id 298 (a tunnel from localhost to a real network answers 296 or 295 and is
 * refused) and that the mirror node lists the local node (see localLive.ts for what is not
 * checked: a deliberate port forward of the consensus node's gRPC port alone). Only
 * create-topics, publish-skill and associate-usdc (`assertNetwork`, then `assertLocalNetworkLive`
 * before any read or send) and the read-only preflight know this mode; every other script refuses it
 * (`assertTestnet`). Without the setting, nothing changes: the scripts are testnet only, as before.
 */
import { NetworkRefused, setting, type Env } from "./env.ts";

export const LOCAL_REHEARSAL_SETTING = "HEDERA_LOCAL_REHEARSAL";
/** The EVM chain id of the local network (`contracts.chainId` of hedera-local). */
export const HEDERA_LOCAL_CHAIN_ID = 298;
/** The `network` field of the local deployments file (never `hedera-testnet`). */
export const HEDERA_LOCAL_NETWORK = "hedera-local";
/** The consensus node of hedera-local and its node account. */
export const DEFAULT_LOCAL_NODE = "127.0.0.1:50211";
export const DEFAULT_LOCAL_MIRROR_GRPC = "127.0.0.1:5600";
export const LOCAL_NODE_ACCOUNT_ID = "0.0.3";
/** Where the local deployments file lives (git-ignored); never `deployments/`. */
export const LOCAL_DEPLOYMENTS_FILE = "ops/rehearsal/out/hedera-local.json";

export type LocalNetwork = {
  chainId: typeof HEDERA_LOCAL_CHAIN_ID;
  jsonRpcUrl: string;
  mirrorNodeUrl: string;
  /** `host:port` of the consensus node (gRPC). */
  consensusNode: string;
  nodeAccountId: string;
  /** `host:port` of the mirror node's gRPC (topic subscriptions of the Hedera SDK). */
  mirrorGrpc: string;
};

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** Whether a hostname is this machine (never a name that merely starts with "localhost"). */
export function isLocalHostname(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname.toLowerCase());
}

/** An http(s) URL on this machine, without credentials; its value is never put in an error. */
function localUrl(env: Env, name: string, required: boolean): string | undefined {
  const value = setting(env, name);
  if (value === undefined) {
    if (required) throw new NetworkRefused(`local rehearsal: ${name} is required (a URL on 127.0.0.1)`);
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new NetworkRefused(`local rehearsal: ${name} is not a URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new NetworkRefused(`local rehearsal: ${name} must be http(s)`);
  if (url.username || url.password) throw new NetworkRefused(`local rehearsal: ${name} must not carry credentials`);
  if (!isLocalHostname(url.hostname)) throw new NetworkRefused(`local rehearsal: ${name} is not on this machine (127.0.0.1 or localhost only)`);
  return value.replace(/\/+$/, "");
}

/** A `host:port` on this machine. */
function localHostPort(env: Env, name: string, fallback: string): string {
  const value = setting(env, name) ?? fallback;
  const match = /^(\[[^\]]+\]|[^:/\s]+):(\d{1,5})$/.exec(value);
  if (!match || !isLocalHostname(match[1] as string)) throw new NetworkRefused(`local rehearsal: ${name} must be host:port on this machine (127.0.0.1)`);
  return value;
}

/**
 * The local network when the local mode is on, null when it is off. Throws `NetworkRefused` when
 * the setting is on but any condition fails (never falls back to testnet in that case).
 */
export function localRehearsal(env: Env): LocalNetwork | null {
  const flag = setting(env, LOCAL_REHEARSAL_SETTING);
  if (flag === undefined || flag === "0") return null;
  if (flag !== "1") throw new NetworkRefused(`${LOCAL_REHEARSAL_SETTING} must be 1 (on) or unset (off)`);
  const network = setting(env, "HEDERA_NETWORK");
  if (network !== undefined && network !== "local") throw new NetworkRefused(`local rehearsal: HEDERA_NETWORK must be "local" or unset`);
  if (setting(env, "HEDERA_JSON_RPC_BACKUP_URL") !== undefined) throw new NetworkRefused("local rehearsal: HEDERA_JSON_RPC_BACKUP_URL must be unset (a backup relay is remote)");
  const jsonRpcUrl = localUrl(env, "HEDERA_JSON_RPC_URL", true) as string;
  const mirrorNodeUrl = localUrl(env, "MIRROR_NODE_URL", true) as string;
  localUrl(env, "HEDERA_MIRROR_NODE_URL", false);
  return {
    chainId: HEDERA_LOCAL_CHAIN_ID,
    jsonRpcUrl,
    mirrorNodeUrl,
    consensusNode: localHostPort(env, "HEDERA_LOCAL_NODE", DEFAULT_LOCAL_NODE),
    nodeAccountId: LOCAL_NODE_ACCOUNT_ID,
    mirrorGrpc: localHostPort(env, "HEDERA_LOCAL_MIRROR_GRPC", DEFAULT_LOCAL_MIRROR_GRPC),
  };
}
