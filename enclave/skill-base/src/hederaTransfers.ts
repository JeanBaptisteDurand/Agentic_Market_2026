/**
 * The split's transfer on Hedera, signed and paid by the machine's own key (born in the enclave):
 * one `TransferTransaction` of Circle USDC (`0.0.429274`) from the machine's account to several
 * accounts, atomic (Hedera takes up to 10 token movements in one transfer).
 *
 * `@hiero-ledger/sdk` 2.91.0 (gRPC to the testnet nodes) to send; the public mirror node to look
 * up a transaction whose outcome was not seen. The key's bytes are read once, from the kit's
 * `privateKeyBytesForHederaSdk()`, and stay in this closure.
 */
import { dashTransactionId, type MachineKeys } from "@am/enclave-kit";
import { HEDERA_TESTNET } from "@am/sdk";
import { AccountId, Client, Hbar, HbarUnit, PrivateKey, Status, TokenId, TransferTransaction } from "@hiero-ledger/sdk";
import { SPLIT_TOKEN_ID, type PreparedTransfer, type SplitLeg, type UsdcTransfers } from "./split.ts";

export function createHederaUsdcTransfers(options: {
  keys: MachineKeys;
  mirrorBaseUrl?: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Max fee per transfer, tinybars (default 1 HBAR). */
  maxFeeTinybars?: number;
}): UsdcTransfers {
  const privateKey = PrivateKey.fromBytesECDSA(options.keys.privateKeyBytesForHederaSdk());
  const mirror = (options.mirrorBaseUrl ?? HEDERA_TESTNET.mirrorNodeUrl).replace(/\/+$/, "");
  const fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
  let client: Client | null = null;
  let operator: string | null = null;
  const clientFor = (accountId: string): Client => {
    if (client && operator === accountId) return client;
    client?.close();
    client = Client.forTestnet();
    client.setOperator(AccountId.fromString(accountId), privateKey);
    client.setDefaultMaxTransactionFee(Hbar.from(options.maxFeeTinybars ?? 100_000_000, HbarUnit.Tinybar));
    operator = accountId;
    return client;
  };
  const token = TokenId.fromString(SPLIT_TOKEN_ID);

  return {
    async prepare(from: string, legs: readonly SplitLeg[]): Promise<PreparedTransfer> {
      if (legs.length === 0 || legs.length > 9) throw new Error("a split has 1 to 9 recipients");
      const total = legs.reduce((sum, leg) => sum + leg.amount, 0n);
      const c = clientFor(from);
      const tx = new TransferTransaction().addTokenTransfer(token, AccountId.fromString(from), -Number(total));
      for (const leg of legs) tx.addTokenTransfer(token, AccountId.fromString(leg.account), Number(leg.amount));
      tx.setTransactionMemo("split");
      // frozen and signed once: sending the same bytes again is refused by Hedera as a duplicate
      const signed = await tx.freezeWith(c).sign(privateKey);
      const txId = dashTransactionId(signed.transactionId!.toString());
      return {
        txId,
        async submit() {
          const response = await signed.execute(c);
          try {
            await response.getReceipt(c);
            return true;
          } catch (error) {
            if (error && typeof error === "object" && "status" in error && (error as { status: unknown }).status instanceof Status) return false;
            throw error;
          }
        },
      };
    },
    async status(txId) {
      const response = await fetchFn(`${mirror}/api/v1/transactions/${txId}`, { headers: { accept: "application/json" } });
      if (response.status === 404) {
        // not on the mirror node: it never ran if its valid window (180 s) is long over
        const validStart = Number(txId.split("-")[1] ?? "0");
        return Date.now() / 1000 > validStart + 180 + 120 ? "failed" : "unknown";
      }
      if (!response.ok) throw new Error(`mirror node answered HTTP ${response.status}`);
      const json = (await response.json()) as { transactions?: Array<{ result?: string }> };
      const result = json.transactions?.[0]?.result;
      if (result === undefined) return "unknown";
      // DUPLICATE_TRANSACTION is a copy of one that ran: look at the first one only (the list is the same id)
      return result === "SUCCESS" ? "success" : "failed";
    },
  };
}
