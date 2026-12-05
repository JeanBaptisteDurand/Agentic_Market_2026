/**
 * The launch relay's real parts (`launch.ts`): the demo account's HCS client (Hiero; its key is the
 * topics' only submit key, every transaction capped at `LAUNCH_MAX_FEE_HBAR`), and the mirror node's
 * reads (an account's key, a topic's memo and submit key). Loaded only by `main.ts`.
 */
import { AccountId, Client, Hbar, PrivateKey, PublicKey, TopicCreateTransaction, TopicMessageSubmitTransaction, type TransactionId } from "@hiero-ledger/sdk";
import type { DemoRunnerConfig } from "./config.ts";
import { ownerOfMemo, type LaunchRelayDeps, type OwnerAccountKey, type RelayHcs } from "./launch.ts";

/** The most one relay transaction may cost (a topic ≈ 0.01 USD, a message ≈ 0.0001 USD; a cap, never the price). */
export const LAUNCH_MAX_FEE_HBAR = 5;

const dashTxId = (id: TransactionId): string =>
  id.accountId === null || id.validStart === null ? "unknown" : `${id.accountId.toString()}-${id.validStart.seconds.toString()}-${id.validStart.nanos.toString().padStart(9, "0")}`;

/** The EVM address of a compressed secp256k1 key, lowercase; null if malformed. */
export function ecdsaAddress(publicKey: string): string | null {
  if (!/^0[23][0-9a-fA-F]{64}$/.test(publicKey)) return null;
  try {
    return `0x${PublicKey.fromStringECDSA(publicKey).toEvmAddress().replace(/^0x/, "").toLowerCase()}`;
  } catch {
    return null;
  }
}

/** The mirror node's `key` of an account (the fleet host's `ownerKeyFromMirror`). */
export function ownerKeyFromMirror(json: unknown): OwnerAccountKey | null {
  if (typeof json !== "object" || json === null) return null;
  const a = json as { key?: { _type?: unknown; key?: unknown } | null; evm_address?: unknown; deleted?: unknown };
  if (a.deleted === true) return null;
  const evmAddress = typeof a.evm_address === "string" && /^0x[0-9a-fA-F]{40}$/.test(a.evm_address) ? a.evm_address.toLowerCase() : null;
  const type = a.key?._type;
  const key = typeof a.key?.key === "string" ? a.key.key.toLowerCase() : null;
  if (type === "ECDSA_SECP256K1" && key !== null && /^0[23][0-9a-f]{64}$/.test(key)) return { keyType: "ecdsa", publicKey: key, evmAddress };
  if (type === "ED25519" && key !== null && /^[0-9a-f]{64}$/.test(key)) return { keyType: "ed25519", publicKey: key, evmAddress };
  return { keyType: "other", publicKey: null, evmAddress };
}

export function hieroRelayHcs(account: { accountId: string; privateKey: `0x${string}` }): RelayHcs & { publicKey: string; close(): void } {
  const key = PrivateKey.fromStringECDSA(account.privateKey.slice(2));
  const client = Client.forTestnet().setOperator(AccountId.fromString(account.accountId), key);
  client.setDefaultMaxTransactionFee(new Hbar(LAUNCH_MAX_FEE_HBAR));
  return {
    publicKey: key.publicKey.toStringRaw().toLowerCase(),
    async createTopic(memo) {
      const response = await new TopicCreateTransaction().setTopicMemo(memo.slice(0, 100)).setSubmitKey(key.publicKey).execute(client);
      const receipt = await response.getReceipt(client);
      if (receipt.topicId === null) throw new Error("the topic was not created");
      return { topicId: receipt.topicId.toString(), txId: dashTxId(response.transactionId) };
    },
    async submit(topicId, message) {
      const responses = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(message).setMaxChunks(20).executeAll(client);
      const first = responses[0];
      if (!first) throw new Error("no message was sent");
      for (const r of responses) await r.getReceipt(client);
      return { txId: dashTxId(first.transactionId) };
    },
    close: () => client.close(),
  };
}

/** The mirror-node reads of the relay (read only, public). */
export function mirrorLaunchReads(mirrorNodeUrl: string, relayPublicKey: string | null, fetchFn: typeof globalThis.fetch = globalThis.fetch): Pick<LaunchRelayDeps, "ownerKey" | "topicOwner"> {
  const base = mirrorNodeUrl.replace(/\/+$/, "");
  const get = async (path: string): Promise<unknown | null> => {
    const r = await fetchFn(`${base}${path}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`mirror node ${r.status}`);
    return r.json();
  };
  return {
    async ownerKey(accountId) {
      return ownerKeyFromMirror(await get(`/api/v1/accounts/${accountId}?transactions=false`));
    },
    async topicOwner(topicId) {
      if (relayPublicKey === null) return null;
      const t = (await get(`/api/v1/topics/${topicId}`)) as { memo?: unknown; submit_key?: { _type?: unknown; key?: unknown } | null; deleted?: unknown } | null;
      if (t === null || t.deleted === true || typeof t.memo !== "string") return null;
      const submit = t.submit_key;
      if (submit?._type !== "ECDSA_SECP256K1" || typeof submit.key !== "string" || submit.key.toLowerCase() !== relayPublicKey) return null;
      return ownerOfMemo(t.memo);
    },
  };
}

/** The launch relay's dependencies from the settings; `hcs` null without the demo account. */
export function realLaunchRelay(config: DemoRunnerConfig): { deps: Omit<LaunchRelayDeps, "clientKey" | "now">; missing: string[] } {
  const missing: string[] = [];
  if (config.account === null) missing.push("DEMO_RUNNER_ACCOUNT_ID and DEMO_RUNNER_PRIVATE_KEY");
  if (config.fleetHostUrl === null) missing.push("DEMO_RUNNER_FLEET_HOST_URL");
  const hcs = config.account === null ? null : hieroRelayHcs(config.account);
  return {
    deps: {
      hcs,
      ...mirrorLaunchReads(config.mirrorNodeUrl, hcs?.publicKey ?? null),
      ecdsaAddress,
      fleetHostUrl: config.fleetHostUrl,
      fetch: globalThis.fetch,
      caps: config.launchCaps,
    },
    missing,
  };
}
