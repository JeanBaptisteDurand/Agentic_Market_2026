/**
 * Red team, second round, goal 2 (docs/security-review-2.md): the kit's answer cache (PR 70), the
 * single waiting retry and the 409 to other copies (PR 74), as the bridge's and skill_run's resend
 * of the same bytes use them (PR 72). Each attack runs on the machine's HTTP route, offline, with
 * the repository's stand-ins (mock facilitator, mock Hedera). The calls in flight are ordered by
 * waiting for their state (the work started, the retry waiting), never by a delay.
 */
import { serve } from "@hono/node-server";
import { connect, type AddressInfo, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ANSWER_CACHE_MAX_REPLAYS } from "../src/answerCache.ts";
import { type Machine, type SealedRoute } from "../src/machine.ts";
import { sealInnerRequest } from "../src/sealed.ts";
import { createTestMachine, payFor } from "../src/testing.ts";
import type { Price } from "../src/x402.ts";
import { waitUntil } from "./helpers.ts";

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
const PAYER = { accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" as const };

async function machineWith(route: SealedRoute, config: Parameters<typeof createTestMachine>[0] = {}) {
  const t = await createTestMachine({ role: "skill:demo", ...config, config: { skillVersion: "1.0.0", ...config.config } });
  machines.push(t.machine);
  t.machine.sealedRoute("/run", route);
  await t.boot();
  return t;
}

const post = async (machine: Machine, message: Uint8Array, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<Response> =>
  machine.app.request("/sealed/v1", { method: "POST", body: message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers }, ...(signal === undefined ? {} : { signal }) });

/** A route whose work waits for `release()`; `runs` counts the works started. */
function gatedRoute() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const state = { runs: 0 };
  const route: SealedRoute = {
    price: () => PRICE,
    async handle() {
      state.runs++;
      await gate;
      return { status: 200, body: { out: state.runs } };
    },
  };
  return { route, state, release: () => release() };
}

describe("goal 2, found: a retry that has gone does not keep a dropped call settling (W1)", () => {
  it("both the first call and its retry hung up: nothing is settled, the hang-up counts, and the next retry may wait again", async () => {
    const { route, state, release } = gatedRoute();
    const t = await machineWith(route);
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { both: "gone" } });
    const header = payFor(await post(t.machine, sealed.message)).header;
    const first = new AbortController();
    const call = post(t.machine, sealed.message, { "payment-signature": header }, first.signal).catch((error: unknown) => error);
    await waitUntil(() => state.runs === 1);
    first.abort(); // the client's line broke during the work
    const second = new AbortController();
    const retry = post(t.machine, sealed.message, {}, second.signal).catch((error: unknown) => error);
    await waitUntil(() => t.machine.retriesWaiting === 1);
    second.abort(); // and its resend gave up too (the local client hung up)
    const stillWaiting = t.machine.retriesWaiting;
    release();
    await Promise.all([call, retry]);
    // nobody is there to receive the answer: the payer is not charged for it (machine.ts, the caller-gone rule)
    expect(t.facilitator.settled).toHaveLength(0);
    expect(t.machine.unpaidCount(PAYER)).toBe(1);
    expect(t.machine.answersKept).toBe(0);
    // the retry that gave up stopped waiting at once: another resend of the bytes may wait again
    expect(stillWaiting).toBe(0);
  });

  it("over a real socket: the first call's and the retry's connections closed, nothing is settled", async () => {
    const { route, state, release } = gatedRoute();
    const t = await machineWith(route);
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { socket: "gone" } });
    const header = payFor(await post(t.machine, sealed.message)).header;
    // the requests as Node's server hands them to the machine: their signal is the server's view of the socket
    const received: Request[] = [];
    const server = serve({ fetch: (request: Request, env: unknown) => (received.push(request), t.machine.app.fetch(request, env)), hostname: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const open = (headers: string): Promise<Socket> =>
      new Promise((resolve) => {
        const socket: Socket = connect(port, "127.0.0.1", () => {
          socket.write(`POST /sealed/v1 HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/octet-stream\r\nContent-Length: ${sealed.message.length}\r\n${headers}\r\n`);
          socket.write(sealed.message);
          resolve(socket);
        });
        socket.on("error", () => {});
      });
    try {
      const first = await open(`payment-signature: ${header}\r\n`);
      await waitUntil(() => state.runs === 1);
      first.destroy();
      await waitUntil(() => received[0]?.signal.aborted === true);
      const retry = await open("");
      await waitUntil(() => t.machine.retriesWaiting === 1);
      retry.destroy();
      await waitUntil(() => t.machine.retriesWaiting === 0);
      release();
      await waitUntil(() => t.machine.unpaidCount(PAYER) === 1);
      expect(t.facilitator.settled).toHaveLength(0);
      expect(t.machine.answersKept).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("a retry that stays still makes the dropped call its own: settled once, answered (PR 74 kept)", async () => {
    const { route, state, release } = gatedRoute();
    const t = await machineWith(route);
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { one: "gone" } });
    const header = payFor(await post(t.machine, sealed.message)).header;
    const first = new AbortController();
    const call = post(t.machine, sealed.message, { "payment-signature": header }, first.signal).catch((error: unknown) => error);
    await waitUntil(() => state.runs === 1);
    first.abort();
    const retry = post(t.machine, sealed.message);
    await waitUntil(() => t.machine.retriesWaiting === 1);
    release();
    const [, again] = await Promise.all([call, retry]);
    expect(again.status).toBe(200);
    expect((await sealed.openResponse(new Uint8Array(await again.arrayBuffer()))).receipt).not.toBeNull();
    expect(t.facilitator.settled).toHaveLength(1);
    expect(t.machine.unpaidCount(PAYER)).toBe(0);
  });
});

describe("goal 2, found: one payment does not buy unlimited downloads of its answer (R1)", () => {
  it("a kept answer is served again a few times at most, then its bytes are refused as a replay", async () => {
    let runs = 0;
    const t = await machineWith({ price: () => PRICE, async handle() {
      runs++;
      return { status: 200, body: { big: "x".repeat(4096) } };
    } });
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { n: 1 } });
    const paid = await post(t.machine, sealed.message, { "payment-signature": payFor(await post(t.machine, sealed.message)).header });
    expect(paid.status).toBe(200);
    const first = new Uint8Array(await paid.arrayBuffer());
    // copies sent at once, as a reader that never finishes its downloads would send them
    const copies = await Promise.all(Array.from({ length: 12 }, () => post(t.machine, sealed.message)));
    const served = copies.filter((r) => r.status === 200);
    expect(served).toHaveLength(ANSWER_CACHE_MAX_REPLAYS);
    for (const r of served) expect(new Uint8Array(await r.arrayBuffer())).toEqual(first);
    for (const r of copies.filter((c) => c.status !== 200)) expect(await r.json()).toEqual({ error: "this sealed request was already served" });
    expect(t.machine.answersKept).toBe(0);
    expect(runs).toBe(1);
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("an honest client's one resend still gets its answer (and a second one, if that download breaks too)", async () => {
    expect(ANSWER_CACHE_MAX_REPLAYS).toBeGreaterThanOrEqual(2);
    const t = await machineWith({ price: () => PRICE, async handle() {
      return { status: 200, body: { ok: true } };
    } });
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { n: 2 } });
    await post(t.machine, sealed.message, { "payment-signature": payFor(await post(t.machine, sealed.message)).header });
    expect((await post(t.machine, sealed.message)).status).toBe(200);
    expect((await post(t.machine, sealed.message)).status).toBe(200);
    expect(t.facilitator.settled).toHaveLength(1);
  });
});

describe("goal 2, held: the cache, the waiter and the resend", () => {
  it("a retry carrying its own payment gets the first call's answer; its payment is never taken and stays usable", async () => {
    const { route, state, release } = gatedRoute();
    const t = await machineWith(route);
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { a: 1 } });
    const first = post(t.machine, sealed.message, { "payment-signature": payFor(await post(t.machine, sealed.message)).header });
    await waitUntil(() => state.runs === 1);
    // a second payment, built for another request, rides on the retry of the same bytes
    const other = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { b: 2 } });
    const secondPayment = payFor(await post(t.machine, other.message)).header;
    const retry = post(t.machine, sealed.message, { "payment-signature": secondPayment });
    await waitUntil(() => t.machine.retriesWaiting === 1);
    release();
    const [a, b] = await Promise.all([first, retry]);
    expect(new Uint8Array(await b.arrayBuffer())).toEqual(new Uint8Array(await a.arrayBuffer()));
    expect(t.facilitator.settled).toHaveLength(1);
    // the second payment was not spent by the retry: it pays its own request, once
    const own = await post(t.machine, other.message, { "payment-signature": secondPayment });
    expect(own.status).toBe(200);
    expect(state.runs).toBe(2);
    expect(t.facilitator.settled).toHaveLength(2);
  });

  it("a resend after the answer was forgotten is refused before any payment is read: a payment on it is never charged", async () => {
    let now = Date.now();
    const t = await machineWith({ price: () => PRICE, async handle() {
      return { status: 200, body: { ok: true } };
    } }, { now: () => now });
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { late: 1 } });
    const header = payFor(await post(t.machine, sealed.message)).header;
    expect((await post(t.machine, sealed.message, { "payment-signature": header })).status).toBe(200);
    now += 5 * 60_000 + 1;
    const late = await post(t.machine, sealed.message, { "payment-signature": header });
    expect(late.status).toBe(400);
    expect(late.headers.get("payment-required")).toBeNull();
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("an uncharged sealed answer (a refusal before the work) is not kept and not handed to a waiter", async () => {
    const t = await machineWith({ price: () => PRICE, async handle() {
      return { status: 200, body: { ok: true } };
    } }, { config: { unpaidPerPayerDaily: 1 } });
    // the payer is past its allowance of unpaid work: its paid call is refused inside the seal (429, no receipt)
    const first = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { warm: 1 } });
    const dropped = new AbortController();
    const header = payFor(await post(t.machine, first.message)).header;
    dropped.abort();
    await post(t.machine, first.message, { "payment-signature": header }, dropped.signal).catch(() => null);
    expect(t.machine.unpaidCount(PAYER)).toBe(1);
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { refused: 1 } });
    const answer = await post(t.machine, sealed.message, { "payment-signature": payFor(await post(t.machine, sealed.message)).header });
    expect(answer.status).toBe(200);
    const inner = await sealed.openResponse(new Uint8Array(await answer.arrayBuffer()));
    expect(inner.status).toBe(429);
    expect(inner.receipt).toBeNull();
    expect(t.machine.answersKept).toBe(0);
    expect((await post(t.machine, sealed.message)).status).toBe(400);
    expect(t.facilitator.settled).toHaveLength(0);
  });

  it("copies of another sender's bytes with a different ciphertext cannot be opened, so never reach the cache or the wait", async () => {
    const { route, state, release } = gatedRoute();
    const t = await machineWith(route);
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { victim: 1 } });
    const first = post(t.machine, sealed.message, { "payment-signature": payFor(await post(t.machine, sealed.message)).header });
    await waitUntil(() => state.runs === 1);
    const forged = sealed.message.slice();
    forged[forged.length - 1] = forged[forged.length - 1]! ^ 1; // same enc, another ciphertext
    expect((await post(t.machine, forged)).status).toBe(400);
    expect(t.machine.retriesWaiting).toBe(0);
    release();
    expect((await first).status).toBe(200);
    expect((await post(t.machine, forged)).status).toBe(400);
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("a waiter holds no slot and only one copy may wait: the machine's slots stay free for others", async () => {
    const { route, state, release } = gatedRoute();
    const t = await machineWith(route, { config: { maxConcurrentSealed: 1 } });
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { slots: 1 } });
    const header = payFor(await post(t.machine, sealed.message)).header;
    const first = post(t.machine, sealed.message, { "payment-signature": header });
    await waitUntil(() => state.runs === 1);
    // the one slot is the paid call's: a copy is refused busy before it is read
    expect((await post(t.machine, sealed.message)).status).toBe(503);
    expect(t.machine.retriesWaiting).toBe(0);
    release();
    expect((await first).status).toBe(200);
    expect(t.facilitator.settled).toHaveLength(1);
  });
});
