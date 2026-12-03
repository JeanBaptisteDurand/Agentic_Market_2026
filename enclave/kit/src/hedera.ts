/**
 * The machine's own Hedera account (spec S2 § 1, step 4), behind an interface so tests stay
 * offline:
 * - the operator sends 25 HBAR to the machine's EVM address: Hedera creates a *hollow* account
 *   (an account number and the alias, no key). It can receive HBAR and tokens (USDC is
 *   associated automatically, HIP-904) but cannot send anything yet;
 * - the machine completes it with its first transaction, paid and signed by itself: the
 *   creation of its `ledger-<agent>` topic, with its own key as submit key. Hedera reads the
 *   ECDSA public key from the signature, derives the EVM address, matches the alias and sets the
 *   key on the account (docs.hedera.com, "Auto account creation"; the steps of the hiero SDK
 *   example `transfer-using-evm-address.js`: `client.setOperator(hollowAccountId, key)`, then
 *   `new TopicCreateTransaction().freezeWith(client)`, `sign(key)`, `execute(client)`).
 *
 * Calls: `@hiero-ledger/sdk` 2.91.0 (gRPC to the testnet nodes) for transactions, the public
 * mirror node (REST, no key) for reads.
 */
import { createMirrorNodeClient, HEDERA_TESTNET, type MirrorNodeClient } from "@am/sdk";
import { AccountId, Client, Hbar, HbarUnit, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { z } from "zod";
import { dashTransactionId } from "./ids.ts";
import type { MachineKeys } from "./keys.ts";

export type FundingTransfer = {
  /** The transfer that created the account (dash form). */
  txId: string;
  /** HBAR received, tinybars. */
  tinybars: bigint;
  /** Consensus time, unix seconds. */
  at: number;
};

/** What the kit needs from Hedera for its own account and ledger. */
export interface HederaOps {
  /** The account Hedera created for this EVM address; null while the operator has not funded it. */
  findAccount(evmAddress: string): Promise<{ accountId: string; balanceTinybars: bigint } | null>;
  /** The operator's 25 HBAR: the first HBAR credit to the account of at least that amount (smaller gifts are ignored). */
  findFunding(accountId: string): Promise<FundingTransfer | null>;
  /** Creates a topic paid and signed by the machine, with its key as submit key (the first one completes the account). */
  createTopic(accountId: string, memo: string): Promise<{ topicId: string; txId: string }>;
  /** Submits one message to a topic, paid and signed by the machine. */
  submitMessage(accountId: string, topicId: string, message: Uint8Array): Promise<{ txId: string; sequenceNumber: number }>;
}

const MirrorTransactionsSchema = z.object({
  transactions: z.array(
    z.object({
      transaction_id: z.string(),
      consensus_timestamp: z.string(),
      result: z.string(),
      transfers: z.array(z.object({ account: z.string(), amount: z.union([z.number(), z.bigint()]) })).optional(),
    }),
  ),
});

/** The operator's funding at admission (spec S2 § 3): 25 HBAR. */
export const MACHINE_FUNDING_MIN_TINYBARS = 2_500_000_000n;

export type HederaOpsOptions = {
  keys: MachineKeys;
  /** The least credit taken as the operator's funding (tinybars); default 25 HBAR. */
  minFundingTinybars?: bigint;
  mirrorBaseUrl?: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Max fee per transaction, tinybars (default 2 HBAR). */
  maxTransactionFeeTinybars?: number;
};

/** The real one: the hiero SDK for transactions, the mirror node for reads. */
export function createHederaOps(options: HederaOpsOptions): HederaOps {
  const mirrorBaseUrl = (options.mirrorBaseUrl ?? HEDERA_TESTNET.mirrorNodeUrl).replace(/\/+$/, "");
  const fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
  const mirror: MirrorNodeClient = createMirrorNodeClient({ baseUrl: mirrorBaseUrl, fetch: fetchFn });
  const privateKey = PrivateKey.fromBytesECDSA(options.keys.privateKeyBytesForHederaSdk());
  let client: Client | null = null;
  let operator: string | null = null;

  function clientFor(accountId: string): Client {
    if (client && operator === accountId) return client;
    client?.close();
    client = Client.forTestnet();
    client.setOperator(AccountId.fromString(accountId), privateKey);
    client.setDefaultMaxTransactionFee(Hbar.from(options.maxTransactionFeeTinybars ?? 200_000_000, HbarUnit.Tinybar));
    operator = accountId;
    return client;
  }

  return {
    async findAccount(evmAddress) {
      const account = await mirror.getAccount(evmAddress);
      if (account === null || account.deleted) return null;
      return { accountId: account.account, balanceTinybars: account.balanceTinybars };
    },
    async findFunding(accountId) {
      // the machine's address is public: anyone may send it a few tinybars first; only a credit of
      // at least the funding amount is the operator's
      const min = options.minFundingTinybars ?? MACHINE_FUNDING_MIN_TINYBARS;
      const url = `${mirrorBaseUrl}/api/v1/transactions?account.id=${accountId}&type=credit&transactiontype=CRYPTOTRANSFER&order=asc&limit=100`;
      const response = await fetchFn(url, { headers: { accept: "application/json" } });
      if (!response.ok) return null;
      const parsed = MirrorTransactionsSchema.safeParse(await response.json());
      if (!parsed.success) return null;
      for (const tx of parsed.data.transactions) {
        if (tx.result !== "SUCCESS") continue;
        const credit = tx.transfers?.find((t) => t.account === accountId && BigInt(t.amount) >= min);
        if (!credit) continue;
        return { txId: dashTransactionId(tx.transaction_id), tinybars: BigInt(credit.amount), at: Number(tx.consensus_timestamp.split(".")[0]) };
      }
      return null;
    },
    async createTopic(accountId, memo) {
      const c = clientFor(accountId);
      const tx = new TopicCreateTransaction().setTopicMemo(memo).setSubmitKey(privateKey.publicKey).freezeWith(c);
      const signed = await tx.sign(privateKey);
      const response = await signed.execute(c);
      const receipt = await response.getReceipt(c);
      if (!receipt.topicId) throw new Error("topic creation returned no topic id");
      return { topicId: receipt.topicId.toString(), txId: dashTransactionId(response.transactionId.toString()) };
    },
    async submitMessage(accountId, topicId, message) {
      const c = clientFor(accountId);
      const response = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(message).execute(c);
      const receipt = await response.getReceipt(c);
      return { txId: dashTransactionId(response.transactionId.toString()), sequenceNumber: Number(receipt.topicSequenceNumber ?? 0) };
    },
  };
}
