import { sealInnerRequest, silentLogger } from "@am/enclave-kit";
import { payFor, readPaymentRequired } from "@am/enclave-kit/testing";
import { describe, expect, it } from "vitest";
import { AdaptivePrice, checkPolicy, DEFAULT_PRICE_POLICY, PolicyError, type PricePolicy } from "../src/pricing.ts";
import { sellerMachine } from "./helpers.ts";

const policy: PricePolicy = { base: 20_000n, step: 5_000n, cap: 30_000n, floor: 15_000n, stopBelow: 10_000n };

function priceWith(balance: { value: bigint | "fail" }, p = policy) {
  return new AdaptivePrice({
    policy: p,
    balanceOf: async () => {
      if (balance.value === "fail") throw new Error("down");
      return balance.value;
    },
    log: silentLogger,
  });
}

describe("the adaptive price", () => {
  it("changes nothing before the first sale (a machine is born with no USDC)", async () => {
    const balance = { value: 0n as bigint | "fail" };
    const pricing = priceWith(balance);
    await pricing.check();
    expect(pricing.price).toBe(20_000n);
    expect(pricing.stopped).toBeNull();
    expect(pricing.balance).toBe(0n);
    expect(pricing.events).toHaveLength(0);
  });

  it("raises its price by one step per check under the floor, up to its cap, then stops cleanly, then resumes after a top-up and comes back down", async () => {
    const balance = { value: 12_000n as bigint | "fail" };
    const pricing = priceWith(balance);
    pricing.noteSale();
    await pricing.check();
    expect(pricing.price).toBe(25_000n);
    await pricing.check();
    expect(pricing.price).toBe(30_000n);
    await pricing.check(); // at the cap, but over stopBelow: it keeps selling
    expect(pricing.price).toBe(30_000n);
    expect(pricing.stopped).toBeNull();

    balance.value = 4_000n;
    await pricing.check();
    expect(pricing.stopped).toBe("stopped selling: its USDC balance (0.004 USDC) is under 0.01 USDC at its highest price (0.03 USDC); it sells again once its balance is back at 0.015 USDC");

    balance.value = "fail"; // an unread balance changes nothing
    await pricing.check();
    expect(pricing.stopped).not.toBeNull();
    expect(pricing.balance).toBeNull();

    balance.value = 100_000n;
    await pricing.check();
    expect(pricing.stopped).toBeNull();
    await pricing.check();
    expect(pricing.price).toBe(25_000n);
    await pricing.check();
    await pricing.check();
    expect(pricing.price).toBe(20_000n);
    expect(pricing.events.map((e) => e.event)).toEqual(["raised", "raised", "stopped", "resumed", "lowered", "lowered"]);
    expect(pricing.events[0]).toMatchObject({ price: "0.025", balance: "0.012" });
  });

  it("never stops when no stop level is set", async () => {
    const balance = { value: 0n as bigint | "fail" };
    const pricing = priceWith(balance, { ...policy, stopBelow: null });
    pricing.noteSale();
    for (let i = 0; i < 5; i++) await pricing.check();
    expect(pricing.price).toBe(30_000n);
    expect(pricing.stopped).toBeNull();
  });

  it("refuses an incoherent policy", () => {
    expect(checkPolicy(DEFAULT_PRICE_POLICY)).toBe(DEFAULT_PRICE_POLICY);
    expect(() => checkPolicy({ ...policy, cap: 10_000n })).toThrow(PolicyError);
    expect(() => checkPolicy({ ...policy, step: 0n })).toThrow(PolicyError);
    expect(() => checkPolicy({ ...policy, stopBelow: 20_000n })).toThrow(PolicyError);
  });
});

describe("the adaptive price on the machine", () => {
  it("asks the raised price in the next 402, and refuses a payment signed for the old one", async () => {
    const balance = { value: 1_000_000n as bigint | "fail" };
    const t = await sellerMachine({ balance, policy: { cap: 30_000n } });
    const first = await t.machine.app.request("/v1/snapshot");
    const { header: oldPayment } = payFor(first);
    t.pricing.noteSale();
    balance.value = 1_000n;
    await t.pricing.check();
    const stale = await t.machine.app.request("/v1/snapshot", { headers: { "payment-signature": oldPayment } });
    expect(stale.status).toBe(402);
    expect(readPaymentRequired(stale).accepts[0]!.amount).toBe("25000");
    const { header } = payFor(stale);
    const paid = await t.machine.app.request("/v1/snapshot", { headers: { "payment-signature": header } });
    expect(paid.status).toBe(200);
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("stops selling with a 503 that says why, before any payment, on both routes", async () => {
    const balance = { value: 0n as bigint | "fail" };
    const t = await sellerMachine({ balance, policy: { cap: 20_000n, stopBelow: 5_000n } });
    t.pricing.noteSale();
    await t.pricing.check();
    expect(t.pricing.stopped).not.toBeNull();
    const clear = await t.machine.app.request("/v1/snapshot");
    expect(clear.status).toBe(503);
    expect(((await clear.json()) as { error: string }).error).toMatch(/^stopped selling: its USDC balance \(0 USDC\)/);
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/v1/snapshot", body: {}, method: "POST" });
    const refused = await t.machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream" } });
    expect(refused.status).toBe(503);
    expect(t.facilitator.verified).toHaveLength(0);
    expect(t.chain.calls).toHaveLength(0);
    const status = (await (await t.machine.app.request("/v1/snapshot/status")).json()) as { selling: boolean; stoppedReason: string };
    expect(status.selling).toBe(false);
    expect(status.stoppedReason).toMatch(/^stopped selling/);
  });
});
