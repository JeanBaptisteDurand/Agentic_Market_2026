/**
 * Goal 5's open items, on the gateway (docs/security-review.md, goal 5, "What remains"):
 * - remains 2: a call that gets a provider 5xx, or times out, after the provider billed it is not
 *   charged but counts against its payer; past the day's allowance, nothing more is forwarded;
 * - remains 6: the gateway's request limit is under an x402 payment's window, so an honest
 *   buyer's call always ends in time to settle (`main.ts` uses it);
 * - remains 3: a charged answer lost during its settlement is served again to the same bytes.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Machine } from "@am/enclave-kit";
import { DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY, sealInnerRequest, SETTLEMENT_MARGIN_MS, X402_MIN_PAYMENT_WINDOW_MS, X402_PAID_UPLOAD_MS } from "@am/enclave-kit";
import { payFor } from "@am/enclave-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { GATEWAY_REQUEST_TIMEOUT_MS } from "../src/gateway.ts";
import { createTestGateway, stopAll, type TestGateway } from "./helpers.ts";

const machines: Machine[] = [];
afterEach(() => stopAll(machines));

const FLASH = "deepseek/deepseek-v4.1-flash-1017";
const chat = (text: string) => ({ model: FLASH, messages: [{ role: "user", content: text }] });
const PAYER = { accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" as const };

async function bootedGateway(options: Parameters<typeof createTestGateway>[0] = {}): Promise<TestGateway> {
  const g = await createTestGateway(options);
  machines.push(g.machine);
  await g.boot();
  return g;
}

async function buyPack(g: TestGateway) {
  const ask = (headers: Record<string, string> = {}) =>
    g.machine.app.request("/v1/credits", { method: "POST", body: JSON.stringify({ model: FLASH }), headers: { "content-type": "application/json", ...headers } });
  const paid = await ask({ "payment-signature": payFor(await ask()).header });
  expect(paid.status).toBe(200);
  return ((await paid.json()) as { token: string }).token;
}

describe("remains 2: a billed error is not free work", () => {
  it("a provider 5xx after billing: not charged, counted; past the allowance the payer's calls are not forwarded", async () => {
    const g = await bootedGateway();
    const token = await buyPack(g);
    g.provider.respond = () => new Response(JSON.stringify({ error: { message: "upstream exploded" } }), { status: 500 });
    for (let i = 0; i < DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY; i++) {
      const { inner } = await g.sealed("/v1/chat/completions", chat(`fail ${i}`), { headers: { "x-credit-token": token } });
      expect(inner).toMatchObject({ status: 502, receipt: null });
    }
    // Before the fix: every one of them forwarded, the pack still full, nothing counted, forever.
    expect(g.machine.billedErrorCount(PAYER)).toBe(DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY);
    const forwarded = g.provider.calls.length;
    expect(forwarded).toBe(DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY);
    g.provider.respond = null;
    const { inner } = await g.sealed("/v1/chat/completions", chat("and now"), { headers: { "x-credit-token": token } });
    expect(inner).toMatchObject({ status: 429, receipt: null });
    expect(g.provider.calls.length).toBe(forwarded);
  });

  it("a time-out after the request was sent counts too; a refusal the provider does not bill (429) does not", async () => {
    const g = await bootedGateway({ requestTimeoutMs: 200 });
    const token = await buyPack(g);
    g.provider.hang = true;
    const timedOut = await g.sealed("/v1/chat/completions", chat("slow on purpose"), { headers: { "x-credit-token": token } });
    expect(timedOut.inner).toMatchObject({ status: 504, receipt: null });
    expect(g.machine.billedErrorCount(PAYER)).toBe(1);
    g.provider.hang = false;
    g.provider.respond = () => new Response(JSON.stringify({ error: { message: "slow down" } }), { status: 429 });
    const limited = await g.sealed("/v1/chat/completions", chat("rate limited"), { headers: { "x-credit-token": token } });
    expect(limited.inner).toMatchObject({ status: 429, receipt: null });
    expect(g.machine.billedErrorCount(PAYER)).toBe(1);
  });
});

describe("remains 6: no honest buyer's payment expires during its own call", () => {
  it("the gateway's request limit, after the paid upload, leaves the settlement margin inside the shortest payment window", () => {
    expect(X402_PAID_UPLOAD_MS + GATEWAY_REQUEST_TIMEOUT_MS + SETTLEMENT_MARGIN_MS).toBeLessThanOrEqual(X402_MIN_PAYMENT_WINDOW_MS);
    // the red team's report: about 100 s at most (a payment is valid 120 s from signing, backdated 3 to 8 s)
    expect(GATEWAY_REQUEST_TIMEOUT_MS).toBeLessThanOrEqual(100_000);
  });

  it("main.ts runs the gateway with that limit", () => {
    const main = readFileSync(path.join(import.meta.dirname, "../src/main.ts"), "utf8");
    expect(main).toMatch(/requestTimeoutMs: GATEWAY_REQUEST_TIMEOUT_MS,/);
  });
});

describe("remains 3: a charged answer lost during its settlement", () => {
  it("is served again to the same sealed bytes, once forwarded and settled once", async () => {
    const g = await bootedGateway();
    const sealed = await sealInnerRequest(g.machine.keys.hpke.publicKey, { path: "/v1/chat/completions", body: chat("hello") });
    const send = (headers: Record<string, string> = {}) =>
      g.front.fetch(new Request("http://gateway.test/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", "content-length": String(sealed.message.length), ...headers } }));
    const required = await send();
    expect(required.status).toBe(402);
    const paid = await send({ "payment-signature": payFor(required).header });
    const answer = new Uint8Array(await paid.arrayBuffer());
    // the client's line dropped while the payment settled: it sends the very same bytes once more
    const again = await send();
    expect(again.status).toBe(200);
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(answer);
    expect((await sealed.openResponse(answer)).receipt).not.toBeNull();
    expect(g.provider.calls).toHaveLength(1);
    expect(g.facilitator.settled).toHaveLength(1);
  });
});
