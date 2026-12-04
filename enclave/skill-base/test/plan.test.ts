import { isHashscanUrl, hashscanTransactionUrl, receiptHash } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { PlanPurchaseError } from "../src/plan.ts";
import { mockGateway, planBuyerFor } from "./gateway.ts";
import { fakeReads } from "./helpers.ts";

const REQUEST = { model: "deepseek/deepseek-v4.1-flash-1017", messages: [{ role: "user", content: "plan" }], temperature: 0, max_tokens: 100 };

describe("the plan purchase for the worker", () => {
  it("buys one answer sealed to the key admitted on chain, pays 0.015 USDC, checks the receipt, and makes a usdc-cost line", async () => {
    const g = await mockGateway('{"segments":[]}');
    const { buyer, scheme } = await planBuyerFor(g);
    const { text, purchase } = await buyer.buy(REQUEST);
    expect(text).toBe('{"segments":[]}');
    expect(scheme.signed).toHaveLength(1);
    expect(scheme.signed[0]).toMatchObject({ amount: "15000", payTo: g.account });
    expect(g.calls).toEqual([REQUEST]);
    expect(purchase.amount).toBe(15_000n);
    expect(purchase.payee).toBe(g.account);
    expect(purchase.receipt).not.toBeNull();
    expect(purchase.line).toEqual({ kind: "usdc-cost", amount: "15000", asset: "USDC", counterparty: g.account, txId: purchase.txId, receiptHash: receiptHash(purchase.receipt!.receipt), at: purchase.receipt!.receipt.timestamp });
    const link = hashscanTransactionUrl(purchase.txId);
    expect(isHashscanUrl(link)).toBe(true);
    expect(link).not.toContain("@");
  });

  it("refuses before signing when payTo is not the gateway's agent wallet (I16)", async () => {
    const g = await mockGateway("{}");
    const { buyer, scheme } = await planBuyerFor(g, { reads: fakeReads({ gatewayAddress: g.address, gatewayAccount: g.account, gatewayHpke: g.hpke, agentWallet: "0x3333333333333333333333333333333333333333" }) });
    const error = await buyer.buy(REQUEST).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlanPurchaseError);
    expect(error).toMatchObject({ code: "pay-to-refused", nothingSigned: true });
    expect(scheme.signed).toHaveLength(0);
    expect(g.calls).toHaveLength(0);
  });

  it("refuses before signing when payTo is not a key admitted for inference", async () => {
    const g = await mockGateway("{}");
    // the gateway's own attestation passes, but the 402 names another account: a machine not admitted
    const reads = fakeReads({ gatewayAddress: g.address, gatewayAccount: "0.0.9999", gatewayHpke: g.hpke });
    const { buyer, scheme } = await planBuyerFor(g, { reads });
    await expect(buyer.buy(REQUEST)).rejects.toMatchObject({ code: "pay-to-refused", nothingSigned: true });
    expect(scheme.signed).toHaveLength(0);
  });

  it("refuses any other amount than the plan price, and stops at the daily cap", async () => {
    const dear = await mockGateway("{}", 50_000n);
    const a = await planBuyerFor(dear);
    await expect(a.buyer.buy(REQUEST)).rejects.toMatchObject({ code: "unexpected-amount", nothingSigned: true });
    expect(a.scheme.signed).toHaveLength(0);

    const g = await mockGateway("{}");
    const b = await planBuyerFor(g, { dailyCap: 20_000n });
    await b.buyer.buy(REQUEST);
    await expect(b.buyer.buy(REQUEST)).rejects.toMatchObject({ code: "over-daily-cap", nothingSigned: true });
    expect(b.scheme.signed).toHaveLength(1);
  });

  it("refuses a gateway whose key is not admitted, before sending it anything sealed (I1)", async () => {
    const g = await mockGateway("{}");
    const { buyer, scheme } = await planBuyerFor(g, { reads: fakeReads({ gatewayAddress: g.address, gatewayAccount: g.account, gatewayHpke: g.hpke, admitted: false }) });
    await expect(buyer.buy(REQUEST)).rejects.toMatchObject({ code: "not-admitted", nothingSigned: true });
    expect(scheme.signed).toHaveLength(0);
    expect(g.calls).toHaveLength(0);
  });

  it("a paid call that fails after signing leaves its amount unconfirmed (a cost, never forgotten)", async () => {
    const g = await mockGateway("{}");
    const broken = (async (url: string | URL | Request, init?: RequestInit) => {
      if (new Headers(init?.headers).has("payment-signature")) throw new TypeError("connection reset");
      return g.fetch(url, init);
    }) as typeof globalThis.fetch;
    const { buyer, scheme } = await planBuyerFor({ ...g, fetch: broken });
    const error = await buyer.buy(REQUEST).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "payment-failed", nothingSigned: false, unconfirmed: 15_000n, purchase: null });
    expect(scheme.signed).toHaveLength(1);
  });
});
