import { describe, expect, it } from "vitest";
import { LEDGER_ASSETS, LEDGER_LINE_KINDS, LedgerLineSchema } from "../../src/contracts/ledgerLine.ts";

describe("ledger vocabulary", () => {
  it("has four kinds of lines and three units", () => {
    expect(LEDGER_LINE_KINDS).toEqual(["revenue", "usdc-cost", "hbar-fee", "offchain-cost"]);
    expect(LEDGER_ASSETS).toEqual(["USDC", "HBAR", "USD"]);
  });
});

describe("LedgerLineSchema coherence", () => {
  const revenue = {
    kind: "revenue",
    amount: "50000",
    asset: "USDC",
    counterparty: "0.0.7019300",
    txId: "0.0.6514537-1796900000-123456789",
    receiptHash: `0x${"cd".repeat(32)}`,
    at: 1796900000,
  };

  it("accepts a coherent revenue line", () => {
    expect(LedgerLineSchema.safeParse(revenue).success).toBe(true);
  });

  it("refuses incoherent combinations", () => {
    for (const bad of [
      { ...revenue, asset: "HBAR" },
      { ...revenue, txId: "offchain" },
      { ...revenue, counterparty: null },
      { ...revenue, kind: "offchain-cost" },
      { ...revenue, kind: "hbar-fee" },
      { ...revenue, amount: "0.05" },
      { ...revenue, extra: true },
      { ...revenue, period: { from: 2, to: 1 } },
    ]) {
      expect(LedgerLineSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
