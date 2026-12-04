import { describe, expect, it } from "vitest";
import { LEDGER_ASSETS, LEDGER_LINE_KINDS, LEDGER_MONEY_KINDS, LedgerLineSchema, SERVICE_CHANGE_EVENTS, USDC_COST_REASONS } from "../../src/contracts/ledgerLine.ts";
import { LedgerLineMessageSchema } from "../../src/contracts/hcsMessages.ts";
import { encodeHcsMessage } from "../../src/hcs.ts";
import { serviceChangeLine } from "../../src/ledger.ts";

describe("ledger vocabulary", () => {
  it("has four kinds of money lines, the service-change kind, and three units", () => {
    expect(LEDGER_LINE_KINDS).toEqual(["revenue", "usdc-cost", "hbar-fee", "offchain-cost", "service-change"]);
    expect(LEDGER_MONEY_KINDS).toEqual(["revenue", "usdc-cost", "hbar-fee", "offchain-cost"]);
    expect(SERVICE_CHANGE_EVENTS).toEqual(["price-raised", "price-lowered", "stopped", "resumed"]);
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

describe("service-change lines (no money moves)", () => {
  const raised = {
    kind: "service-change",
    amount: "25000",
    asset: "USDC",
    counterparty: null,
    txId: null,
    receiptHash: null,
    at: 1796900000,
    event: "price-raised",
    service: "/v1/snapshot",
    previousAmount: "20000",
    reason: "balance-under-floor",
  };

  it("accepts a coherent price change, stop and resume, and the helper builds the same line", () => {
    expect(LedgerLineSchema.safeParse(raised).success).toBe(true);
    expect(LedgerLineSchema.safeParse({ ...raised, event: "price-lowered", amount: "20000", previousAmount: "25000", reason: "balance-at-floor" }).success).toBe(true);
    expect(LedgerLineSchema.safeParse({ ...raised, event: "stopped", amount: "50000", previousAmount: "50000" }).success).toBe(true);
    expect(LedgerLineSchema.safeParse({ ...raised, event: "resumed", amount: "50000", previousAmount: "50000", reason: "balance-at-floor" }).success).toBe(true);
    expect(serviceChangeLine({ event: "price-raised", service: "/v1/snapshot", amount: 25_000n, previousAmount: 20_000n, reason: "balance-under-floor", at: 1796900000 })).toEqual(raised);
  });

  it("refuses a change line that would move money or is incomplete or incoherent", () => {
    for (const bad of [
      { ...raised, txId: "0.0.6514537-1796900000-123456789" },
      { ...raised, counterparty: "0.0.7019300" },
      { ...raised, receiptHash: `0x${"cd".repeat(32)}` },
      { ...raised, asset: "HBAR" },
      { ...raised, vendor: "phala" },
      { ...raised, period: { from: 1, to: 2 } },
      { ...raised, event: undefined },
      { ...raised, service: undefined },
      { ...raised, previousAmount: undefined },
      { ...raised, reason: undefined },
      { ...raised, reason: "Price went up because the balance is low" },
      { ...raised, service: "https://evil.example/v1/snapshot" },
      { ...raised, event: "doubled" },
      { ...raised, amount: "15000" },
      { ...raised, event: "price-lowered" },
      { ...raised, event: "stopped" },
    ]) {
      expect(LedgerLineSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("returns a failure, never throws, on amounts that are not base units", () => {
    for (const bad of [{ ...raised, amount: "abc" }, { ...raised, previousAmount: "1.5" }, { ...raised, amount: "-1", previousAmount: "x" }]) {
      expect(() => LedgerLineSchema.safeParse(bad), JSON.stringify(bad)).not.toThrow();
      expect(LedgerLineSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
      expect(LedgerLineMessageSchema.safeParse({ v: 1, type: "ledger-line", line: bad }).success).toBe(false);
    }
  });

  it("keeps the change fields off the money lines", () => {
    const revenue = { kind: "revenue", amount: "50000", asset: "USDC", counterparty: "0.0.7019300", txId: "0.0.6514537-1796900000-123456789", receiptHash: null, at: 1796900000 };
    expect(LedgerLineSchema.safeParse(revenue).success).toBe(true);
    for (const extra of [{ event: "price-raised" }, { service: "/v1/snapshot" }, { previousAmount: "1" }, { reason: "operator" }]) {
      expect(LedgerLineSchema.safeParse({ ...revenue, ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
  });

  it("fits in one HCS chunk as a ledger-line message, and an old line still parses", () => {
    const longest = { ...raised, service: `/${"a".repeat(63)}`, reason: `r${"e".repeat(47)}`, amount: "99999999999999999", previousAmount: "9999999999999999", at: 4102444800 };
    expect(() => encodeHcsMessage(LedgerLineMessageSchema, { v: 1, type: "ledger-line", line: longest as never }, { singleChunk: true })).not.toThrow();
    const old = { v: 1, type: "ledger-line", line: { kind: "hbar-fee", amount: "2500000000", asset: "HBAR", counterparty: null, txId: "0.0.6514537-1796900000-123456789", receiptHash: null, at: 1796900000 } };
    expect(LedgerLineMessageSchema.safeParse(old).success).toBe(true);
  });
});

describe("usdc-cost lines with a reason code (added 4/12, backward compatible)", () => {
  const split = {
    kind: "usdc-cost",
    amount: "35000",
    asset: "USDC",
    counterparty: "0.0.7019300",
    txId: "0.0.6514537-1796900000-123456789",
    receiptHash: null,
    at: 1796900000,
  };
  const reserved = { ...split, reason: "plan-reserve", kept: "15000" };

  it("has one fixed code, plan-reserve, and a plain usdc-cost line still parses", () => {
    expect(USDC_COST_REASONS).toEqual(["plan-reserve"]);
    expect(LedgerLineSchema.safeParse(split).success).toBe(true);
    expect(LedgerLineSchema.safeParse(reserved).success).toBe(true);
    expect(LedgerLineMessageSchema.safeParse({ v: 1, type: "ledger-line", line: reserved }).success).toBe(true);
    expect(() => encodeHcsMessage(LedgerLineMessageSchema, { v: 1, type: "ledger-line", line: { ...reserved, amount: "99999999999999999", kept: "99999999999999999" } as never }, { singleChunk: true })).not.toThrow();
  });

  it("refuses free text, another code, a kept amount without its code or the code without it, and zero", () => {
    for (const bad of [
      { ...reserved, reason: "Kept for the next plan because the balance was low" },
      { ...reserved, reason: "balance-under-floor" },
      { ...reserved, reason: "operator" },
      { ...reserved, reason: "plan-reserve " },
      { ...reserved, reason: undefined },
      { ...reserved, kept: undefined },
      { ...reserved, kept: "0" },
      { ...reserved, kept: "0.015" },
      { ...reserved, kept: "-1" },
      { ...split, kept: "15000" },
    ]) {
      expect(LedgerLineSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("keeps reason and kept off the other money kinds, and kept off service-change", () => {
    const revenue = { ...split, kind: "revenue" };
    for (const extra of [{ reason: "plan-reserve" }, { reason: "plan-reserve", kept: "15000" }, { kept: "15000" }]) {
      expect(LedgerLineSchema.safeParse({ ...revenue, ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
    const fee = { kind: "hbar-fee", amount: "2500000000", asset: "HBAR", counterparty: null, txId: "0.0.6514537-1796900000-123456789", receiptHash: null, at: 1796900000 };
    expect(LedgerLineSchema.safeParse({ ...fee, reason: "plan-reserve", kept: "1" }).success).toBe(false);
    const change = serviceChangeLine({ event: "price-raised", service: "/v1/snapshot", amount: 25_000n, previousAmount: 20_000n, reason: "balance-under-floor", at: 1796900000 });
    expect(LedgerLineSchema.safeParse({ ...change, kept: "15000" }).success).toBe(false);
  });

  it("never lets a usdc-cost line carry the service-change fields", () => {
    for (const extra of [{ event: "price-raised" }, { service: "/v1/snapshot" }, { previousAmount: "1" }]) {
      expect(LedgerLineSchema.safeParse({ ...reserved, ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
  });
});
