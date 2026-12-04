/**
 * The live check of the guarded local mode, run before any transaction is signed: the addresses
 * being on 127.0.0.1 (`localRehearsal`) is not enough, since a port forward on 127.0.0.1 can lead
 * to a real network. So, before a script of the local mode sends anything:
 *
 * 1. the JSON-RPC relay answers chain id 298 (no public Hedera network does: testnet 296,
 *    mainnet 295, previewnet 297);
 * 2. the mirror node lists the local consensus node's account (`0.0.3`) among its nodes.
 *
 * Not checked (docs/rehearsal.md § 3): that the consensus node's gRPC port (`HEDERA_LOCAL_NODE`,
 * on 127.0.0.1) is the local node and not a port forward to a real one. The free query that could
 * show it (`CryptoGetAccountBalance`, compared with the local mirror node) was removed from the
 * consensus node, and the Hedera SDK 2.91 refuses it (measured on the local network, 4/12); every
 * other query is paid, i.e. signed. Such a forward would have to be set up on purpose.
 *
 * Every failure is a `NetworkRefused` that never quotes a setting's value.
 */
import { NetworkRefused, assertNetworkChainId, type Env } from "./env.ts";
import { localRehearsal, type LocalNetwork } from "./localRehearsal.ts";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type LocalLiveDeps = {
  fetch?: FetchLike;
};

async function readJson(fetchFn: FetchLike, url: string, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchFn(url, init);
  } catch {
    return null;
  }
  if (!response.ok) return null;
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

/**
 * Runs the two checks; returns the local network. Throws `NetworkRefused` when the local mode is off
 * (this check is only for it) or when any check fails.
 */
export async function assertLocalNetworkLive(env: Env, deps: LocalLiveDeps = {}): Promise<LocalNetwork> {
  const local = localRehearsal(env);
  if (local === null) throw new NetworkRefused("the local network check runs only in the guarded local mode");
  const fetchFn: FetchLike = deps.fetch ?? ((url, init) => fetch(url, init));

  // 1. the relay's chain id
  const chain = (await readJson(fetchFn, local.jsonRpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
  })) as { result?: unknown } | null;
  const chainId = typeof chain?.result === "string" && /^0x[0-9a-fA-F]+$/.test(chain.result) ? Number(chain.result) : Number.NaN;
  if (!Number.isFinite(chainId)) throw new NetworkRefused("local rehearsal: the relay (HEDERA_JSON_RPC_URL) did not answer eth_chainId");
  assertNetworkChainId(env, chainId);

  // 2. the mirror node knows the local consensus node
  const nodes = (await readJson(fetchFn, `${local.mirrorNodeUrl}/api/v1/network/nodes?limit=25`)) as { nodes?: Array<{ node_account_id?: unknown }> } | null;
  if (!nodes?.nodes?.some((n) => n.node_account_id === local.nodeAccountId)) {
    throw new NetworkRefused(`local rehearsal: the mirror node (MIRROR_NODE_URL) does not list the local consensus node ${local.nodeAccountId}`);
  }

  return local;
}
