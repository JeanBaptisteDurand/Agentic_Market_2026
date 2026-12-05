/**
 * The faucet's grant carries a max fee a new address's grant fits under (its hollow account's
 * creation and the USDC's automatic association, ≈ 1 HBAR each on testnet on December 5, 2026).
 * Offline: the client is only built; nothing is sent.
 */
import { Client, Hbar, PrivateKey } from "@hiero-ledger/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAUCET_MAX_TRANSACTION_FEE_HBAR, hederaTransfer } from "../src/transfer.ts";

afterEach(() => vi.restoreAllMocks());

describe("the faucet's fee cap", () => {
  it("caps every grant at 10 HBAR (the SDK's transfer default is 1 HBAR)", async () => {
    const caps: string[] = [];
    vi.spyOn(Client.prototype, "setDefaultMaxTransactionFee").mockImplementation(function (this: Client, fee: Parameters<Client["setDefaultMaxTransactionFee"]>[0]) {
      caps.push(fee instanceof Hbar ? fee.toTinybars().toString() : String(fee));
      return this;
    });
    const transfer = await hederaTransfer({ accountId: "0.0.7019600", privateKeyHex: PrivateKey.generateECDSA().toStringRaw(), usdcTokenId: "0.0.429274" });
    transfer.close();
    expect(FAUCET_MAX_TRANSACTION_FEE_HBAR).toBe(10);
    expect(caps).toEqual(["1000000000"]);
  });
});
