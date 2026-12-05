/**
 * Red team goal 5 (docs/security-review.md): making the platform pay. The gateway pays its model
 * provider for every call it forwards, and charges the caller only after the work: a caller who
 * can make the charge fail after the work gets the provider's work for free, and empties the day's
 * provider budget (`PROVIDER_DAILY_BUDGET_USD`) for everyone.
 *
 * - U1: a caller with a credit pack hangs up while the provider answers. The kit gave the units
 *   back (the caller never pays for an answer it cannot get), so the same pack paid nothing for
 *   any number of forwarded calls. First fix: the hang-up counted as unpaid work (5 a day per
 *   payer). Since 5/12 (lane gwvc): a pack is paid in advance, so the hang-up spends its units as
 *   if the caller had stayed, and never counts as unpaid; 5 hang-ups on a shared payer's pack (the
 *   site's free chat) no longer stop that payer for the day.
 * - U2: a payer whose balance holds ONE call signs 20 payments at once. The facilitator's
 *   `/verify` checks the balance of each one alone (as `@x402/hedera`'s preflight does), so all
 *   20 are forwarded; only the first settles.
 * - U3: a payer moves its USDC away between `/verify` and `/settle`, call after call.
 *
 * Stop at proof: every test counts the provider calls and the payments; no answer is read.
 */
import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { connect, type Socket } from "node:net";
import type { Machine } from "@am/enclave-kit";
import { sealInnerRequest } from "@am/enclave-kit";
import { payFor } from "@am/enclave-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { createTestGateway, stopAll, type TestGateway } from "./helpers.ts";

type Facilitator = TestGateway["facilitator"];
type PaymentPayload = Parameters<Facilitator["verify"]>[0];
type PaymentRequirements = Parameters<Facilitator["verify"]>[1];
type VerifyResponse = Awaited<ReturnType<Facilitator["verify"]>>;
type SettleResponse = Awaited<ReturnType<Facilitator["settle"]>>;

const machines: Machine[] = [];
afterEach(() => stopAll(machines));

/**
 * The tests below make 20 to 30 sealed calls each (seal, open, sign, settle): CPU work that took
 * more than the 5 s default under a heavy load (load average 228 on 10 cores, 4/12). The limit
 * bounds that work; no test here waits for a delay.
 */
const MANY_CALLS_TIMEOUT_MS = 30_000;

const FLASH = "deepseek/deepseek-v4.1-flash-1017";
const chat = (text: string) => ({ model: FLASH, messages: [{ role: "user", content: text }] });

async function bootedGateway(): Promise<TestGateway> {
  const g = await createTestGateway();
  machines.push(g.machine);
  await g.boot();
  return g;
}

const buyPack = (g: TestGateway) => buyPackAs(g, "0.0.8001");

async function buyPackAs(g: TestGateway, payer: string) {
  const ask = (headers: Record<string, string> = {}) =>
    g.machine.app.request("/v1/credits", { method: "POST", body: JSON.stringify({ model: FLASH }), headers: { "content-type": "application/json", ...headers } });
  const paid = await ask({ "payment-signature": payFor(await ask(), { payer }).header });
  expect(paid.status).toBe(200);
  return (await paid.json()) as { token: string };
}

/** A usual provider answer (what the fake provider gives), after `before()` ran. */
function answerAfter(before: () => void) {
  let n = 0;
  return () => {
    before();
    n++;
    const body = { id: `chatcmpl-${n}`, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Hi" }, finish_reason: "stop" }], usage: { prompt_tokens: 20_000, completion_tokens: 1_000 } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", "x-receipt-id": `rcpt-${n}` } });
  };
}

/** One sealed call through the front door, its client able to hang up (`signal`). */
async function sealedCall(g: TestGateway, text: string, options: { headers?: Record<string, string>; payment?: string; signal?: AbortSignal }) {
  const sealed = await sealInnerRequest(g.machine.keys.hpke.publicKey, { path: "/v1/chat/completions", body: chat(text), headers: options.headers ?? {} });
  const request = new Request("http://gateway.test/sealed/v1", {
    method: "POST",
    body: sealed.message as Uint8Array<ArrayBuffer>,
    headers: { "content-type": "application/octet-stream", "content-length": String(sealed.message.length), ...(options.payment ? { "payment-signature": options.payment } : {}) },
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const outer = await g.front.fetch(request);
  const inner = outer.status === 200 ? await sealed.openResponse(new Uint8Array(await outer.arrayBuffer())) : null;
  return { outer, inner };
}

/**
 * The facilitator as `@x402/hedera` 2.33.0 behaves: `/verify` checks the payer's balance against
 * this one payment (its preflight reads the balance, it holds nothing), `/settle` moves the money or
 * fails when the balance no longer covers it.
 */
function balancesOn(g: TestGateway, balances: Map<string, bigint>) {
  const settledOk: string[] = [];
  const payerOf = (payload: PaymentPayload) => {
    const p = payload.payload as { payer?: unknown };
    return typeof p.payer === "string" ? p.payer : "0.0.8001";
  };
  let seconds = 1_796_950_000;
  g.facilitator.verify = async (payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse> => {
    const payer = payerOf(payload);
    if ((balances.get(payer) ?? 0n) < BigInt(requirements.amount)) return { isValid: false, invalidReason: "invalid_exact_hedera_payload_preflight_failed", payer };
    return { isValid: true, payer };
  };
  g.facilitator.settle = async (payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse> => {
    const payer = payerOf(payload);
    const balance = balances.get(payer) ?? 0n;
    const amount = BigInt(requirements.amount);
    if (balance < amount) return { success: false, errorReason: "insufficient_token_balance", transaction: "", network: requirements.network, payer };
    balances.set(payer, balance - amount);
    seconds += 1;
    const transaction = `0.0.7000@${seconds}.000000042`;
    settledOk.push(transaction);
    return { success: true, transaction, network: requirements.network, payer };
  };
  return settledOk;
}

describe("red team goal 5: the provider's work, unpaid", () => {
  it("U1: a credit holder who hangs up during each answer pays for each one from its pack, and is never stopped for unpaid work", async () => {
    const g = await bootedGateway();
    const pack = await buyPack(g);
    const id = pack.token.split(".")[0]!;
    const packId = JSON.parse(Buffer.from(id, "base64url").toString("utf8")).id as string;
    let hangUp: () => void = () => undefined;
    g.provider.respond = answerAfter(() => hangUp());
    const attempts = 30;
    const outer: number[] = [];
    for (let i = 0; i < attempts; i++) {
      const caller = new AbortController();
      hangUp = () => caller.abort();
      const call = await sealedCall(g, `question ${i}`, { headers: { "x-credit-token": pack.token }, signal: caller.signal }).catch(() => null);
      outer.push(call?.outer.status ?? 0);
    }
    const payer = { accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" as const };
    // Before any fix: 30 forwarded, 10 units left (nothing ever taken), one pack of 0.15 USDC paid in all.
    // First fix: 5 forwarded, 10 units left, then the payer refused until 00:00 UTC (429 "unpaid today").
    // Now: the pack's 10 units pay for 10 forwarded calls; the 11th has no unit left and is asked to pay (402).
    expect(g.provider.calls.length).toBe(10);
    expect(g.credits.remaining(packId)).toBe(0);
    expect(outer.slice(10).every((status) => status === 402)).toBe(true);
    expect(g.machine.unpaidCount(payer)).toBe(0);
    // the same payer, with a new pack, is served at once: nothing stops it for the day
    g.provider.respond = null;
    const fresh = await buyPack(g);
    const served = await sealedCall(g, "and now?", { headers: { "x-credit-token": fresh.token } });
    expect(served.inner).toMatchObject({ status: 200 });
    expect(served.inner!.receipt).not.toBeNull();
    expect(g.provider.calls.length).toBe(11);
  }, MANY_CALLS_TIMEOUT_MS);

  it("airelay point 7: hang-ups by anyone holding a shared payer's credits never stop that payer for the day", async () => {
    const g = await bootedGateway();
    const pack = await buyPack(g);
    let hangUp: () => void = () => undefined;
    g.provider.respond = answerAfter(() => hangUp());
    // more hang-ups than the payer's daily allowance of unpaid work
    const hangUps = g.machine.unpaidAllowance + 1;
    for (let i = 0; i < hangUps; i++) {
      const caller = new AbortController();
      hangUp = () => caller.abort();
      await sealedCall(g, `visitor ${i}`, { headers: { "x-credit-token": pack.token }, signal: caller.signal }).catch(() => null);
    }
    expect(g.machine.unpaidCount({ accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" })).toBe(0);
    // Before the fix: inner 429 "unpaid today" until 00:00 UTC for every visitor of the chat.
    g.provider.respond = null;
    const visitor = await sealedCall(g, "hello", { headers: { "x-credit-token": pack.token } });
    expect(visitor.inner).toMatchObject({ status: 200 });
    expect(visitor.inner!.receipt).not.toBeNull();
    const fields = JSON.parse(Buffer.from(pack.token.split(".")[0]!, "base64url").toString("utf8")) as { id: string };
    expect(g.credits.remaining(fields.id)).toBe(10 - hangUps - 1);
  }, MANY_CALLS_TIMEOUT_MS);

  it("U1 on the wire: a client that closes its socket while the provider answers spends its unit, and does not count as unpaid work", async () => {
    const g = await bootedGateway();
    const pack = await buyPack(g);
    const fields = JSON.parse(Buffer.from(pack.token.split(".")[0]!, "base64url").toString("utf8")) as { id: string };
    // the requests as the server hands them to the gateway: their signal is the server's view of the socket
    const received: Request[] = [];
    // and the gateway's answers, to wait for the end of the call (its unit is reserved, not spent, while it runs)
    const answered: Promise<unknown>[] = [];
    const server = serve({
      fetch: (request: Request, env: unknown) => {
        received.push(request);
        const answer = Promise.resolve(g.front.fetch(request, env));
        answered.push(answer.catch(() => null));
        return answer;
      },
      hostname: "127.0.0.1",
      port: 0,
    });
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      let socket: Socket | null = null;
      // the caller hangs up as soon as its request reached the provider
      g.provider.hold = true;
      const sealed = await sealInnerRequest(g.machine.keys.hpke.publicKey, { path: "/v1/chat/completions", body: chat("hi"), headers: { "x-credit-token": pack.token } });
      const closed = new Promise<void>((resolve) => {
        socket = connect(port, "127.0.0.1", () => {
          socket!.write(`POST /sealed/v1 HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/octet-stream\r\nContent-Length: ${sealed.message.length}\r\n\r\n`);
          socket!.write(sealed.message);
        });
        socket.on("close", () => resolve());
        socket.on("error", () => undefined);
      });
      while (g.provider.calls.length === 0) await new Promise((r) => setTimeout(r, 5));
      (socket as Socket | null)?.destroy();
      await closed;
      // the provider answers only once the server has seen the hang-up (not after a delay a slow runner may not keep)
      while (!received[0]?.signal.aborted) await new Promise((r) => setTimeout(r, 2));
      g.provider.release();
      await answered[0];
      expect(g.provider.calls).toHaveLength(1);
      // Before the fix: 10 units left (given back) and 1 unpaid call counted against the payer.
      expect(g.credits.remaining(fields.id)).toBe(9);
      expect(g.machine.unpaidCount({ accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" })).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, MANY_CALLS_TIMEOUT_MS);

  it("U2: one call's balance, 20 payments signed at once: the provider works 20 times, one is paid", async () => {
    const g = await bootedGateway();
    const balances = new Map([["0.0.8001", 15_000n]]);
    const settled = balancesOn(g, balances);
    const required = (await sealedCall(g, "price?", {})).outer;
    expect(required.status).toBe(402);
    g.provider.hold = true;
    let answered = 0;
    const calls = Array.from({ length: 20 }, (_, i) => sealedCall(g, `q${i}`, { payment: payFor(required).header }).finally(() => answered++));
    // every call has either reached the provider (held there) or been answered: only then is the
    // first one let go (a call still on its way could otherwise take the payer's freed slot)
    while (g.provider.calls.length + answered < 20) await new Promise((r) => setTimeout(r, 2));
    g.provider.release();
    const done = await Promise.all(calls);
    expect(settled).toHaveLength(1);
    expect(done.filter((d) => d.inner?.status === 200)).toHaveLength(1);
    // Before the fix: 20 forwarded. After: one x402 payment of a payer in flight at a time.
    expect(g.provider.calls.length).toBe(1);
  }, MANY_CALLS_TIMEOUT_MS);

  it("U3: a payer who empties its account between /verify and /settle, call after call, is cut off", async () => {
    const g = await bootedGateway();
    const balances = new Map([["0.0.8001", 15_000n]]);
    const settled = balancesOn(g, balances);
    const required = (await sealedCall(g, "price?", {})).outer;
    // the payer's own transfer out lands while the provider answers; it comes back before the next call
    g.provider.respond = answerAfter(() => balances.set("0.0.8001", 0n));
    const answers: number[] = [];
    for (let i = 0; i < 20; i++) {
      balances.set("0.0.8001", 15_000n);
      const { outer, inner } = await sealedCall(g, `q${i}`, { payment: payFor(required).header });
      answers.push(inner?.status ?? outer.status);
    }
    expect(settled).toHaveLength(0);
    // each call: the work, then a 402 (the settlement failed); past the allowance, an inner 429 before any work
    expect(answers.every((status) => status === 402 || status === 429)).toBe(true);
    // Before the fix: 20 forwarded, none paid.
    expect(g.provider.calls.length).toBeLessThanOrEqual(g.machine.unpaidAllowance);
  }, MANY_CALLS_TIMEOUT_MS);
});
