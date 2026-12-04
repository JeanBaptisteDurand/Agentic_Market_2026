import { isHashscanUrl, hashscanTransactionUrl, receiptHash } from "@am/sdk";
import { decodePaymentRequiredHeader, encodePaymentRequiredHeader } from "@x402/core/http";
import { DEFAULT_REQUEST_TIMEOUT_MS } from "@am/enclave-kit";
import { describe, expect, it, vi } from "vitest";
import { PAID_CALL_TIMEOUT_MS, PlanPurchaseError } from "../src/plan.ts";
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

  it("refuses before signing a gateway that names another admitted machine's identity and account (I16, H4)", async () => {
    const g = await mockGateway("{}");
    // Another machine admitted for inference, whose ERC-8004 identity 999 has it as agent wallet.
    const other = { address: "0x4444444444444444444444444444444444444444", account: "0.0.9444" };
    const honest = fakeReads({ gatewayAddress: g.address, gatewayAccount: g.account, gatewayHpke: g.hpke });
    const reads = {
      ...honest,
      isAdmitted: async (address: string, role: string) => address.toLowerCase() === other.address || (await honest.isAdmitted(address, role)),
      evmAddressOf: async (accountId: string) => (accountId === other.account ? other.address : honest.evmAddressOf(accountId)),
      agentWalletOf: async (agentId: bigint) => (agentId === 999n ? other.address : honest.agentWalletOf(agentId)),
    } as typeof honest;
    // The gateway lies in the clear: its /attestation names identity 999, its 402 names the other account.
    const lying = (async (url: string | URL | Request, init?: RequestInit) => {
      const response = await g.fetch(url, init);
      const path = new URL(String(url)).pathname;
      if (path === "/attestation") return Response.json({ ...((await response.json()) as Record<string, unknown>), erc8004: { agentId: "999" } });
      const header = response.headers.get("payment-required");
      if (response.status !== 402 || header === null) return response;
      const required = decodePaymentRequiredHeader(header);
      const swapped = { ...required, accepts: required.accepts.map((a) => ({ ...a, payTo: other.account })) };
      const headers = new Headers(response.headers);
      headers.set("payment-required", encodePaymentRequiredHeader(swapped));
      return new Response(await response.text(), { status: 402, headers });
    }) as typeof globalThis.fetch;
    const { buyer, scheme } = await planBuyerFor({ ...g, fetch: lying }, { reads });
    const error = await buyer.buy(REQUEST).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlanPurchaseError);
    expect(error).toMatchObject({ code: "pay-to-refused", nothingSigned: true, message: expect.stringMatching(/not the key the gateway sealed for/) });
    expect(scheme.signed).toHaveLength(0);
    expect(g.calls).toHaveLength(0);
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

  it("red team review: waits for a paid answer longer than the gateway may take, so a slow provider never counts as a hang-up", async () => {
    expect(PAID_CALL_TIMEOUT_MS).toBeGreaterThan(DEFAULT_REQUEST_TIMEOUT_MS);
    const g = await mockGateway('{"segments":[]}');
    let aborted = false;
    let started!: () => void;
    const paidCallStarted = new Promise<void>((r) => (started = r));
    let release!: () => void;
    const providerAnswers = new Promise<void>((r) => (release = r));
    const slow = (async (url: string | URL | Request, init?: RequestInit) => {
      if (new Headers(init?.headers).has("payment-signature")) {
        init?.signal?.addEventListener("abort", () => (aborted = true));
        started();
        await providerAnswers;
      }
      return g.fetch(url, init);
    }) as typeof globalThis.fetch;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { buyer } = await planBuyerFor({ ...g, fetch: slow });
      const bought = buyer.buy(REQUEST);
      await paidCallStarted;
      // The provider takes as long as the gateway allows, plus a few seconds of settlement.
      await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS + 5_000);
      expect(aborted).toBe(false);
      release();
      const { text } = await bought;
      expect(text).toBe('{"segments":[]}');
    } finally {
      vi.useRealTimers();
    }
  });
});
