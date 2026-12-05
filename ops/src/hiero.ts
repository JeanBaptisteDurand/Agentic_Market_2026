/**
 * The real Hedera adapters of the ops scripts: always `Client.forTestnet()` (no other network can
 * be chosen), the payer and its key from the environment, and errors that never carry a key.
 */
import { AccountId, Client, ContractExecuteTransaction, ContractId, Hbar, KeyList, PublicKey, Status, TopicCreateTransaction, TopicId, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { createMirrorNodeClient, toDashTransactionId } from "@am/sdk";
import { z } from "zod";
import type { Env } from "./env.ts";
import type { LoadedKey } from "./keys.ts";
import { localRehearsal } from "./localRehearsal.ts";
import type { MirrorTopic, TopicCreator, TopicReader } from "./topics.ts";

export class HederaStepError extends Error {
  override name = "HederaStepError";
}

/**
 * The most one ops transaction may cost, HBAR: the client's default max fee (a cap; Hedera charges
 * the real fee). Measured on testnet on December 5, 2026: an account creation ≈ 1 HBAR, a token
 * association ≈ 1.06 HBAR (three at once ≈ 3.2 HBAR), an allowance about the same; the SDK's own
 * defaults (1 HBAR for a transfer, 2 for an account creation, an allowance or a contract call) leave
 * no margin. A transaction that names its own max fee (the HOL registry's) keeps it.
 */
export const OPS_MAX_TRANSACTION_FEE_HBAR = 10;

function capped(client: Client): Client {
  client.setDefaultMaxTransactionFee(new Hbar(OPS_MAX_TRANSACTION_FEE_HBAR));
  return client;
}

/** A Hedera testnet client paid by `accountId` with `key`, each transaction capped at `OPS_MAX_TRANSACTION_FEE_HBAR`. */
export function testnetClient(accountId: string, key: LoadedKey): Client {
  const client = Client.forTestnet();
  client.setOperator(AccountId.fromString(accountId), key.privateKey);
  return capped(client);
}

/**
 * The client of the environment: Hedera testnet, or, only in the guarded local mode
 * (`localRehearsal`: `HEDERA_LOCAL_REHEARSAL=1` and every address on 127.0.0.1), the local
 * consensus node. Never any other network.
 */
export function networkClient(env: Env, accountId: string, key: LoadedKey): Client {
  const local = localRehearsal(env);
  if (local === null) return testnetClient(accountId, key);
  const client = Client.forNetwork({ [local.consensusNode]: AccountId.fromString(local.nodeAccountId) }).setMirrorNetwork([local.mirrorGrpc]);
  client.setOperator(AccountId.fromString(accountId), key.privateKey);
  return capped(client);
}

/**
 * Hedera SDK errors may quote what they were given: keep only a status name they carry
 * (`INSUFFICIENT_PAYER_BALANCE`: capitals with at least one underscore, which no hex key has).
 */
export function safeReason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const status = /\b[A-Z]+(?:_[A-Z0-9]+)+\b/.exec(text)?.[0];
  return status ?? "the transaction failed";
}

export function hieroTopicCreator(client: Client): TopicCreator {
  return {
    async create({ memo, adminKey, submitKeys }) {
      const submit = submitKeys.length === 1 ? PublicKey.fromStringECDSA(submitKeys[0] as string) : new KeyList(submitKeys.map((k) => PublicKey.fromStringECDSA(k)), 1);
      try {
        const response = await new TopicCreateTransaction().setTopicMemo(memo).setAdminKey(PublicKey.fromStringECDSA(adminKey)).setSubmitKey(submit).execute(client);
        const receipt = await response.getReceipt(client);
        if (receipt.status !== Status.Success || !receipt.topicId) throw new HederaStepError(`topic creation: ${receipt.status.toString()}`);
        return { topicId: receipt.topicId.toString(), txId: toDashTransactionId(response.transactionId.toString()) };
      } catch (error) {
        if (error instanceof HederaStepError) throw error;
        throw new HederaStepError(`topic creation failed: ${safeReason(error)}`);
      }
    },
  };
}

const MirrorKeySchema = z.object({ _type: z.string(), key: z.string() }).nullable().optional();
const MirrorTopicSchema = z.object({ memo: z.string().optional(), admin_key: MirrorKeySchema, submit_key: MirrorKeySchema, deleted: z.boolean().optional() });

export function mirrorTopicReader(mirrorBaseUrl: string, fetchFn?: (url: string, init?: RequestInit) => Promise<Response>): TopicReader {
  const mirror = createMirrorNodeClient({ baseUrl: mirrorBaseUrl, ...(fetchFn ? { fetch: fetchFn } : {}) });
  return {
    async get(topicId): Promise<MirrorTopic | null> {
      const json = await mirror.getJson(`/api/v1/topics/${topicId}`);
      if (json === null) return null;
      const t = MirrorTopicSchema.parse(json);
      const key = (k: z.infer<typeof MirrorKeySchema>) => (k ? { type: k._type, key: k.key } : null);
      return { memo: t.memo ?? "", adminKey: key(t.admin_key), submitKey: key(t.submit_key), deleted: t.deleted ?? false };
    },
  };
}

/** `ContractExecuteTransaction` (gives the Hedera transaction id directly, unlike the relay). */
export async function executeContract(client: Client, contractId: string, data: `0x${string}`, gas: number): Promise<{ txId: string }> {
  try {
    const response = await new ContractExecuteTransaction().setContractId(ContractId.fromString(contractId)).setGas(gas).setFunctionParameters(Buffer.from(data.slice(2), "hex")).execute(client);
    const receipt = await response.getReceipt(client);
    if (receipt.status !== Status.Success) throw new HederaStepError(`contract call: ${receipt.status.toString()}`);
    return { txId: toDashTransactionId(response.transactionId.toString()) };
  } catch (error) {
    if (error instanceof HederaStepError) throw error;
    throw new HederaStepError(`contract call failed: ${safeReason(error)}`);
  }
}

/** One HCS message (chunked by the SDK when over 1024 bytes); returns its first sequence number. */
export async function submitTopicMessage(client: Client, topicId: string, bytes: Uint8Array): Promise<{ txId: string; sequenceNumber: number }> {
  try {
    const response = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(topicId)).setMessage(bytes).setMaxChunks(20).execute(client);
    const receipt = await response.getReceipt(client);
    if (receipt.status !== Status.Success) throw new HederaStepError(`topic message: ${receipt.status.toString()}`);
    return { txId: toDashTransactionId(response.transactionId.toString()), sequenceNumber: Number(receipt.topicSequenceNumber?.toString() ?? "0") };
  } catch (error) {
    if (error instanceof HederaStepError) throw error;
    throw new HederaStepError(`topic message failed: ${safeReason(error)}`);
  }
}
