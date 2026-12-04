/**
 * Goal 5's open items, on the kit (docs/security-review.md, goal 5, "What remains"):
 * - remains 3: a charged sealed answer lost during its settlement is served again, with no new
 *   charge, to exactly the same sealed bytes (and to nothing else);
 * - remains 2: an error answer whose work was billed counts against the payer;
 * - the payment window: the request limit of a machine paid per call fits inside it;
 * - a prepaid call reaches the route's `settled` hook (a skill's split), marked `credit`.
 */
import { TransferTransaction } from "@hiero-ledger/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { AnswerCache, sealedMessageKey } from "../src/answerCache.ts";
import { SETTLEMENT_MARGIN_MS, X402_MIN_PAYMENT_WINDOW_MS, X402_PAID_CALL_LIMIT_MS, type Machine, type PrepaidUse, type SealedRoute, type SettledPayment } from "../src/machine.ts";
import { sealInnerRequest } from "../src/sealed.ts";
import { createTestMachine, payFor } from "../src/testing.ts";
import { waitUntil } from "./helpers.ts";
import { DEFAULT_BILLED_ERROR_COOL_DOWN_MS, DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY } from "../src/unpaid.ts";
import type { Price } from "../src/x402.ts";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

const PRICE: Price = {
  amount: 50_000n,
  resource: "https://machine.example/sealed/v1",
  description: "one run",
  discovery: { input: { v: 1, method: "POST", path: "/run", body: {} }, inputSchema: { type: "object" } },
};

async function machineWith(route: SealedRoute, config: Parameters<typeof createTestMachine>[0] = {}) {
  const t = await createTestMachine({ role: "skill:demo", ...config, config: { skillVersion: "1.0.0", ...config.config } });
  machines.push(t.machine);
  t.machine.sealedRoute("/run", route);
  await t.boot();
  return t;
}

const post = async (machine: Machine, message: Uint8Array, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<Response> =>
  machine.app.request("/sealed/v1", { method: "POST", body: message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers }, ...(signal === undefined ? {} : { signal }) });

const PAYER = { accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" as const };
// The calls in flight below are ordered by waiting for their state (the work started, the retry
// waiting), never by a delay: a slow runner keeps no order of events that a delay assumed.

/** One x402-paid sealed call: the 402, then the same bytes with a payment. */
async function paidCall(machine: Machine, body: unknown = { n: 1 }, payer?: string) {
  const sealed = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body });
  const required = await post(machine, sealed.message);
  expect(required.status).toBe(402);
  const response = await post(machine, sealed.message, { "payment-signature": payFor(required, payer === undefined ? {} : { payer }).header });
  return { sealed, response };
}

describe("remains 3: a charged answer lost during its settlement is served again to the same bytes only", () => {
  it("the same sealed bytes again get the very same sealed answer, with the settlement header, and nothing is charged twice", async () => {
    let runs = 0;
    const t = await machineWith({ price: () => PRICE, async handle() {
      runs++;
      return { status: 200, body: { out: runs } };
    } });
    const { sealed, response } = await paidCall(t.machine);
    expect(response.status).toBe(200);
    const first = new Uint8Array(await response.arrayBuffer());
    const settlement = response.headers.get("payment-response");
    expect(settlement).not.toBeNull();
    expect(t.machine.answersKept).toBe(1);

    // the client lost it: it sends the same bytes again (no payment), then once more with a new payment
    const again = await post(t.machine, sealed.message);
    expect(again.status).toBe(200);
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(first);
    expect(again.headers.get("payment-response")).toBe(settlement);
    const withPayment = await post(t.machine, sealed.message, { "payment-signature": payFor(await (async () => {
      // a fresh 402 of another request, to build a payment the machine would accept
      const other = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { n: 2 } });
      return post(t.machine, other.message);
    })()).header });
    expect(new Uint8Array(await withPayment.arrayBuffer())).toEqual(first);

    const inner = await sealed.openResponse(first);
    expect(inner.receipt).not.toBeNull();
    expect(runs).toBe(1);
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("never serves the kept answer to other bytes: the same request sealed again is a new call, paid again", async () => {
    let runs = 0;
    const t = await machineWith({ price: () => PRICE, async handle() {
      runs++;
      return { status: 200, body: { out: runs } };
    } });
    const { response } = await paidCall(t.machine, { same: true });
    expect(response.status).toBe(200);
    // the same plaintext, sealed again (a new HPKE `enc`): other bytes, so a new call with its own 402
    const { response: second, sealed } = await paidCall(t.machine, { same: true });
    const inner = await sealed.openResponse(new Uint8Array(await second.arrayBuffer()));
    expect(inner.body).toEqual(expect.objectContaining({ out: 2 }));
    // bytes that share the first message's `enc` but not its ciphertext cannot even be opened
    const first = (await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { x: 1 } })).message;
    const altered = first.slice();
    altered[altered.length - 1] = altered[altered.length - 1]! ^ 1;
    expect((await post(t.machine, altered)).status).toBe(400);
    expect(runs).toBe(2);
    expect(t.facilitator.settled).toHaveLength(2);
  });

  it("keeps no uncharged answer: a retry of an error answer is refused as before (the client seals a new request)", async () => {
    const t = await machineWith({ price: () => PRICE, async handle() {
      return { status: 422, body: { error: "refused inputs" } };
    } });
    const { sealed, response } = await paidCall(t.machine);
    expect(response.status).toBe(200);
    expect(t.machine.answersKept).toBe(0);
    expect((await post(t.machine, sealed.message)).status).toBe(400);
    expect(t.facilitator.settled).toHaveLength(0);
  });

  it("a retry that arrives while the first call is still being served waits for it and gets its answer, charged once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let runs = 0;
    const t = await machineWith({ price: () => PRICE, async handle() {
      runs++;
      await gate;
      return { status: 200, body: { out: runs } };
    } });
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { slow: true } });
    const required = await post(t.machine, sealed.message);
    const firstCall = post(t.machine, sealed.message, { "payment-signature": payFor(required).header });
    await waitUntil(() => runs === 1); // the paid call is working
    const retry = post(t.machine, sealed.message);
    await waitUntil(() => t.machine.retriesWaiting === 1); // its retry waits for it (not served from the cache later)
    release();
    const [a, b] = await Promise.all([firstCall, retry]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(new Uint8Array(await b.arrayBuffer())).toEqual(new Uint8Array(await a.arrayBuffer()));
    expect(runs).toBe(1);
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("copies of a paid call's bytes cannot hold the machine's slots: one waits without a slot, the others are refused at once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let runs = 0;
    const t = await machineWith({ price: () => PRICE, async handle() {
      runs++;
      await gate;
      return { status: 200, body: { out: runs } };
    } }, { config: { maxConcurrentSealed: 2 } });
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { long: true } });
    const required = await post(t.machine, sealed.message);
    const first = post(t.machine, sealed.message, { "payment-signature": payFor(required).header });
    await waitUntil(() => runs === 1);
    const waiting = post(t.machine, sealed.message);
    await waitUntil(() => t.machine.retriesWaiting === 1);
    for (let i = 0; i < 3; i++) expect((await post(t.machine, sealed.message)).status).toBe(409);
    expect(t.machine.retriesWaiting).toBe(1);
    // another user still gets a slot (its 402), while the paid call runs and its retry waits
    const other = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { other: true } });
    expect((await post(t.machine, other.message)).status).toBe(402);
    release();
    const [a, b] = await Promise.all([first, waiting]);
    expect(new Uint8Array(await b.arrayBuffer())).toEqual(new Uint8Array(await a.arrayBuffer()));
    expect(runs).toBe(1);
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("a retry of the same bytes after the first connection dropped mid-work is the caller: settled once, answered, no hang-up counted", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let runs = 0;
    const t = await machineWith({ price: () => PRICE, async handle() {
      runs++;
      await gate;
      return { status: 200, body: { out: runs } };
    } });
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { video: true } });
    const header = payFor(await post(t.machine, sealed.message)).header;
    const dropped = new AbortController();
    const first = post(t.machine, sealed.message, { "payment-signature": header }, dropped.signal).catch((error: unknown) => error);
    await waitUntil(() => runs === 1); // mid-work
    dropped.abort(); // the client's network error during the long work
    const retry = post(t.machine, sealed.message, { "payment-signature": header });
    // the work ends only once the retry waits for it: the retry is then the caller of that work
    await waitUntil(() => t.machine.retriesWaiting === 1);
    release();
    const [, again] = await Promise.all([first, retry]);
    expect(again.status).toBe(200);
    const inner = await sealed.openResponse(new Uint8Array(await again.arrayBuffer()));
    expect(inner.status).toBe(200);
    expect(inner.receipt).not.toBeNull();
    expect(runs).toBe(1);
    expect(t.facilitator.settled).toHaveLength(1);
    expect(t.machine.unpaidCount(PAYER)).toBe(0);
  });

  it("a retry that comes after the dropped call has ended uncharged is served as a new call, charged once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let runs = 0;
    const t = await machineWith({ price: () => PRICE, async handle() {
      runs++;
      if (runs === 1) await gate;
      return { status: 200, body: { out: runs } };
    } });
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { late: true } });
    const header = payFor(await post(t.machine, sealed.message)).header;
    const dropped = new AbortController();
    const first = post(t.machine, sealed.message, { "payment-signature": header }, dropped.signal).catch((error: unknown) => error);
    await waitUntil(() => runs === 1);
    dropped.abort();
    release();
    // the dropped call has ended (its answer is out, its bytes released), with nothing settled
    expect(((await first) as Response).status).toBe(503);
    expect(t.facilitator.settled).toHaveLength(0);
    expect(t.machine.retriesWaiting).toBe(0);
    const retry = await post(t.machine, sealed.message, { "payment-signature": header });
    expect(retry.status).toBe(200);
    expect((await sealed.openResponse(new Uint8Array(await retry.arrayBuffer()))).receipt).not.toBeNull();
    expect(runs).toBe(2);
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("forgets an answer after its time, then refuses the bytes as a replay", async () => {
    let now = Date.now();
    const t = await machineWith({ price: () => PRICE, async handle() {
      return { status: 200, body: { ok: true } };
    } }, { now: () => now });
    const { sealed } = await paidCall(t.machine);
    expect((await post(t.machine, sealed.message)).status).toBe(200);
    now += 5 * 60_000 + 1;
    const late = await post(t.machine, sealed.message);
    expect(late.status).toBe(400);
    expect(await late.json()).toEqual({ error: "this sealed request was already served" });
  });

  it("the cache is bounded: oldest first, and an answer larger than the whole budget is not kept", () => {
    let now = 0;
    const cache = new AnswerCache({ maxBytes: 100, ttlMs: 1_000, now: () => now });
    const bytes = (n: number) => new Uint8Array(n);
    expect(cache.put("a", { sealed: bytes(60), headers: {} })).toBe(true);
    now = 1;
    expect(cache.put("b", { sealed: bytes(30), headers: {} })).toBe(true);
    expect(cache.put("c", { sealed: bytes(30), headers: {} })).toBe(true);
    expect(cache.get("a")).toBeNull();
    expect(cache.bytes).toBe(60);
    expect(cache.put("huge", { sealed: bytes(101), headers: {} })).toBe(false);
    expect(cache.get("b")).not.toBeNull();
    now = 1_002;
    expect(cache.size).toBe(0);
    expect(sealedMessageKey(new Uint8Array([1]))).not.toBe(sealedMessageKey(new Uint8Array([1, 0])));
  });
});

describe("remains 2: an error answered after billed work counts against the payer", () => {
  it("is not charged, counts, and past the day's allowance the payer is refused before any work", async () => {
    let runs = 0;
    const t = await machineWith({ price: () => PRICE, async handle() {
      runs++;
      return { status: 502, body: { error: "the provider failed after billing" }, billed: true };
    } });
    for (let i = 0; i < DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY; i++) {
      const { sealed, response } = await paidCall(t.machine, { i });
      expect((await sealed.openResponse(new Uint8Array(await response.arrayBuffer()))).status).toBe(502);
    }
    expect(t.machine.billedErrorCount({ accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" })).toBe(DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY);
    const { sealed, response } = await paidCall(t.machine, { past: true });
    const inner = await sealed.openResponse(new Uint8Array(await response.arrayBuffer()));
    expect(inner.status).toBe(429);
    expect(JSON.stringify(inner.body)).toMatch(/errors after the machine's work was billed/);
    expect(runs).toBe(DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY);
    expect(t.facilitator.settled).toHaveLength(0);
  });

  it("a provider outage of more than the allowance, then recovery: the payer is paused a few minutes, not until midnight, and served again", async () => {
    let now = Date.parse("2026-12-04T10:00:00Z");
    let failing = true;
    let runs = 0;
    const t = await machineWith({ price: () => PRICE, async handle() {
      runs++;
      return failing ? { status: 502, body: { error: "provider down" }, billed: true } : { status: 200, body: { ok: true } };
    } }, { now: () => now });
    for (let i = 0; i < DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY; i++) await paidCall(t.machine, { i });
    const paused = await paidCall(t.machine, { paused: true });
    const inner = await paused.sealed.openResponse(new Uint8Array(await paused.response.arrayBuffer()));
    expect(inner.status).toBe(429);
    expect(Number(inner.headers["retry-after"])).toBeLessThanOrEqual(DEFAULT_BILLED_ERROR_COOL_DOWN_MS / 1000);
    expect(runs).toBe(DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY);
    // the provider recovers; after the cool-down (same UTC day) the payer is served and charged again
    failing = false;
    now += DEFAULT_BILLED_ERROR_COOL_DOWN_MS;
    for (let i = 0; i < 3; i++) {
      const { sealed, response } = await paidCall(t.machine, { back: i });
      expect((await sealed.openResponse(new Uint8Array(await response.arrayBuffer()))).status).toBe(200);
    }
    expect(t.facilitator.settled).toHaveLength(3);
    expect(t.machine.billedErrorCount(PAYER)).toBe(DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY - 4);
  });

  it("while the provider still fails after the cool-down, the payer gets one try per cool-down (one free error at most)", async () => {
    let now = Date.parse("2026-12-04T10:00:00Z");
    let runs = 0;
    const t = await machineWith({ price: () => PRICE, async handle() {
      runs++;
      return { status: 502, body: { error: "provider down" }, billed: true };
    } }, { now: () => now });
    for (let i = 0; i < DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY; i++) await paidCall(t.machine, { i });
    now += DEFAULT_BILLED_ERROR_COOL_DOWN_MS;
    await paidCall(t.machine, { probe: 1 });
    await paidCall(t.machine, { probe: 2 });
    await paidCall(t.machine, { probe: 3 });
    expect(runs).toBe(DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY + 1);
  });

  it("a charged call takes one billed error off", async () => {
    let fail = true;
    const t = await machineWith({ price: () => PRICE, async handle() {
      return fail ? { status: 504, body: { error: "slow" }, billed: true } : { status: 200, body: { ok: true } };
    } });
    await paidCall(t.machine, { a: 1 });
    await paidCall(t.machine, { a: 2 });
    expect(t.machine.billedErrorCount(PAYER)).toBe(2);
    fail = false;
    await paidCall(t.machine, { a: 3 });
    expect(t.machine.billedErrorCount(PAYER)).toBe(1);
  });

  it("an error whose work was not billed (a refusal before the provider) does not count", async () => {
    const t = await machineWith({ price: () => PRICE, async handle() {
      return { status: 429, body: { error: "rate limited upstream" }, billed: false };
    } });
    for (let i = 0; i < DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY + 2; i++) {
      const { sealed, response } = await paidCall(t.machine, { i });
      expect((await sealed.openResponse(new Uint8Array(await response.arrayBuffer()))).status).toBe(429);
    }
    expect(t.machine.billedErrorCount({ accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" })).toBe(0);
  });
});

describe("the request limit of a machine paid per call fits in its payment's window", () => {
  it("the shortest window is the Hedera SDK's default validity less its largest backdating", () => {
    expect(new TransferTransaction().transactionValidDuration * 1000 - 8_000).toBe(X402_MIN_PAYMENT_WINDOW_MS);
  });

  it("a call answered just at the limit, its payment signed with the shortest window and sent at once, still has the settlement margin", () => {
    // signed at 0, its body received after the paid upload: the limit runs out before the margin starts
    expect(7_000 + X402_PAID_CALL_LIMIT_MS + SETTLEMENT_MARGIN_MS).toBeLessThanOrEqual(X402_MIN_PAYMENT_WINDOW_MS);
    expect(X402_PAID_CALL_LIMIT_MS).toBe(90_000);
  });
});

describe("a prepaid call reaches the route's settled hook", () => {
  it("once, marked credit, with the transaction that bought the credit", async () => {
    const events: SettledPayment[] = [];
    let commits = 0;
    const use = (): PrepaidUse => ({
      payer: { accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" },
      amount: 50_000n,
      payment: "0.0.8001-1796900000-000000001",
      txId: "0.0.8001-1796900000-000000001",
      commit: () => void commits++,
      release() {},
    });
    const t = await machineWith({
      price: () => PRICE,
      prepaid: async (request) => (request.headers["x-credit-token"] === undefined ? null : { use: use() }),
      async handle() {
        return { status: 200, body: { ok: true } };
      },
      settled: (_request, event) => void events.push(event),
    });
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: {}, headers: { "x-credit-token": "t" } });
    const response = await post(t.machine, sealed.message);
    const inner = await sealed.openResponse(new Uint8Array(await response.arrayBuffer()));
    expect(inner.status).toBe(200);
    expect(commits).toBe(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(expect.objectContaining({ via: "credit", transaction: "0.0.8001-1796900000-000000001", amount: 50_000n }));
    expect(t.facilitator.settled).toHaveLength(0);
  });
});
