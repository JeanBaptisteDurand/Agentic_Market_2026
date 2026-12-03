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

/** `sent: "no"` means nothing left the faucet (the limits are given back); `"unknown"` keeps them. */
export class TransferError extends Error {
  override name = "TransferError";
  readonly sent: "no" | "unknown";
  constructor(message: string, sent: "no" | "unknown") {
    super(message);
    this.sent = sent;
  }
}

export interface FaucetTransfer {
  /** The faucet's own account (`0.0.x`), public. */
  readonly funder: string;
  send(grant: Grant): Promise<GrantResult>;
}

/** The real transfer. The key is read once here and kept in this closure only. */
export async function hederaTransfer(options: { accountId: string; privateKeyHex: string; usdcTokenId: string; accountOf?: (evmAddress: string) => Promise<string | null> }): Promise<FaucetTransfer & { close(): void }> {
  const sdk = await import("@hiero-ledger/sdk");
  const { AccountId, Client, Hbar, PrivateKey, Status, TokenId, TransferTransaction } = sdk;
  const funder = AccountId.fromString(options.accountId);
  const client = Client.forTestnet();
  let key: InstanceType<typeof PrivateKey>;
  try {
    key = PrivateKey.fromStringECDSA(options.privateKeyHex.replace(/^0x/, ""));
  } catch {
    throw new Error("FAUCET_PRIVATE_KEY is not an ECDSA private key in hex");
  }
  client.setOperator(funder, key);
  const token = TokenId.fromString(options.usdcTokenId);
  return {
    funder: options.accountId,
    async send(grant) {
      const to = AccountId.fromEvmAddress(0, 0, grant.to);
      let response;
      try {
        response = await new TransferTransaction()
          .addHbarTransfer(funder, Hbar.fromTinybars((-grant.tinybars).toString()))
          .addHbarTransfer(to, Hbar.fromTinybars(grant.tinybars.toString()))
          .addTokenTransfer(token, funder, -Number(grant.usdc))
          .addTokenTransfer(token, to, Number(grant.usdc))
          .setTransactionMemo("demo credit (funded by us)")
          .execute(client);
      } catch {
        // Refused before consensus (precheck): nothing was sent.
        throw new TransferError("the transfer was refused by the network", "no");
      }
      let status;
      try {
        status = (await response.getReceipt(client)).status;
      } catch (error) {
        const failed = (error as { status?: unknown } | null)?.status;
        if (failed !== undefined) throw new TransferError("the transfer failed", "no");
        throw new TransferError("the transfer's outcome is unknown", "unknown");
      }
      if (status !== Status.Success) throw new TransferError("the transfer failed", "no");
      const txId = toDashTransactionId(response.transactionId.toString());
      const account = options.accountOf ? await options.accountOf(grant.to).catch(() => null) : null;
      return { txId, account };
    },
    close: () => client.close(),
  };
}
