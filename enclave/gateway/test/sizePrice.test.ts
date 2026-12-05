/**
 * Price by size (docs/contracts/enclave-api.md, "Price by size" and "Provider budget"): the price
 * of a sealed AI call is the model's unit price per started 1 MB + 16 KiB of the body the machine
 * actually reads; a credit pack gives that many units; a daily provider budget answers 503 before
 * anything is forwarded.
 */
import { AI_SEALED_MAX_BYTES, AI_SIZE_UNIT_BYTES, aiSizeUnits, decodeHcsMessage, DEFAULT_HPKE_INFO, LedgerLineMessageSchema, sealedBytesOf, sealRequest } from "@am/sdk";
import { SEALED_AAD, type Machine } from "@am/enclave-kit";
import { payFor, readPaymentRequired } from "@am/enclave-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { estimateCallMicroUsd, ProviderBudget } from "../src/budget.ts";
import { decodeCreditToken } from "../src/credits.ts";
import { GatewayEnvSchema } from "../src/env.ts";
import { sealedSizeOf } from "../src/gateway.ts";
import { findModel } from "../src/models.ts";
import { createTestGateway, stopAll, type TestGateway } from "./helpers.ts";

const machines: Machine[] = [];
afterEach(() => stopAll(machines));

const FLASH = "deepseek/deepseek-v4.1-flash-1017";
const GLM = "z-ai/glm-5.3";

/** A chat request of about `bytes` bytes of JSON. */
const sized = (bytes: number, model: string = FLASH, tag = "") => ({ model, max_tokens: 100, messages: [{ role: "user", content: `${tag}${"x".repeat(bytes)}` }] });

async function booted(options: Parameters<typeof createTestGateway>[0] = {}): Promise<TestGateway> {
  const g = await createTestGateway(options);
  machines.push(g.machine);
  await g.boot();
  return g;
}

async function buyPack(g: TestGateway, model: string = FLASH) {
  const ask = (headers: Record<string, string> = {}) => g.machine.app.request("/v1/credits", { method: "POST", body: JSON.stringify({ model }), headers: { "content-type": "application/json", ...headers } });
  const required = await ask();
  expect(required.status).toBe(402);
  const paid = await ask({ "payment-signature": payFor(required, { payer: "0.0.8001" }).header });
  expect(paid.status).toBe(200);
  const pack = (await paid.json()) as { token: string; requests: number };
  return { ...pack, id: decodeCreditToken(pack.token)!.id, fields: decodeCreditToken(pack.token)! };
}

async function revenueLines(g: TestGateway) {
  await g.machine.ledger.flush();
  return (g.hedera.messages.get(g.machine.state.ledgerTopic!) ?? [])
    .map((m) => decodeHcsMessage(LedgerLineMessageSchema, m))
    .flatMap((l) => (l.ok && l.message.line.kind === "revenue" ? [l.message.line] : []));
}

describe("one call in x402: the price of its size", () => {
  it("a 0.5 MB call costs the base price; a 3.2 MB call costs 4 times the base (Flash and GLM-5.3), with the bazaar extension", async () => {
    const g = await booted();
    const half = await g.sealed("/v1/chat/completions", sized(500_000));
    expect(half.outer.status).toBe(402);
    expect(readPaymentRequired(half.outer).accepts[0]!.amount).toBe("15000");

    for (const [model, amount] of [[FLASH, "60000"], [GLM, "200000"]] as const) {
      const big = await g.sealed("/v1/chat/completions", sized(3_200_000, model));
      expect(aiSizeUnits(sealedBytesOf(big.plaintext.length))).toBe(4);
      expect(big.outer.status).toBe(402);
      const required = readPaymentRequired(big.outer);
      expect(required.accepts[0]).toMatchObject({ amount, asset: "0.0.429274", payTo: g.machine.payTo });
      expect(required.resource.description).toMatch(/3\.20 MB: 4 size units × /);
      expect(required.extensions?.["bazaar"]).toBeTruthy();
    }

    // paid at that price: the receipt and the ledger line say 0.06 USDC
    const big = await g.sealed("/v1/chat/completions", sized(3_200_000, FLASH, "paid "));
    const paid = await g.sealed("/v1/chat/completions", sized(3_200_000, FLASH, "paid "), { payment: payFor(big.outer).header });
    expect(paid.inner?.status).toBe(200);
    expect(paid.inner?.receipt?.receipt.amount).toBe("60000");
    expect(g.facilitator.settled).toHaveLength(1);
    expect((await revenueLines(g)).map((l) => l.amount)).toEqual(["60000"]);
  }, 60_000);

  it("a payment signed for a small call never pays a larger one (nothing forwarded), and stays usable for its own call", async () => {
    const g = await booted();
    const small = await g.sealed("/v1/chat/completions", sized(1000));
    const payment = payFor(small.outer).header;
    const larger = await g.sealed("/v1/chat/completions", sized(3_200_000), { payment });
    expect(larger.outer.status).toBe(402);
    expect(((await larger.outer.json()) as { error?: string }).error).toMatch(/does not match/);
    expect(readPaymentRequired(larger.outer).accepts[0]!.amount).toBe("60000");
    expect(g.provider.calls).toHaveLength(0);
    expect(g.facilitator.settled).toHaveLength(0);
    const own = await g.sealed("/v1/chat/completions", sized(1000), { payment });
    expect(own.inner?.receipt?.receipt.amount).toBe("15000");
  }, 60_000);

  it("the size is measured on the body the machine reads: a chunked body or a false content-length pays its real size", async () => {
    const g = await booted();
    const chunked = await g.sealed("/v1/chat/completions", sized(3_200_000), { chunked: true });
    expect(chunked.outer.status).toBe(402);
    expect(readPaymentRequired(chunked.outer).accepts[0]!.amount).toBe("60000");
    const lying = await g.sealed("/v1/chat/completions", sized(3_200_000), { declaredLength: "1000" });
    expect(lying.outer.status).toBe(402);
    expect(readPaymentRequired(lying.outer).accepts[0]!.amount).toBe("60000");
  }, 60_000);

  it("a plaintext padded with whitespace and \\u escapes pays its sealed size, not the size of its JSON written again; with no count, the largest price", async () => {
    const g = await booted();
    // 400 000 "x" written as \u0078 (2.4 MB) and 800 000 spaces: 3.2 MB sealed, ≈ 0.4 MB once parsed and written again
    const plaintext = `{ "v": 1, "method": "POST", "path": "/v1/chat/completions", "headers": {},${" ".repeat(800_000)}"body": { "model": "${FLASH}", "max_tokens": 100, "messages": [{ "role": "user", "content": "${"\\u0078".repeat(400_000)}" }] } }`;
    const reparsed = JSON.stringify(JSON.parse(plaintext));
    expect(aiSizeUnits(sealedBytesOf(reparsed.length))).toBe(1);
    const sealed = await sealRequest(g.machine.keys.hpke.publicKey, new TextEncoder().encode(plaintext), { info: DEFAULT_HPKE_INFO, aad: SEALED_AAD });
    expect(aiSizeUnits(sealed.message.length)).toBe(4);
    const post = () => new Request("http://gateway.test/sealed/v1", { method: "POST", body: sealed.message, headers: { "content-type": "application/octet-stream" } });
    const priced = await g.front.fetch(post());
    expect(priced.status).toBe(402);
    expect(readPaymentRequired(priced).accepts[0]!.amount).toBe("60000");
    // the machine's app reached directly (as other machines' tests do) meters the body too
    const direct = await g.machine.app.fetch(post());
    expect(readPaymentRequired(direct).accepts[0]!.amount).toBe("60000");
    expect(g.provider.calls).toHaveLength(0);
    // and with no count at all (a way in the meter does not wrap): the size of the largest call, 12 units
    expect(sealedSizeOf()).toBe(AI_SEALED_MAX_BYTES);
    expect(aiSizeUnits(sealedSizeOf())).toBe(12);
  }, 60_000);
});

describe("credit packs hold units", () => {
  it("a call takes the units of its size; the receipt and the ledger line name them; a call larger than what is left is refused, the pack kept", async () => {
    const g = await booted();
    const pack = await buyPack(g);
    expect(pack.requests).toBe(10);

    const big = await g.sealed("/v1/chat/completions", sized(3_200_000), { headers: { "x-credit-token": pack.token } });
    expect(big.inner?.status).toBe(200);
    expect(big.inner?.receipt?.receipt).toMatchObject({ amount: "60000", payment: `credit:${pack.id}-4u` });
    expect(g.credits.remaining(pack.id)).toBe(6);

    // 6.5 MB: 7 units, 6 left: refused before anything is forwarded (the client buys a new pack)
    const tooBig = await g.sealed("/v1/chat/completions", sized(6_500_000), { headers: { "x-credit-token": pack.token } });
    expect(tooBig.outer.status).toBe(402);
    expect(tooBig.outer.headers.get("x-credit-refused")).toBe("credit pack has 6 units left, this call needs 7 (one per started MB): buy a new pack");
    expect(readPaymentRequired(tooBig.outer).accepts[0]!.amount).toBe("105000");
    expect(g.credits.remaining(pack.id)).toBe(6);
    expect(g.provider.calls).toHaveLength(1);

    const small = await g.sealed("/v1/chat/completions", sized(500_000), { headers: { "x-credit-token": pack.token } });
    expect(small.inner?.receipt?.receipt).toMatchObject({ amount: "15000", payment: `credit:${pack.id}-1u` });
    expect(g.credits.remaining(pack.id)).toBe(5);

    const lines = await revenueLines(g);
    expect(lines.map((l) => [l.amount, l.txId])).toEqual([
      ["60000", pack.fields.purchaseTx],
      ["15000", pack.fields.purchaseTx],
    ]);
  }, 60_000);

  it("two large calls at once cannot both take the last units of a pack", async () => {
    const g = await booted();
    const pack = await buyPack(g);
    g.provider.hold = true;
    // 5.5 MB each: 6 units, 10 in the pack
    const first = g.sealed("/v1/chat/completions", sized(5_500_000, FLASH, "a"), { headers: { "x-credit-token": pack.token } });
    const second = g.sealed("/v1/chat/completions", sized(5_500_000, FLASH, "b"), { headers: { "x-credit-token": pack.token } });
    const refused = await Promise.race([first, second]);
    expect(refused.outer.status).toBe(402);
    expect(refused.outer.headers.get("x-credit-refused")).toBe("credit pack has 4 units left, this call needs 6 (one per started MB): buy a new pack");
    g.provider.hold = false;
    g.provider.release();
    const results = await Promise.all([first, second]);
    expect(results.filter((r) => r.inner?.status === 200)).toHaveLength(1);
    expect(g.credits.remaining(pack.id)).toBe(4);
    expect(g.provider.calls).toHaveLength(1);
  }, 60_000);
});

describe("the daily provider budget", () => {
  it("estimates a call's provider cost from its size, on the high side, at most one context window", () => {
    const flash = findModel(FLASH)!;
    const glm = findModel(GLM)!;
    // an upper bound: 300 bytes → 300 input tokens (one per byte); plus 8 192 output tokens
    expect(estimateCallMicroUsd(flash, 300)).toBe(9_921n);
    // 1 MB of dense tokens (digits): ≈ 1 M tokens, ≈ 0.31 $ with Flash, for a call that paid 0.015
    expect(estimateCallMicroUsd(flash, 1_000_000)).toBe(309_831n);
    // 12 MB: 12 M tokens by size, capped at one window of 1 M (1 048 576): ≈ 0.32 $ (Flash), ≈ 1.50 $ (GLM-5.3)
    expect(estimateCallMicroUsd(flash, 12_065_536)).toBe(324_404n);
    expect(estimateCallMicroUsd(glm, 12_065_536)).toBe(1_504_052n);
  });

  it("a call whose estimate would pass the budget gets an inner 503 before anything is forwarded, and is not charged", async () => {
    // 0.012 $ a day: the first small call (≈ 0.010 $ estimated, 0.0072 $ real) passes, the second cannot even alone
    const g = await booted({ budgetMicroUsd: 12_000n });
    const pack = await buyPack(g);
    const first = await g.sealed("/v1/chat/completions", sized(100), { headers: { "x-credit-token": pack.token } });
    expect(first.inner?.status).toBe(200);
    expect(g.budget.state()).toMatchObject({ spentMicroUsd: 7_200n, heldMicroUsd: 0n });
    const second = await g.sealed("/v1/chat/completions", sized(100, FLASH, "again"), { headers: { "x-credit-token": pack.token } });
    expect(second.outer.status).toBe(200);
    expect(second.inner).toMatchObject({ status: 503, receipt: null });
    expect(second.inner?.headers?.["retry-after"]).toBeUndefined();
    expect(JSON.stringify(second.inner?.body)).toMatch(/would pass this gateway's daily model budget \(0\.01 \$\)/);
    expect(g.provider.calls).toHaveLength(1);
    expect(g.credits.remaining(pack.id)).toBe(9);
  });

  it("once the day's budget is spent: outer 503 with the reason, before any payment, on the sealed route and when selling packs", async () => {
    const g = await booted({ budgetMicroUsd: 50_000n });
    const held = g.budget.hold(50_000n);
    expect(held.ok).toBe(true);
    if (held.ok) held.hold.settle(50_000n);
    const sealed = await g.sealed("/v1/chat/completions", sized(100));
    expect(sealed.outer.status).toBe(503);
    expect(sealed.outer.headers.get("retry-after")).toBeNull();
    expect(((await sealed.outer.json()) as { error: string }).error).toMatch(/daily model budget \(0\.05 \$ of provider cost\) is spent/);
    const credits = await g.machine.app.request("/v1/credits", { method: "POST", body: "{}" });
    expect(credits.status).toBe(503);
    expect(g.facilitator.verified).toHaveLength(0);
    expect(g.provider.calls).toHaveLength(0);
  });

  it("concurrent calls cannot all pass: each holds its estimate before it is forwarded", async () => {
    // room for two estimates (≈ 0.010 $ each), not three
    const g = await booted({ budgetMicroUsd: 25_000n });
    const pack = await buyPack(g);
    g.provider.hold = true;
    const calls = ["a", "b", "c"].map((tag) => g.sealed("/v1/chat/completions", sized(100, FLASH, tag), { headers: { "x-credit-token": pack.token } }));
    while (g.provider.calls.length < 2) await new Promise((r) => setTimeout(r, 5));
    const refused = await Promise.race(calls);
    expect(refused.inner).toMatchObject({ status: 503, receipt: null });
    // only the calls in flight fill the day: "try again shortly", with Retry-After (not "spent until 00:00 UTC")
    expect(refused.inner?.headers?.["retry-after"]).toBe("10");
    expect(JSON.stringify(refused.inner?.body)).toMatch(/try again shortly/);
    // and a pack is still sold meanwhile: the day is not spent
    expect(g.budget.exhausted()).toBeNull();
    expect(g.provider.calls).toHaveLength(2);
    g.provider.hold = false;
    g.provider.release();
    const done = await Promise.all(calls);
    expect(done.map((r) => r.inner?.status).sort()).toEqual([200, 200, 503]);
    // the holds became the real costs (2 × 0.0072 $): room for one more
    expect(g.budget.state()).toMatchObject({ spentMicroUsd: 14_400n, heldMicroUsd: 0n });
    const next = await g.sealed("/v1/chat/completions", sized(100, FLASH, "d"), { headers: { "x-credit-token": pack.token } });
    expect(next.inner?.status).toBe(200);
  });

  it("a hold the provider refused is given back; the budget starts again at 00:00 UTC", () => {
    let now = Date.parse("2026-12-05T23:59:00Z");
    const budget = new ProviderBudget({ dailyMicroUsd: 100n, now: () => now });
    const a = budget.hold(60n);
    expect(a.ok).toBe(true);
    expect(budget.hold(60n)).toMatchObject({ ok: false, retryAfterSeconds: 10 });
    expect(budget.hold(101n)).toMatchObject({ ok: false, retryAfterSeconds: null });
    if (a.ok) a.hold.release();
    const b = budget.hold(100n);
    expect(b.ok).toBe(true);
    if (b.ok) b.hold.settle(100n);
    expect(budget.exhausted()).toMatch(/is spent/);
    now = Date.parse("2026-12-06T00:00:01Z");
    expect(budget.exhausted()).toBeNull();
    expect(budget.state()).toMatchObject({ day: "2026-12-06", spentMicroUsd: 0n });
    expect(() => new ProviderBudget({ dailyMicroUsd: 0n })).toThrow();
  });

  it("is a setting in dollars: 20 $ by default", () => {
    const base = { REDPILL_API_KEY: "rp-test-key-not-real" };
    expect(GatewayEnvSchema.parse(base).PROVIDER_DAILY_BUDGET_USD).toBe(20_000_000n);
    expect(GatewayEnvSchema.parse({ ...base, PROVIDER_DAILY_BUDGET_USD: "12.5" }).PROVIDER_DAILY_BUDGET_USD).toBe(12_500_000n);
    expect(GatewayEnvSchema.safeParse({ ...base, PROVIDER_DAILY_BUDGET_USD: "0" }).success).toBe(false);
    expect(GatewayEnvSchema.safeParse({ ...base, PROVIDER_DAILY_BUDGET_USD: "-1" }).success).toBe(false);
  });
});

describe("a failed call the provider may have billed still counts against the day", () => {
  const estimateOf = (plaintext: Uint8Array) => estimateCallMicroUsd(findModel(FLASH)!, sealedBytesOf(plaintext.length));

  it("the provider never answers: the call times out, the caller pays nothing, the budget counts its estimate", async () => {
    const g = await booted({ requestTimeoutMs: 200 });
    const pack = await buyPack(g);
    g.provider.hang = true;
    const call = await g.sealed("/v1/chat/completions", sized(1000), { headers: { "x-credit-token": pack.token } });
    expect(call.inner).toMatchObject({ status: 504, receipt: null });
    expect(g.provider.calls).toHaveLength(1);
    expect(g.credits.remaining(pack.id)).toBe(10);
    expect(g.budget.state()).toMatchObject({ spentMicroUsd: estimateOf(call.plaintext), heldMicroUsd: 0n });
  }, 30_000);

  it("a 5xx, an oversized or unreadable 200 count the estimate; a 4xx refusal or a 429 gives the hold back", async () => {
    const g = await booted();
    const pack = await buyPack(g);
    const cases: Array<[string, () => Response, number, boolean]> = [
      ["5xx", () => new Response(JSON.stringify({ error: "upstream failed" }), { status: 500 }), 502, true],
      ["not JSON", () => new Response("<html>oops</html>", { status: 200 }), 502, true],
      ["too large", () => new Response(new Uint8Array(9 * 1024 * 1024), { status: 200 }), 502, true],
      ["400", () => new Response(JSON.stringify({ error: { message: "bad request" } }), { status: 400 }), 400, false],
      ["429", () => new Response(JSON.stringify({ error: "slow down" }), { status: 429 }), 429, false],
    ];
    let spent = 0n;
    for (const [tag, respond, status, billed] of cases) {
      g.provider.respond = respond;
      const call = await g.sealed("/v1/chat/completions", sized(1000, FLASH, tag), { headers: { "x-credit-token": pack.token } });
      expect(call.inner, tag).toMatchObject({ status, receipt: null });
      if (billed) spent += estimateOf(call.plaintext);
      expect(g.budget.state(), tag).toMatchObject({ spentMicroUsd: spent, heldMicroUsd: 0n });
    }
    expect(g.credits.remaining(pack.id)).toBe(10);
  }, 60_000);

  it("a 200 without readable usage is served and counts its estimate, not zero", async () => {
    const g = await booted();
    const pack = await buyPack(g);
    g.provider.respond = () => new Response(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Hi" }, finish_reason: "stop" }], usage: { prompt_tokens: "many" } }), { status: 200, headers: { "x-receipt-id": "rcpt-x" } });
    const call = await g.sealed("/v1/chat/completions", sized(1000), { headers: { "x-credit-token": pack.token } });
    expect(call.inner?.status).toBe(200);
    expect(g.budget.state()).toMatchObject({ spentMicroUsd: estimateOf(call.plaintext), heldMicroUsd: 0n });
  }, 30_000);
});

describe("the small callers still pay the base price", () => {
  // Their bodies at their largest (shapes and bounds of their builders; the output bounds of 5/12, room for the model's reasoning): all far under one unit.
  const fleetDecision = {
    model: FLASH,
    temperature: 0,
    max_tokens: 6000,
    messages: [
      { role: "system", content: "You time and size one purchase that the owner's own rule already allows. ".repeat(6) },
      { role: "user", content: `Rule: smart-dca-plus. The rule proposes to buy up to 5.00 USDC of HBAR now: ${"r".repeat(300)}\nFacts:\n${Array.from({ length: 40 }, (_, i) => `fact${i}: ${"0.123456".repeat(4)}`).join("\n")}` },
    ],
  };
  const sellerSummary = {
    model: FLASH,
    temperature: 0,
    max_tokens: 6000,
    messages: [
      { role: "system", content: "You describe Hedera testnet measurements in ONE factual sentence of at most 200 characters. ".repeat(8) },
      { role: "user", content: JSON.stringify({ takenAt: "2026-12-05T10:00:00.000Z", chainlinkHbarUsd: { status: "fresh", usd: "0.27123456", ageSeconds: 30 }, supraHbarUsd: { status: "fresh", usd: "0.27123456", ageSeconds: 30 }, oracleGapBps: 12, saucerswapV2HbarPerTestUsdc: "3.6812", saucerswapV1HbarPerTestUsdc: "3.6901", poolPriceOverOraclePrice: "1.0021", v1VsV2GapBps: 24 }) },
    ],
  };
  // video-cut: 5 clips, 30 scenes and 181 loudness values each (180 s), a 300-character request
  const clips = Array.from({ length: 5 }, (_, i) => ({ name: `clip-${i}.mp4`, durationSeconds: 180, hasAudio: true, scenes: Array.from({ length: 30 }, (_, s) => s * 5.987), loudnessDb: Array.from({ length: 181 }, () => -23) }));
  const skillPlan = {
    model: FLASH,
    temperature: 0,
    max_tokens: 1200,
    messages: [
      { role: "system", content: "You cut a short promo from clips. ".repeat(60) },
      { role: "user", content: `TARGET_SECONDS: 30\nMAX_SEGMENTS: 20\nCLIPS:\n${JSON.stringify(clips)}\nREQUEST:\n<<<\n${"é".repeat(300)}\n>>>` },
    ],
  };

  it("the fleet host's AI decision, the data seller's summary and the skill base's plan: 0.015 USDC each", async () => {
    const g = await booted();
    for (const body of [fleetDecision, sellerSummary, skillPlan]) {
      const { outer, plaintext } = await g.sealed("/v1/chat/completions", body);
      expect(plaintext.length).toBeLessThan(AI_SIZE_UNIT_BYTES / 50);
      expect(outer.status).toBe(402);
      expect(readPaymentRequired(outer).accepts[0]!.amount).toBe("15000");
    }
  });
});

describe("/v1/models", () => {
  it("says the unit: the per-call price is for one unit of 1 MB + 16 KiB, the pack holds 10 units", async () => {
    const g = await booted();
    const models = (await (await g.machine.app.request("/v1/models")).json()) as { data: Array<{ id: string; pricing: { pack: { requests: number; price: string }; perCall: string; unitBytes: number } }> };
    expect(models.data.map((m) => [m.id, m.pricing.pack.requests, m.pricing.pack.price, m.pricing.perCall, m.pricing.unitBytes])).toEqual([
      [FLASH, 10, "0.15", "0.015", AI_SIZE_UNIT_BYTES],
      [GLM, 10, "0.50", "0.05", AI_SIZE_UNIT_BYTES],
    ]);
  });
});
