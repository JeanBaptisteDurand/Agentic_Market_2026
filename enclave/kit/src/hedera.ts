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
 * - then (B14) it associates Circle USDC with its own account, paid and signed by itself, once:
 *   otherwise the first x402 payment to it makes the facilitator (the fee payer) pay the automatic
 *   association (measured in the rehearsal: 0.4256 HBAR instead of 0.0089 for later payments).
 *
 * Calls: `@hiero-ledger/sdk` 2.91.0 (gRPC to the testnet nodes) for transactions, the public
 * mirror node (REST, no key) for reads.
 */
import { createMirrorNodeClient, HEDERA_TESTNET, type MirrorNodeClient } from "@am/sdk";
import { AccountId, Client, Hbar, HbarUnit, PrivateKey, ReceiptStatusError, Status, TokenAssociateTransaction, TokenId, TopicCreateTransaction, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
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
  /**
   * True when the account is associated with the token (mirror node). Optional: without it and
   * `associateToken`, the machine never associates anything at boot.
   */
  isAssociated?(accountId: string, tokenId: string): Promise<boolean>;
  /**
   * Associates the token with the machine's own account (`TokenAssociateTransaction`), paid and
   * signed by the machine. `already`: Hedera answered `TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT`
   * (nothing changed; the fee of that answer was still paid).
   */
  associateToken?(accountId: string, tokenId: string): Promise<{ txId: string; already: boolean }>;
}

/** The account's creation time on the mirror node (`GET /api/v1/accounts/<id>`), a consensus timestamp. */
const MirrorAccountCreatedSchema = z.object({ created_timestamp: z.string().regex(/^\d{1,12}\.\d{9}$/) });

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
  /** Max fee per transaction, tinybars (default `MACHINE_MAX_TRANSACTION_FEE_TINYBARS`). */
  maxTransactionFeeTinybars?: number;
};

/**
 * The most one machine transaction may cost (a cap, never the fee paid): 5 HBAR. Its dearest
 * transaction is its Circle USDC association, measured on testnet on December 5, 2026 at ≈ 1.06 HBAR;
 * the earlier 2 HBAR left less than a 2x margin over a fee that moves with testnet's exchange rate
 * (the local rehearsal's rate gave 0.4256 HBAR for the same association). 5 HBAR is the SDK's own
 * default for an association, and a fifth of the operator's 25 HBAR funding.
 */
export const MACHINE_MAX_TRANSACTION_FEE_TINYBARS = 500_000_000;

/** The machine's testnet client: paid and signed by its own account, each transaction capped at `maxFeeTinybars`. */
export function machineTestnetClient(accountId: string, privateKey: PrivateKey, maxFeeTinybars: number = MACHINE_MAX_TRANSACTION_FEE_TINYBARS): Client {
  const client = Client.forTestnet();
  client.setOperator(AccountId.fromString(accountId), privateKey);
  client.setDefaultMaxTransactionFee(Hbar.from(maxFeeTinybars, HbarUnit.Tinybar));
  return client;
}

/** The real one: the hiero SDK for transactions, the mirror node for reads. */
export function createHederaOps(options: HederaOpsOptions): HederaOps {
  const mirrorBaseUrl = (options.mirrorBaseUrl ?? HEDERA_TESTNET.mirrorNodeUrl).replace(/\/+$/, "");
  const fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
  const mirror: MirrorNodeClient = createMirrorNodeClient({ baseUrl: mirrorBaseUrl, fetch: fetchFn });
  const privateKey = PrivateKey.fromBytesECDSA(options.keys.privateKeyBytesForHederaSdk());
  let client: Client | null = null;
  let operator: string | null = null;

  /** The account's creation time, or null when the mirror node does not give it (the look-up then starts at the beginning). */
  async function accountCreatedAt(accountId: string): Promise<string | null> {
    const response = await fetchFn(`${mirrorBaseUrl}/api/v1/accounts/${accountId}?transactions=false`, { headers: { accept: "application/json" } }).catch(() => null);
    if (!response?.ok) return null;
    const parsed = MirrorAccountCreatedSchema.safeParse(await response.json().catch(() => null));
    return parsed.success ? parsed.data.created_timestamp : null;
  }

  function clientFor(accountId: string): Client {
    if (client && operator === accountId) return client;
    client?.close();
    client = machineTestnetClient(accountId, privateKey, options.maxTransactionFeeTinybars);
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
      // start at the account's creation, which the operator's funding made: testnet's mirror node
      // answers an unbounded `order=asc` query with an empty page and a link to the next one
      // (measured December 5, 2026), so without a start no machine found its funding there
      const createdAt = await accountCreatedAt(accountId);
      const url = `${mirrorBaseUrl}/api/v1/transactions?account.id=${accountId}&type=credit&transactiontype=CRYPTOTRANSFER&order=asc&limit=100${createdAt ? `&timestamp=gte:${createdAt}` : ""}`;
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
    async isAssociated(accountId, tokenId) {
      return (await mirror.getTokenBalance(accountId, tokenId)) !== null;
    },
    async associateToken(accountId, tokenId) {
      const c = clientFor(accountId);
      const tx = new TokenAssociateTransaction().setAccountId(AccountId.fromString(accountId)).setTokenIds([TokenId.fromString(tokenId)]).freezeWith(c);
      const signed = await tx.sign(privateKey);
      const response = await signed.execute(c);
      const txId = dashTransactionId(response.transactionId.toString());
      return associationOutcome(txId, () => response.getReceipt(c));
    },
  };
}

/**
 * The outcome of a `TokenAssociateTransaction` from its receipt: done, or already associated
 * (Hedera's `TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT`, a `ReceiptStatusError`: nothing changed, the fee
 * was paid); any other error is thrown (the boot tries again a few times).
 */
export async function associationOutcome(txId: string, receipt: () => Promise<unknown>): Promise<{ txId: string; already: boolean }> {
  try {
    await receipt();
    return { txId, already: false };
  } catch (error) {
    if (error instanceof ReceiptStatusError && error.status.toString() === Status.TokenAlreadyAssociatedToAccount.toString()) return { txId, already: true };
    throw error;
  }
}
