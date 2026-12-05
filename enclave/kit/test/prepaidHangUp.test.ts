/**
 * A caller who hangs up on a prepaid call (5/12, lane gwvc; airelay journal, point 7).
 *
 * The site's free chat relays every visitor's question on ONE demo payer's credit packs. Before
 * this fix, a visitor who hung up after the work counted as "unpaid work" against that payer, as
 * an x402 caller does; 5 of them (anyone holding one of its credits) stopped the shared payer, and
 * so the chat for everyone, until 00:00 UTC. A pack is paid in advance: nothing goes unpaid.
 *
 * - A prepaid payment marked `chargedWhenCallerGone` (the gateway's packs) is charged as if the
 *   caller had stayed: the unit committed, the receipt signed, the `settled` hook run; the payer's
 *   unpaid count does not move, so any number of such hang-ups never stops the payer.
 * - A prepaid payment without the mark (the skill machines' one-call credits) keeps the old rule:
 *   given back, counted as unpaid.
 * - The per-call x402 case is unchanged: a hang-up leaves the work unpaid and counts.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { Machine, PrepaidUse, SealedRoute, SettledPayment, UnsettledReason } from "../src/machine.ts";
import { sealInnerRequest } from "../src/sealed.ts";
import { createTestMachine, payFor } from "../src/testing.ts";
import type { Price } from "../src/x402.ts";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

const PRICE: Price = {
  amount: 50_000n,
  resource: "https://machine.example/sealed/v1",
  description: "one call",
  discovery: { input: { v: 1, method: "POST", path: "/run", body: {} }, inputSchema: { type: "object" } },
};

const PAYER = { accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" as const };

/** A route whose work waits for the test's go, a prepaid payment that counts its commits and releases. */
function prepaidRoute(chargedWhenCallerGone: boolean | undefined) {
  const book = { commits: 0, releases: 0 };
  const settled: SettledPayment[] = [];
  const unsettled: UnsettledReason[] = [];
  let started: () => void = () => undefined;
  let go: () => void = () => undefined;
  const reset = () => {
    const inWork = new Promise<void>((resolve) => (started = resolve));
    const gate = new Promise<void>((resolve) => (go = resolve));
    return { inWork, gate };
  };
  let round = reset();
  const use = (): PrepaidUse => ({
    payer: PAYER,
    amount: 15_000n,
    payment: "credit:0123456789abcdef0123456789abcdef-1u",
    txId: "0.0.8001-1796900000-000000001",
    commit: () => void book.commits++,
    release: () => void book.releases++,
    ...(chargedWhenCallerGone === undefined ? {} : { chargedWhenCallerGone }),
  });
  const route: SealedRoute = {
    price: () => PRICE,
    prepaid: async (request) => (request.headers["x-credit-token"] === undefined ? null : { use: use() }),
    async handle() {
      const gate = round.gate;
      started();
      await gate;
      return { status: 200, body: { answer: "done" } };
    },
    settled: (_request, event) => void settled.push(event),
    unsettled: (_request, reason) => void unsettled.push(reason),
  };
  return {
    route,
    book,
    settled,
    unsettled,
    /** The next call: resolves once its work started; `finish()` lets the work answer. */
    next() {
      round = reset();
      return { inWork: round.inWork, finish: () => go() };
    },
  };
}

async function machineWith(route: SealedRoute) {
  const t = await createTestMachine({ role: "skill:demo", config: { skillVersion: "1.0.0" } });
  machines.push(t.machine);
  t.machine.sealedRoute("/run", route);
  await t.boot();
  return t;
}

const post = (machine: Machine, message: Uint8Array, headers: Record<string, string> = {}, signal?: AbortSignal) =>
  machine.app.request("/sealed/v1", { method: "POST", body: message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers }, ...(signal === undefined ? {} : { signal }) });

/** One prepaid call whose caller hangs up once the work started, before the answer. */
async function hangUpOnce(machine: Machine, r: ReturnType<typeof prepaidRoute>, n: number): Promise<Response> {
  const sealed = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body: { n }, headers: { "x-credit-token": "t" } });
  const caller = new AbortController();
  const { inWork, finish } = r.next();
  const pending = post(machine, sealed.message, {}, caller.signal);
  // a call refused before any work (429 "unpaid today", before the fix) answers without starting
  await Promise.race([inWork, pending]);
  caller.abort();
  finish();
  return pending;
}

describe("a caller who hangs up on a prepaid call", () => {
  it("a pack (chargedWhenCallerGone): charged as if it had stayed, and never counted as unpaid, however many times", async () => {
    const r = prepaidRoute(true);
    const t = await machineWith(r.route);
    const hangUps = t.machine.unpaidAllowance + 3;
    for (let i = 0; i < hangUps; i++) await hangUpOnce(t.machine, r, i);
    // Before the fix: 0 commits, 8 releases, the payer's count at 5 and every call past the 5th
    // refused (429 "unpaid today") before any work.
    expect(r.book).toEqual({ commits: hangUps, releases: 0 });
    expect(t.machine.unpaidCount(PAYER)).toBe(0);
    expect(r.settled).toHaveLength(hangUps);
    expect(r.settled.every((e) => e.via === "credit" && e.receipt !== null)).toBe(true);
    expect(r.unsettled).toEqual([]);
    expect(t.facilitator.settled).toHaveLength(0);

    // the shared payer's next caller, who stays, is served with its receipt
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { stays: true }, headers: { "x-credit-token": "t" } });
    const { finish } = r.next();
    finish();
    const inner = await sealed.openResponse(new Uint8Array(await (await post(t.machine, sealed.message)).arrayBuffer()));
    expect(inner.status).toBe(200);
    expect(inner.receipt).not.toBeNull();
    expect(r.book.commits).toBe(hangUps + 1);
  });

  it("the answer of a charged hang-up is kept: the same sealed bytes sent again get it, charged once", async () => {
    const r = prepaidRoute(true);
    const t = await machineWith(r.route);
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { lost: true }, headers: { "x-credit-token": "t" } });
    const caller = new AbortController();
    const { inWork, finish } = r.next();
    const pending = post(t.machine, sealed.message, {}, caller.signal);
    await inWork;
    caller.abort();
    finish();
    await pending;
    expect(r.book.commits).toBe(1);
    const again = await post(t.machine, sealed.message);
    expect(again.status).toBe(200);
    const inner = await sealed.openResponse(new Uint8Array(await again.arrayBuffer()));
    expect(inner).toMatchObject({ status: 200, body: { answer: "done" } });
    expect(inner.receipt).not.toBeNull();
    expect(r.book.commits).toBe(1);
  });

  it("a prepaid payment without the mark (a skill's one-call credit) keeps the old rule: given back, counted as unpaid", async () => {
    const r = prepaidRoute(undefined);
    const t = await machineWith(r.route);
    const response = await hangUpOnce(t.machine, r, 1);
    expect(response.status).toBe(503);
    expect(r.book).toEqual({ commits: 0, releases: 1 });
    expect(t.machine.unpaidCount(PAYER)).toBe(1);
    expect(r.settled).toEqual([]);
    expect(r.unsettled).toEqual(["caller-gone"]);
  });

  it("the per-call x402 case is unchanged: nothing settled, the hang-up counts as unpaid work", async () => {
    const r = prepaidRoute(true);
    const t = await machineWith(r.route);
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { x402: true } });
    const required = await post(t.machine, sealed.message);
    expect(required.status).toBe(402);
    const caller = new AbortController();
    const { inWork, finish } = r.next();
    const pending = post(t.machine, sealed.message, { "payment-signature": payFor(required).header }, caller.signal);
    await inWork;
    caller.abort();
    finish();
    expect((await pending).status).toBe(503);
    expect(t.facilitator.settled).toHaveLength(0);
    expect(t.machine.unpaidCount(PAYER)).toBe(1);
    expect(r.unsettled).toEqual(["caller-gone"]);
  });
});
