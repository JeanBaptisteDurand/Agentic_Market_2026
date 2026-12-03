/**
 * A small JSON-RPC client for Hedera's EVM relays, with ordered fallback and timeouts.
 *
 * - Order (spec S4 § 4): Hashio, then the backup relay (Validation Cloud or QuickNode, keyed:
 *   server side only), then `https://296.rpc.thirdweb.com`. Code that runs on a user's machine
 *   (the bridge, the MCP, the panel) never gets a keyed URL: Hashio, then thirdweb.
 * - A relay that fails (network error, timeout, HTTP error, rate limit, invalid JSON) is
 *   skipped; a JSON-RPC error from a working relay (a revert, a bad parameter) is an answer
 *   and is thrown as `JsonRpcError`, without trying the next relay.
 * - Errors name relays by label or host only: a keyed URL (the key is in the path) is never
 *   printed.
 * - `fetch` is injectable, so tests run offline.
 */
import type { Hex } from "viem";
import { HEDERA_TESTNET } from "./constants.ts";

/** The subset of `fetch` we use; the global `fetch` fits. */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type RelayEndpoint = string | { url: string; label: string };

export class JsonRpcError extends Error {
  override name = "JsonRpcError";
  readonly code: number;
  readonly data: unknown;
  constructor(message: string, code: number, data: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

export type RelayAttempt = { relay: string; reason: string };

export class RelayUnavailableError extends Error {
  override name = "RelayUnavailableError";
  readonly attempts: RelayAttempt[];
  constructor(attempts: RelayAttempt[]) {
    super(`no JSON-RPC relay answered: ${attempts.map((a) => `${a.relay} (${a.reason})`).join(", ")}`);
    this.attempts = attempts;
  }
}

/** The relays for code running on a user's machine: Hashio, then thirdweb (no key ever). */
export const PUBLIC_RELAYS: readonly RelayEndpoint[] = [
  { url: HEDERA_TESTNET.hashioUrl, label: "hashio" },
  { url: HEDERA_TESTNET.thirdwebUrl, label: "thirdweb" },
];

/** Server side: Hashio, then the keyed backup relay (from the server's `.env`), then thirdweb. */
export function serverRelays(backupUrl?: string | null): RelayEndpoint[] {
  const relays: RelayEndpoint[] = [{ url: HEDERA_TESTNET.hashioUrl, label: "hashio" }];
  if (backupUrl) relays.push({ url: backupUrl, label: "backup" });
  relays.push({ url: HEDERA_TESTNET.thirdwebUrl, label: "thirdweb" });
  return relays;
}

/** JSON-RPC error codes that mean "this relay is overloaded or broken", not "your call failed". */
const RELAY_FAULT_CODES = new Set([-32005, -32603, -32002]);

function labelOf(endpoint: RelayEndpoint): { url: string; label: string } {
  if (typeof endpoint !== "string") return endpoint;
  let label = "relay";
  try {
    label = new URL(endpoint).host;
  } catch {
    // keep "relay": never print a URL we could not parse
  }
  return { url: endpoint, label };
}

export type JsonRpcClientOptions = {
  relays: readonly RelayEndpoint[];
  fetch?: FetchLike;
  /** Per relay attempt; default 8 s. */
  timeoutMs?: number;
};

export type JsonRpcClient = {
  request<T = unknown>(method: string, params?: readonly unknown[]): Promise<T>;
  /** `eth_call`; returns the raw result bytes. */
  ethCall(call: { to: string; data: Hex; from?: string }, block?: string): Promise<Hex>;
  /** `eth_chainId` as a number (296 on Hedera testnet). */
  chainId(): Promise<number>;
  blockNumber(): Promise<bigint>;
  /** `eth_getBalance`: Hedera's relay answers in weibars (1 tinybar = 10^10 weibars). */
  getBalance(address: string, block?: string): Promise<bigint>;
};

export function createJsonRpcClient(options: JsonRpcClientOptions): JsonRpcClient {
  if (options.relays.length === 0) throw new Error("at least one JSON-RPC relay is needed");
  const endpoints = options.relays.map(labelOf);
  const fetchFn: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 8000;
  let nextId = 1;

  async function request<T = unknown>(method: string, params: readonly unknown[] = []): Promise<T> {
    const attempts: RelayAttempt[] = [];
    const body = JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params });
    for (const { url, label } of endpoints) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchFn(url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body,
          signal: controller.signal,
        });
        if (!response.ok) {
          attempts.push({ relay: label, reason: `HTTP ${response.status}` });
          continue;
        }
        let payload: unknown;
        try {
          payload = JSON.parse(await response.text());
        } catch {
          attempts.push({ relay: label, reason: controller.signal.aborted ? `timeout after ${timeoutMs} ms` : "invalid JSON" });
          continue;
        }
        if (typeof payload !== "object" || payload === null) {
          attempts.push({ relay: label, reason: "invalid JSON-RPC response" });
          continue;
        }
        const reply = payload as { result?: unknown; error?: { code?: unknown; message?: unknown; data?: unknown } };
        if (reply.error !== undefined && reply.error !== null) {
          const code = typeof reply.error.code === "number" ? reply.error.code : 0;
          const message = typeof reply.error.message === "string" ? reply.error.message : "JSON-RPC error";
          if (RELAY_FAULT_CODES.has(code)) {
            attempts.push({ relay: label, reason: `JSON-RPC ${code}` });
            continue;
          }
          throw new JsonRpcError(message, code, reply.error.data);
        }
        if (!("result" in reply)) {
          attempts.push({ relay: label, reason: "no result" });
          continue;
        }
        return reply.result as T;
      } catch (error) {
        if (error instanceof JsonRpcError) throw error;
        attempts.push({ relay: label, reason: controller.signal.aborted ? `timeout after ${timeoutMs} ms` : "network error" });
      } finally {
        clearTimeout(timer);
      }
    }
    throw new RelayUnavailableError(attempts);
  }

  const hexToBigInt = (value: unknown, what: string): bigint => {
    if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value)) throw new JsonRpcError(`bad ${what}: ${String(value)}`, 0, value);
    return BigInt(value);
  };

  return {
    request,
    async ethCall(call, block = "latest") {
      const result = await request<unknown>("eth_call", [{ ...call }, block]);
      if (typeof result !== "string" || !/^0x(?:[0-9a-fA-F]{2})*$/.test(result)) throw new JsonRpcError("bad eth_call result", 0, result);
      return result.toLowerCase() as Hex;
    },
    async chainId() {
      return Number(hexToBigInt(await request("eth_chainId"), "chain id"));
    },
    async blockNumber() {
      return hexToBigInt(await request("eth_blockNumber"), "block number");
    },
    async getBalance(address, block = "latest") {
      return hexToBigInt(await request("eth_getBalance", [address, block]), "balance");
    },
  };
}
