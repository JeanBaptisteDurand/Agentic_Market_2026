/**
 * The rehearsal's environment: the local network's addresses (defaults of hedera-local 2.40.2),
 * checked by the same guard as our scripts (`localRehearsal`, ops/src/localRehearsal.ts), and the
 * relay's chain id (298) checked before anything is sent. Nothing here is a secret.
 */
import { localRehearsal, type LocalNetwork } from "../../src/localRehearsal.ts";
import { assertNetworkChainId } from "../../src/env.ts";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const REHEARSAL_DIR = fileURLToPath(new URL("../", import.meta.url));
/** Everything the run writes: the local deployments file, the external block, the results (git-ignored). */
export const OUT_DIR = `${REHEARSAL_DIR}out`;
export const LOCAL_DEPLOYMENTS = `${OUT_DIR}/hedera-local.json`;
export const EXTERNAL_FILE = `${OUT_DIR}/external.json`;
export const RESULTS_FILE = `${OUT_DIR}/results.json`;

/** The settings the rehearsal runs with (the local mode on, every address on 127.0.0.1). */
export const REHEARSAL_ENV = {
  HEDERA_LOCAL_REHEARSAL: "1",
  HEDERA_NETWORK: "local",
  HEDERA_JSON_RPC_URL: "http://127.0.0.1:7546",
  MIRROR_NODE_URL: "http://127.0.0.1:5551",
  HEDERA_LOCAL_NODE: "127.0.0.1:50211",
  HEDERA_LOCAL_MIRROR_GRPC: "127.0.0.1:5600",
} as const;

/** The local network, or a refusal: never runs against anything that is not on this machine and answering 298. */
export async function requireLocalNetwork(env: Record<string, string | undefined> = REHEARSAL_ENV): Promise<LocalNetwork> {
  const local = localRehearsal(env);
  if (local === null) throw new Error("the rehearsal runs only in the guarded local mode (HEDERA_LOCAL_REHEARSAL=1)");
  let json: { result?: string } = {};
  for (let attempt = 0; ; attempt++) {
    try {
      // a fresh connection: the relay closes idle keep-alive sockets ("other side closed")
      const response = await fetch(local.jsonRpcUrl, { method: "POST", headers: { "content-type": "application/json", connection: "close" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) });
      json = (await response.json()) as { result?: string };
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  assertNetworkChainId(env, Number(json.result));
  return local;
}
