/**
 * The Hedera side of a HOL listing, with our own client (`Client.forTestnet()`, as every ops
 * script): the HOL account pays and signs with its own key, which is also the key of every listing
 * account (HCS-15 petals). No other key is ever loaded here: not the platform's, and never a
 * machine's (a machine key never leaves its enclave).
 */
import { AccountCreateTransaction, AccountId, AccountUpdateTransaction, Client, Hbar, PublicKey, Status, TopicCreateTransaction, TopicId, TopicMessageSubmitTransaction, Transaction, type TransactionReceipt, type TransactionResponse } from "@hiero-ledger/sdk";
import { toDashTransactionId } from "@am/sdk";
import { HederaStepError, safeReason, testnetClient } from "../hiero.ts";
import type { LoadedKey } from "../keys.ts";

export type HolChain = {
  /** A new account with the HOL public key (no EVM alias: a petal, HCS-15). */
  createAccount(input: { publicKey: string; initialHbar: number }): Promise<{ accountId: string; txId: string }>;
  /** A topic; `adminKey: null` for an HCS-1 file topic (the standard refuses an admin key there). */
  createTopic(input: { memo: string; adminKey: string | null; submitKey: string }): Promise<{ topicId: string; txId: string }>;
  submitMessages(topicId: string, messages: readonly string[]): Promise<string[]>;
  setAccountMemo(accountId: string, memo: string): Promise<{ txId: string }>;
  /** Signs (with the HOL key) and executes a transaction already checked by `inspectRegistryTransaction`. */
  executeInspected(bytes: Uint8Array): Promise<{ txId: string }>;
  close(): void;
};

async function run(what: string, client: Client, go: () => Promise<TransactionResponse>): Promise<{ receipt: TransactionReceipt; txId: string }> {
  try {
    const response = await go();
    const receipt = await response.getReceipt(client);
    if (receipt.status !== Status.Success) throw new HederaStepError(`${what}: ${receipt.status.toString()}`);
    return { receipt, txId: toDashTransactionId(response.transactionId.toString()) };
  } catch (error) {
    if (error instanceof HederaStepError) throw error;
    throw new HederaStepError(`${what} failed: ${safeReason(error)}`);
  }
}

export function hieroHolChain(holAccountId: string, key: LoadedKey): HolChain {
  const client = testnetClient(holAccountId, key);
  return {
    async createAccount({ publicKey, initialHbar }) {
      const { receipt, txId } = await run("listing account creation", client, () =>
        new AccountCreateTransaction().setKeyWithoutAlias(PublicKey.fromStringECDSA(publicKey)).setInitialBalance(new Hbar(initialHbar)).setMaxAutomaticTokenAssociations(0).execute(client),
      );
      if (!receipt.accountId) throw new HederaStepError("listing account creation: no account id");
      return { accountId: receipt.accountId.toString(), txId };
    },
    async createTopic({ memo, adminKey, submitKey }) {
      const { receipt, txId } = await run("topic creation", client, () => {
        const tx = new TopicCreateTransaction().setTopicMemo(memo).setSubmitKey(PublicKey.fromStringECDSA(submitKey));
        if (adminKey !== null) tx.setAdminKey(PublicKey.fromStringECDSA(adminKey));
        return tx.execute(client);
      });
      if (!receipt.topicId) throw new HederaStepError("topic creation: no topic id");
      return { topicId: receipt.topicId.toString(), txId };
    },
    async submitMessages(topicId, messages) {
      const ids: string[] = [];
      for (const message of messages) {
        const { txId } = await run("message", client, () => new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(topicId)).setMessage(message).execute(client));
        ids.push(txId);
      }
      return ids;
    },
    async setAccountMemo(accountId, memo) {
      // the listing account's key is the HOL key: the operator's signature is the account's
      const { txId } = await run("account memo", client, () => new AccountUpdateTransaction().setAccountId(AccountId.fromString(accountId)).setAccountMemo(memo).execute(client));
      return { txId };
    },
    async executeInspected(bytes) {
      const { txId } = await run("registry transaction", client, async () => {
        const tx = Transaction.fromBytes(bytes);
        await tx.sign(key.privateKey);
        return tx.execute(client);
      });
      return { txId };
    },
    close: () => client.close(),
  };
}
