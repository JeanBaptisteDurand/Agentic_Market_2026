/**
 * The grant itself: one Hedera transfer from the faucet's own account to the person's EVM address,
 * with the HBAR (fees; the first transfer creates the hollow account) and the Circle test USDC.
 * Behind an interface: tests use a fake; the real one uses `@hiero-ledger/sdk` and the faucet's
 * key from the environment, which never leaves this module (never in a response, a log or an error).
 *
 * The grant is a public USDC transfer from the faucet's account: anyone can redo the I12
 * classification from the mirror node (spec S4 § 2).
 */
import { toDashTransactionId } from "@am/sdk";

export type Grant = {
  /** Lowercase EVM address of the person's wallet. */
  to: `0x${string}`;
  tinybars: bigint;
  /** Circle USDC base units. */
  usdc: bigint;
};

export type GrantResult = {
  /** The Hedera transaction id, dash form. */
  txId: string;
  /** The person's `0.0.x` when known right away (it may only appear on the mirror node later). */
  account: string | null;
};

/**
 * `sent: "no"` means nothing left the faucet (the limits are given back); `"failed"` means the
 * transaction reached consensus and failed for the recipient's reason (its account refuses the
 * token, or needs its own signature): nothing was given, but the faucet paid the fee, so the day's
 * count comes back and the asker's place in the window is kept (red team 2, goal 6, G2);
 * `"unknown"` keeps them, and the grant is written to the served list as `pending` under `txId`
 * (known before sending).
 */
export class TransferError extends Error {
  override name = "TransferError";
  readonly sent: "no" | "failed" | "unknown";
  /** The transaction id (dash form) when one was chosen before sending, else null. */
  readonly txId: string | null;
  constructor(message: string, sent: "no" | "failed" | "unknown", txId: string | null = null) {
    super(message);
    this.sent = sent;
    this.txId = txId;
  }
}

/**
 * What a failed `execute()` means. Only a precheck refusal says that nothing was sent, and not
 * `DUPLICATE_TRANSACTION` (an earlier attempt of the same transaction reached the network). Any
 * other failure (a timeout, a lost connection after the node took it) is unknown.
 */
export function sentOfExecuteError(error: unknown, isPrecheck: (e: unknown) => boolean, isDuplicate: (e: unknown) => boolean): "no" | "unknown" {
  return isPrecheck(error) && !isDuplicate(error) ? "no" : "unknown";
}

/** Receipt statuses that come from the faucet's own account (its balances): no fault of the asker's. */
const FAUCET_SIDE_STATUSES: ReadonlySet<string> = new Set(["INSUFFICIENT_PAYER_BALANCE", "INSUFFICIENT_ACCOUNT_BALANCE", "INSUFFICIENT_TOKEN_BALANCE"]);

/**
 * The error for a transfer whose receipt names `status` (it reached consensus and failed: its fee
 * was paid). The faucet's own lack of funds is "no" (everything given back, as for a precheck
 * refusal); any other status, the recipient's account refusing the grant, is "failed".
 */
export function transferErrorOfReceipt(status: string, txId: string): TransferError {
  return FAUCET_SIDE_STATUSES.has(status) ? new TransferError("the transfer failed", "no", txId) : new TransferError("the transfer failed on Hedera for the receiving account", "failed", txId);
}

export interface FaucetTransfer {
  /** The faucet's own account (`0.0.x`), public. */
  readonly funder: string;
  send(grant: Grant): Promise<GrantResult>;
}

/**
 * The most one grant may cost the faucet, HBAR: the client's default max fee (a cap; Hedera charges
 * the real fee). A grant to a new EVM address pays the hollow account's creation and the USDC's
 * automatic association, each ≈ 1 HBAR at testnet's exchange rate (December 5, 2026), above the
 * SDK's 1 HBAR default for a transfer.
 */
export const FAUCET_MAX_TRANSACTION_FEE_HBAR = 10;

/** The real transfer. The key is read once here and kept in this closure only. */
export async function hederaTransfer(options: { accountId: string; privateKeyHex: string; usdcTokenId: string; accountOf?: (evmAddress: string) => Promise<string | null> }): Promise<FaucetTransfer & { close(): void }> {
  const sdk = await import("@hiero-ledger/sdk");
  const { AccountId, Client, Hbar, PrecheckStatusError, PrivateKey, Status, TokenId, TransactionId, TransferTransaction } = sdk;
  const isPrecheck = (e: unknown) => e instanceof PrecheckStatusError;
  const isDuplicate = (e: unknown) => String((e as { status?: unknown } | null)?.status) === String(Status.DuplicateTransaction);
  const funder = AccountId.fromString(options.accountId);
  const client = Client.forTestnet();
  let key: InstanceType<typeof PrivateKey>;
  try {
    key = PrivateKey.fromStringECDSA(options.privateKeyHex.replace(/^0x/, ""));
  } catch {
    throw new Error("FAUCET_PRIVATE_KEY is not an ECDSA private key in hex");
  }
  client.setOperator(funder, key);
  client.setDefaultMaxTransactionFee(new Hbar(FAUCET_MAX_TRANSACTION_FEE_HBAR));
  const token = TokenId.fromString(options.usdcTokenId);
  return {
    funder: options.accountId,
    async send(grant) {
      const to = AccountId.fromEvmAddress(0, 0, grant.to);
      // Chosen before sending, so that an unknown outcome can still be written down and checked.
      const transactionId = TransactionId.generate(funder);
      const txId = toDashTransactionId(transactionId.toString());
      let response;
      try {
        response = await new TransferTransaction()
          .setTransactionId(transactionId)
          .addHbarTransfer(funder, Hbar.fromTinybars((-grant.tinybars).toString()))
          .addHbarTransfer(to, Hbar.fromTinybars(grant.tinybars.toString()))
          .addTokenTransfer(token, funder, -Number(grant.usdc))
          .addTokenTransfer(token, to, Number(grant.usdc))
          .setTransactionMemo("demo credit (funded by us)")
          .execute(client);
      } catch (error) {
        const sent = sentOfExecuteError(error, isPrecheck, isDuplicate);
        throw new TransferError(sent === "no" ? "the transfer was refused by the network" : "the transfer's outcome is unknown", sent, txId);
      }
      let status;
      try {
        status = (await response.getReceipt(client)).status;
      } catch (error) {
        const failed = (error as { status?: unknown } | null)?.status;
        if (failed !== undefined) throw transferErrorOfReceipt(String(failed), txId);
        throw new TransferError("the transfer's outcome is unknown", "unknown", txId);
      }
      if (status !== Status.Success) throw transferErrorOfReceipt(String(status), txId);
      const account = options.accountOf ? await options.accountOf(grant.to).catch(() => null) : null;
      return { txId, account };
    },
    close: () => client.close(),
  };
}
