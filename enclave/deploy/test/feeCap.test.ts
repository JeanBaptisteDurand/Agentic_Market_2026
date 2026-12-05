/**
 * The operator's admission transactions carry a 10 HBAR max fee (a cap): funding a machine's new EVM
 * address pays its hollow account's creation (≈ 1 HBAR on testnet on December 5, 2026), at the
 * SDK's 1 HBAR default for a transfer. Offline: the clients are only built; nothing is sent.
 */
import { Client, Hbar, PrivateKey } from "@hiero-ledger/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAdmissionWrites, OPERATOR_MAX_TRANSACTION_FEE_HBAR } from "../src/adapters.ts";

afterEach(() => vi.restoreAllMocks());

describe("the operator's fee cap", () => {
  it("caps the funding transfer and the topic messages at 10 HBAR", () => {
    const caps: string[] = [];
    vi.spyOn(Client.prototype, "setDefaultMaxTransactionFee").mockImplementation(function (this: Client, fee: Parameters<Client["setDefaultMaxTransactionFee"]>[0]) {
      caps.push(fee instanceof Hbar ? fee.toTinybars().toString() : String(fee));
      return this;
    });
    createAdmissionWrites({ rpcUrls: ["http://127.0.0.1:1"], enclaveRegistry: "0x00000000000000000000000000000000006b1a01", operatorId: "0.0.7019603", operatorKey: PrivateKey.generateECDSA().toStringRaw() });
    expect(OPERATOR_MAX_TRANSACTION_FEE_HBAR).toBe(10);
    expect(caps).toEqual(["1000000000"]);
  });
});
