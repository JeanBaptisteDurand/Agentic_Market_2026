import { keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { LedgerError, hbarFeeLine, ledgerLineFromReceipt, offchainCostLine } from "../src/ledger.ts";
import { buildReceipt, hashBody, receiptHash, signReceipt } from "../src/receipts.ts";

const gateway = privateKeyToAccount(keccak256(toBytes("sdk test: gateway key")));

async function signedReceipt(paymentRef: string) {
  return signReceipt(
    buildReceipt({
      role: "inference",
      serviceVersion: "deepseek/deepseek-v4.1-flash-1017",
      payer: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
      amount: 15_000n,
      paymentRef,
      requestHash: hashBody("q"),
      responseHash: hashBody("a"),
      timestamp: 1796900000,
      nonce: `0x${"01".repeat(32)}`,
    }),
    gateway,
  );
}

describe("ledger line from a receipt (I9)", () => {
  it("keeps the receipt's hash, amount and time, never the receipt itself", async () => {
    const signed = await signedReceipt("0.0.6514537-1796900000-123456789");
    const line = ledgerLineFromReceipt(signed, { kind: "revenue", counterparty: "0.0.7019300" });
    expect(line).toEqual({
      kind: "revenue",
      amount: "15000",
      asset: "USDC",
      counterparty: "0.0.7019300",
      txId: "0.0.6514537-1796900000-123456789",
      receiptHash: receiptHash(signed.receipt),
      at: 1796900000,
    });
  });

  it("needs the pack purchase transaction for a credit-pack receipt", async () => {
    const signed = await signedReceipt("credit:7f3a9c21d4");
    expect(() => ledgerLineFromReceipt(signed, { kind: "revenue", counterparty: "0.0.7019300" })).toThrow(LedgerError);
    const line = ledgerLineFromReceipt(signed, {
      kind: "revenue",
      counterparty: "0.0.7019300",
      txId: "0.0.6514537-1796899000-000000001",
    });
    expect(line.txId).toBe("0.0.6514537-1796899000-000000001");
  });

  it("refuses a txId that contradicts the receipt", async () => {
    const signed = await signedReceipt("0.0.6514537-1796900000-123456789");
    expect(() =>
      ledgerLineFromReceipt(signed, { kind: "usdc-cost", counterparty: "0.0.1", txId: "0.0.6514537-1796900000-000000000" }),
    ).toThrow(LedgerError);
  });
});

describe("other ledger lines", () => {
  it("declares an off-chain cost, marked as such", () => {
    const line = offchainCostLine({
      amountMicroUsd: 1_460_000n,
      vendor: "phala",
      at: 1796947199,
      period: { from: 1796860800, to: 1796947199 },
    });
    expect(line).toMatchObject({ kind: "offchain-cost", asset: "USD", txId: "offchain", counterparty: null, vendor: "phala" });
  });

  it("writes HBAR fees for one transaction or an aggregate over a period", () => {
    expect(hbarFeeLine({ tinybars: 1_550_000n, at: 1796900000, txId: "0.0.7019400-1796900000-000000007" }).txId).toBe(
      "0.0.7019400-1796900000-000000007",
    );
    expect(hbarFeeLine({ tinybars: 37_200_000n, at: 1796947199, period: { from: 1796860800, to: 1796947199 } }).txId).toBeNull();
    expect(() => hbarFeeLine({ tinybars: 1n, at: 1796900000 })).toThrow(/period/);
  });
});
