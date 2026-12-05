/**
 * What the fleet tools sign with the owner wallet (`owner.json`, never the `init` wallet: I11),
 * behind one interface so the tools are tested without a network. The Hiero implementation uses
 * native Hedera transactions, so an ECDSA or an ED25519 owner account works:
 * - contract calls (`ContractExecuteTransaction`): the factory's `createVault`, and the vault's
 *   `associateTokens`, `pause`, `unpause`, `kill`, `registerAgent`, `setGuardian`, `approve`;
 * - HIP-336 allowances (`AccountAllowanceApproveTransaction`), one transaction for both tokens;
 * - `orders-<agent>` (`TopicCreateTransaction` with the owner's key as submit key) and its messages;
 * - the agent's HBAR (`TransferTransaction` to its EVM address: a hollow account).
 *
 * Every transaction is capped at `OWNER_MAX_TRANSACTION_FEE_HBAR` (the client's default max fee).
 * The SDK's own per-transaction defaults (1 HBAR for a transfer, 2 for an allowance or a contract
 * call) are below what testnet charged on December 5, 2026: an allowance or an association cost
 * about 1 to 2 HBAR at testnet's exchange rate, and `fleet_launch` stopped at its allowance step with
 * `INSUFFICIENT_TX_FEE`. It is a cap: Hedera charges the real fee, never the cap.
 */
import {
  AccountAllowanceApproveTransaction,
  AccountId,
  Client,
  ContractExecuteTransaction,
  Hbar,
  PrivateKey,
  Status,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
  TransactionReceiptQuery,
  TransactionRecordQuery,
  TransferTransaction,
  type TransactionId,
} from "@hiero-ledger/sdk";
import { decodeAbiParameters, hexToBytes, type Hex } from "viem";
import type { OwnerWalletFile } from "./files.ts";

export type Address = `0x${string}`;

export type ChainTx = { txId: string };
export type ContractCallResult = ChainTx & { status: "success" | "reverted"; revertReason: string | null };

export type OwnerChain = {
  accountId: string;
  /** Calls `createVault` on the factory; the new vault's address and `0.0.x` id on success. */
  createVault(factoryId: string, data: Hex): Promise<ContractCallResult & { vaultAddress: Address | null; vaultId: string | null }>;
  callContract(contractId: string, data: Hex, gas: bigint): Promise<ContractCallResult>;
  /** Sets HIP-336 token allowances from the owner to `spenderId` (absolute amounts; 0 removes). */
  approveAllowances(spenderId: string, allowances: ReadonlyArray<{ tokenId: string; amount: bigint }>): Promise<ChainTx>;
  /** A topic whose only submit key is the owner's key. */
  createTopic(memo: string): Promise<ChainTx & { topicId: string }>;
  submitMessage(topicId: string, message: Uint8Array): Promise<ChainTx>;
  /** HBAR to an EVM address (creates a hollow account) or to a `0.0.x` account. */
  sendHbar(to: string, tinybars: bigint): Promise<ChainTx>;
  close(): void;
};

export class ChainCallError extends Error {
  override name = "ChainCallError";
  readonly txId: string | null;
  constructor(message: string, txId: string | null = null) {
    super(message);
    this.txId = txId;
  }
}

export function dashTxId(id: TransactionId): string {
  if (id.accountId === null || id.validStart === null) throw new ChainCallError("incomplete transaction id");
  return `${id.accountId.toString()}-${id.validStart.seconds.toString()}-${id.validStart.nanos.toString().padStart(9, "0")}`;
}

/** `Error(string)` revert data → its text; anything else as it is (200 characters). */
export function revertText(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const hex = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (/^0x08c379a0[0-9a-fA-F]+$/.test(hex)) {
    try {
      return decodeAbiParameters([{ type: "string" }], `0x${hex.slice(10)}` as Hex)[0];
    } catch {
      // fall through
    }
  }
  return raw.slice(0, 200);
}

function ownerKey(wallet: OwnerWalletFile): PrivateKey {
  const text = wallet.privateKey.replace(/^0x/, "");
  // A DER-encoded key starts with an ASN.1 sequence (30…); a raw key is 32 bytes of hex.
  if (/^30[0-9a-fA-F]{60,}$/.test(text) && text.length > 64) return PrivateKey.fromStringDer(text);
  return wallet.keyType === "ecdsa" ? PrivateKey.fromStringECDSA(text) : PrivateKey.fromStringED25519(text);
}

/**
 * The owner key as a signer of launches (`launchAuth.ts`): its type and raw public key (as the
 * mirror node shows them: compressed secp256k1, or ED25519), and a signature of bytes (ECDSA over
 * keccak256 of them, as Hiero signs; or ED25519). The private key stays in this object.
 */
export type OwnerSigner = { keyType: "ecdsa" | "ed25519"; publicKey: string; sign(message: Uint8Array): Uint8Array };

export function ownerSigner(wallet: OwnerWalletFile): OwnerSigner {
  const key = ownerKey(wallet);
  return {
    keyType: key.type === "secp256k1" ? "ecdsa" : "ed25519",
    publicKey: key.publicKey.toStringRaw().toLowerCase(),
    sign: (message) => key.sign(message),
  };
}

/** The most one owner transaction may cost, HBAR (a cap; measured fees: an allowance or an association ≈ 1 to 2 HBAR). */
export const OWNER_MAX_TRANSACTION_FEE_HBAR = 10;

/** The owner's testnet client: paid by the owner account, every transaction capped at `OWNER_MAX_TRANSACTION_FEE_HBAR`. */
export function ownerTestnetClient(accountId: string, key: PrivateKey): Client {
  const client = Client.forTestnet().setOperator(AccountId.fromString(accountId), key);
  client.setDefaultMaxTransactionFee(new Hbar(OWNER_MAX_TRANSACTION_FEE_HBAR));
  return client;
}

export function createHieroOwnerChain(wallet: OwnerWalletFile): OwnerChain {
  const key = ownerKey(wallet);
  const client = ownerTestnetClient(wallet.accountId, key);

  async function contract(contractId: string, data: Hex, gas: bigint) {
    const response = await new ContractExecuteTransaction()
      .setContractId(contractId)
      .setGas(Number(gas))
      .setFunctionParameters(hexToBytes(data))
      .execute(client);
    const txId = dashTxId(response.transactionId);
    const receipt = await new TransactionReceiptQuery().setTransactionId(response.transactionId).setValidateStatus(false).execute(client);
    const record = await new TransactionRecordQuery()
      .setTransactionId(response.transactionId)
      .setValidateReceiptStatus(false)
      .execute(client)
      .catch(() => null);
    if (receipt.status === Status.Success) return { txId, status: "success" as const, revertReason: null, record };
    return { txId, status: "reverted" as const, revertReason: revertText(record?.contractFunctionResult?.errorMessage ?? receipt.status.toString()), record };
  }

  return {
    accountId: wallet.accountId,
    async createVault(factoryId, data) {
      const result = await contract(factoryId, data, 6_000_000n);
      if (result.status !== "success") return { txId: result.txId, status: result.status, revertReason: result.revertReason, vaultAddress: null, vaultId: null };
      const fn = result.record?.contractFunctionResult ?? null;
      const created = fn?.createdContractIds?.[0] ?? null;
      const address = fn ? (`0x${fn.getAddress(0).replace(/^0x/, "").toLowerCase()}` as Address) : null;
      return { txId: result.txId, status: "success", revertReason: null, vaultAddress: address, vaultId: created ? created.toString() : null };
    },
    async callContract(contractId, data, gas) {
      const { txId, status, revertReason } = await contract(contractId, data, gas);
      return { txId, status, revertReason };
    },
    async approveAllowances(spenderId, allowances) {
      const tx = new AccountAllowanceApproveTransaction();
      for (const a of allowances) tx.approveTokenAllowance(a.tokenId, wallet.accountId, spenderId, a.amount);
      const response = await tx.execute(client);
      await response.getReceipt(client);
      return { txId: dashTxId(response.transactionId) };
    },
    async createTopic(memo) {
      const response = await new TopicCreateTransaction().setTopicMemo(memo.slice(0, 100)).setSubmitKey(key.publicKey).execute(client);
      const receipt = await response.getReceipt(client);
      if (receipt.topicId === null) throw new ChainCallError("the topic was not created", dashTxId(response.transactionId));
      return { txId: dashTxId(response.transactionId), topicId: receipt.topicId.toString() };
    },
    async submitMessage(topicId, message) {
      const responses = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(message).setMaxChunks(20).executeAll(client);
      const first = responses[0];
      if (!first) throw new ChainCallError("no message was sent");
      for (const r of responses) await r.getReceipt(client);
      return { txId: dashTxId(first.transactionId) };
    },
    async sendHbar(to, tinybars) {
      const recipient = /^0x[0-9a-fA-F]{40}$/.test(to) ? AccountId.fromEvmAddress(0, 0, to) : AccountId.fromString(to);
      const response = await new TransferTransaction()
        .addHbarTransfer(AccountId.fromString(wallet.accountId), Hbar.fromTinybars((-tinybars).toString()))
        .addHbarTransfer(recipient, Hbar.fromTinybars(tinybars.toString()))
        .execute(client);
      await response.getReceipt(client);
      return { txId: dashTxId(response.transactionId) };
    },
    close() {
      client.close();
    },
  };
}
