/** The verifier's contract call and report carry a 10 HBAR max fee (a cap). Offline: nothing is sent. */
import { Client, Hbar, PrivateKey } from "@hiero-ledger/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hederaChainWriter, VERIFIER_MAX_TRANSACTION_FEE_HBAR } from "../src/onchain.ts";

afterEach(() => vi.restoreAllMocks());

describe("the verifier's fee cap", () => {
  it("caps its transactions at 10 HBAR (the SDK's contract-call default is 2 HBAR)", async () => {
    const caps: string[] = [];
    vi.spyOn(Client.prototype, "setDefaultMaxTransactionFee").mockImplementation(function (this: Client, fee: Parameters<Client["setDefaultMaxTransactionFee"]>[0]) {
      caps.push(fee instanceof Hbar ? fee.toTinybars().toString() : String(fee));
      return this;
    });
    const writer = await hederaChainWriter({ accountId: "0.0.7019601", privateKeyHex: PrivateKey.generateECDSA().toStringRaw(), skillRegistryContractId: "0.0.7019602" });
    writer.close();
    expect(VERIFIER_MAX_TRANSACTION_FEE_HBAR).toBe(10);
    expect(caps).toEqual(["1000000000"]);
  });
});
