/**
 * The per-machine sealed body limit (`MachineConfig.maxSealedBytes`) and the post-settlement hook
 * of a sealed route (`SealedRoute.settled`).
 */
import { verifyReceipt } from "@am/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BodyTooSlowError, readBodyLimited } from "../src/body.ts";
import type { Machine, SealedRoute, SettledPayment } from "../src/machine.ts";
import { MAX_SEALED_BYTES, MAX_SEALED_BYTES_CEILING, openSealedRequest, sealInnerRequest } from "../src/sealed.ts";
import { createTestMachine, payFor } from "../src/testing.ts";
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

async function machineWith(role: string, route: SealedRoute, maxSealedBytes?: number) {
  const t = await createTestMachine({ role, config: { ...(role.startsWith("skill:") ? { skillVersion: "1.0.0" } : {}), ...(maxSealedBytes === undefined ? {} : { maxSealedBytes }) } });
  machines.push(t.machine);
  t.machine.sealedRoute("/run", route);
  await t.boot();
  return t;
}

const post = (machine: Machine, message: Uint8Array, headers: Record<string, string> = {}) =>
  machine.app.request("/sealed/v1", { method: "POST", body: message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers } });

/** A sealed `/run` whose body carries `bytes` of base64 (≈ what 3/4 of it in clips would be). */
async function bigRun(machine: Machine, bytes: number) {
  return sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body: { data: "A".repeat(bytes) } });
}

describe("the sealed body limit, per machine", () => {
  const sizes: number[] = [];
  const route: SealedRoute = {
    async handle(request) {
      sizes.push(JSON.stringify(request.body).length);
      return { status: 200, body: { ok: true } };
    },
  };

  it("lets a 20 MB sealed body through on a skill machine that declares 45 MB, and refuses it on the gateway's 1 MB", async () => {
    const skill = await machineWith("skill:video-cut", route, 45 * 1024 * 1024);
    expect(skill.machine.maxSealedBytes).toBe(45 * 1024 * 1024);
    const sealed = await bigRun(skill.machine, 20 * 1024 * 1024);
    expect(sealed.message.length).toBeGreaterThan(20 * 1024 * 1024);
    const served = await post(skill.machine, sealed.message);
    expect(served.status).toBe(200);
    expect((await sealed.openResponse(new Uint8Array(await served.arrayBuffer()))).body).toEqual({ ok: true });
    expect(sizes.at(-1)).toBeGreaterThan(20 * 1024 * 1024);

    const gateway = await machineWith("inference", route);
    expect(gateway.machine.maxSealedBytes).toBe(MAX_SEALED_BYTES);
    const refused = await post(gateway.machine, (await bigRun(gateway.machine, 20 * 1024 * 1024)).message);
    expect(refused.status).toBe(413);
    expect(sizes).toHaveLength(1);
  }, 30_000); // 20 MB through HPKE twice: slow on a loaded machine

  it("still reads the large limit as a stream: a chunked body without content-length stops near it", async () => {
    const limit = 4 * 1024 * 1024;
    const t = await machineWith("skill:video-cut", route, limit);
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= 100 * 1024 * 1024) return controller.close();
        pulled += chunk.length;
        controller.enqueue(chunk);
      },
    });
    const response = await t.machine.app.request("/sealed/v1", { method: "POST", body, headers: { "content-type": "application/octet-stream" }, duplex: "half" } as RequestInit);
    expect(response.status).toBe(413);
    expect(pulled).toBeLessThan(limit + 4 * chunk.length);
  });

  it("refuses a declared content-length over the limit without reading it", async () => {
    const t = await machineWith("skill:video-cut", route, 2 * 1024 * 1024);
    const response = await t.machine.app.request("/sealed/v1", { method: "POST", body: new Uint8Array(16), headers: { "content-type": "application/octet-stream", "content-length": String(3 * 1024 * 1024) } });
    expect(response.status).toBe(413);
  });

  it("refuses a limit under the default or over the ceiling at start", async () => {
    await expect(createTestMachine({ config: { maxSealedBytes: 1024 } })).rejects.toThrow(RangeError);
    await expect(createTestMachine({ config: { maxSealedBytes: MAX_SEALED_BYTES_CEILING + 1 } })).rejects.toThrow(RangeError);
    await expect(createTestMachine({ config: { maxSealedBytes: 1.5 } })).rejects.toThrow(RangeError);
  });

  it("the opener keeps 1 MB unless told otherwise", async () => {
    const t = await machineWith("inference", route);
    const sealed = await bigRun(t.machine, 2 * 1024 * 1024);
    await expect(openSealedRequest(t.machine.keys.hpke, sealed.message)).rejects.toThrow("too large");
    const opened = await openSealedRequest(t.machine.keys.hpke, sealed.message, { maxBytes: 4 * 1024 * 1024 });
    expect(opened.size).toBeGreaterThan(2 * 1024 * 1024);
    await expect(openSealedRequest(t.machine.keys.hpke, sealed.message, { maxBytes: MAX_SEALED_BYTES_CEILING * 2 })).rejects.toThrow(RangeError);
  });
});

describe("sealed requests held at once (a large limit's memory bound)", () => {
  it("answers 503 before reading a body past maxConcurrentSealed, and serves again once one ends", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // the route is entered only once its call holds a slot (counted before the body is read):
    // waiting for two entries is waiting for the two slots to be held, with no fixed delay
    let entered = 0;
    let bothEntered: () => void = () => undefined;
    const twoHeld = new Promise<void>((resolve) => {
      bothEntered = resolve;
    });
    const slow: SealedRoute = {
      async handle() {
        if (++entered === 2) bothEntered();
        await gate;
        return { status: 200, body: { ok: true } };
      },
    };
    const t = await createTestMachine({ role: "skill:video-cut", config: { skillVersion: "1.0.0", maxSealedBytes: 8 * 1024 * 1024, maxConcurrentSealed: 2 } });
    machines.push(t.machine);
    t.machine.sealedRoute("/run", slow);
    const calls = await Promise.all([1, 2, 3].map((n) => sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { n } })));
    const first = post(t.machine, calls[0]!.message);
    const second = post(t.machine, calls[1]!.message);
    await twoHeld;
    const third = await post(t.machine, calls[2]!.message);
    expect(third.status).toBe(503);
    expect(third.headers.get("retry-after")).toBe("5");
    release();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    // the refused message was never read nor served: it can be sent again
    expect((await post(t.machine, calls[2]!.message)).status).toBe(200);
  });
});

/**
 * A body that sends `first`, then nothing until `stop` is called (a sender who trickles).
 * `reading` resolves when the reader asks for more than `first`: the machine has started reading
 * the body, so it already holds its sealed slot (taken before the read).
 */
function trickle(first: Uint8Array) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let started: () => void = () => undefined;
  const reading = new Promise<void>((resolve) => {
    started = resolve;
  });
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      c.enqueue(first);
    },
    pull() {
      started();
    },
  });
  return { body, reading, stop: () => controller.close() };
}

describe("the least pace of a sealed body (a trickling sender cannot hold a slot)", () => {
  it("readBodyLimited cuts off a body slower than its pace, and reads a body at pace in full", async () => {
    const slow = trickle(new Uint8Array(10));
    const started = Date.now();
    // the trickler never sends more nor ends: without the pace this read would hang until the
    // test's own timeout, so the rejection itself proves the cut (no upper bound on the wall clock,
    // which a slow runner could miss); it never comes before the grace
    await expect(readBodyLimited(new Request("http://x/", { method: "POST", body: slow.body, duplex: "half" } as RequestInit), 1024, { graceMs: 50, minBytesPerSecond: 1000 })).rejects.toBeInstanceOf(BodyTooSlowError);
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    const fast = await readBodyLimited(new Request("http://x/", { method: "POST", body: new Uint8Array(500) }), 1024, { graceMs: 50, minBytesPerSecond: 1000 });
    expect(fast?.length).toBe(500);
    // no pace: no deadline (the gateway's plain bodies), the size limit still holds
    expect(await readBodyLimited(new Request("http://x/", { method: "POST", body: new Uint8Array(2000) }), 1024)).toBeNull();
  });

  it("a machine answers 408 to a trickling body and frees its slot for the next caller", async () => {
    // The pace's clock is the test's (fake timers): the trickler is cut only when the test moves
    // the clock past its grace, so the busy answer is checked while it holds the slot however slow
    // the runner (a real 400 ms grace was flaky in CI, then under load).
    const t = await createTestMachine({ role: "skill:video-cut", config: { skillVersion: "1.0.0", maxSealedBytes: 8 * 1024 * 1024, maxConcurrentSealed: 1, sealedBodyPace: { graceMs: 400, minBytesPerSecond: 1000 } } });
    machines.push(t.machine);
    t.machine.sealedRoute("/run", { async handle() { return { status: 200, body: { ok: true } }; } });
    const call = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { n: 1 } });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const slow = trickle(new Uint8Array(10));
      let ended = false;
      const held = Promise.resolve(t.machine.app.request("/sealed/v1", { method: "POST", body: slow.body, headers: { "content-type": "application/octet-stream" }, duplex: "half" } as RequestInit)).finally(() => (ended = true));
      await slow.reading;
      // while the trickler holds the only slot, the next caller is told the machine is busy
      expect((await post(t.machine, call.message)).status).toBe(503);
      // just before its due time (grace + 10 bytes at 1 000 B/s) it still holds the slot; then it is cut
      await vi.advanceTimersByTimeAsync(409);
      expect(ended).toBe(false);
      expect((await post(t.machine, call.message)).status).toBe(503);
      await vi.advanceTimersByTimeAsync(1);
      const cut = await held;
      expect(cut.status).toBe(408);
    } finally {
      vi.useRealTimers();
    }
    // its slot is free again: the same message is now read and served
    expect((await post(t.machine, call.message)).status).toBe(200);
  });

  it("refuses a pace that would never cut anyone off", async () => {
    await expect(createTestMachine({ role: "skill:video-cut", config: { skillVersion: "1.0.0", sealedBodyPace: { graceMs: 10, minBytesPerSecond: 0 } } })).rejects.toThrow(RangeError);
  });
});

describe("the post-settlement hook", () => {
  function hookedRoute(options: { status?: number; throws?: boolean; rejects?: boolean } = {}) {
    const events: Array<{ path: string; body: unknown; event: SettledPayment }> = [];
    const route: SealedRoute = {
      price: () => PRICE,
      async handle() {
        return { status: options.status ?? 200, body: { done: true } };
      },
      settled(request, event) {
        events.push({ path: request.path, body: request.body, event });
        if (options.throws) throw new Error("hook failed");
        if (options.rejects) return Promise.reject(new Error("hook failed later"));
      },
    };
    return { route, events };
  }

  async function paidCall(machine: Machine, body: unknown) {
    const sealed = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body });
    const required = await post(machine, sealed.message);
    expect(required.status).toBe(402);
    const { header } = payFor(required);
    const paid = await post(machine, sealed.message, { "payment-signature": header });
    return { paid, sealed, header };
  }

  it("fires once per settled payment, after the settlement, with the request, the payer, the amount, the transaction and the receipt", async () => {
    const { route, events } = hookedRoute();
    const t = await machineWith("skill:video-cut", route);
    const first = await paidCall(t.machine, { n: 1 });
    expect(first.paid.status).toBe(200);
    const inner = await first.sealed.openResponse(new Uint8Array(await first.paid.arrayBuffer()));
    expect(events).toHaveLength(1);
    const { event } = events[0]!;
    expect(events[0]).toMatchObject({ path: "/run", body: { n: 1 } });
    expect(event).toMatchObject({ amount: 50_000n, transaction: "0.0.7000-1796900001-000000042", payer: { accountId: "0.0.8001" } });
    expect(event.receipt).toEqual(inner.receipt);
    expect((await verifyReceipt(event.receipt, { expectedSigner: t.machine.keys.address })).ok).toBe(true);
    expect(t.facilitator.settled).toHaveLength(1);

    // a replay of the paid request gets the kept answer again (remains 3), never a second charge: the hook does not fire again
    const replay = await post(t.machine, first.sealed.message, { "payment-signature": first.header });
    expect((await first.sealed.openResponse(new Uint8Array(await replay.arrayBuffer()))).receipt).toEqual(inner.receipt);
    expect(events).toHaveLength(1);
    expect(t.facilitator.settled).toHaveLength(1);

    await paidCall(t.machine, { n: 2 });
    expect(events.map((e) => e.body)).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("does not fire for a refused or failed call, nor for a settlement that fails", async () => {
    const failed = hookedRoute({ status: 500 });
    const t = await machineWith("skill:video-cut", failed.route);
    const { paid, sealed } = await paidCall(t.machine, { n: 1 });
    expect((await sealed.openResponse(new Uint8Array(await paid.arrayBuffer()))).status).toBe(500);
    expect(failed.events).toHaveLength(0);

    const unsettled = hookedRoute();
    const u = await machineWith("skill:video-cut", unsettled.route);
    u.facilitator.failSettlement = true;
    const second = await paidCall(u.machine, { n: 1 });
    expect(second.paid.status).not.toBe(200);
    expect(unsettled.events).toHaveLength(0);
  });

  it("calls the unsettled hook once for a call that answered 200 but whose settlement failed, never for a failed run or a settled call", async () => {
    const seen: Array<{ body: unknown; reason: string }> = [];
    const withUnsettled = (status: number): SealedRoute => ({
      price: () => PRICE,
      async handle() {
        return { status, body: { done: true } };
      },
      unsettled(request, reason) {
        seen.push({ body: request.body, reason });
      },
    });
    const u = await machineWith("skill:video-cut", withUnsettled(200));
    u.facilitator.failSettlement = true;
    expect((await paidCall(u.machine, { n: 1 })).paid.status).not.toBe(200);
    expect(seen).toEqual([{ body: { n: 1 }, reason: "settlement-failed" }]);
    u.facilitator.failSettlement = false;
    expect((await paidCall(u.machine, { n: 2 })).paid.status).toBe(200);
    expect(seen).toHaveLength(1);

    const f = await machineWith("skill:video-cut", withUnsettled(500));
    await paidCall(f.machine, { n: 3 });
    expect(seen).toHaveLength(1);

    // a throwing hook never changes the answer
    const thrower: SealedRoute = { ...withUnsettled(200), unsettled: () => { throw new Error("hook failed"); } };
    const th = await machineWith("skill:video-cut", thrower);
    th.facilitator.failSettlement = true;
    const answer = await paidCall(th.machine, { n: 4 });
    expect(answer.paid.status).toBe(402);
  });

  it("settles nothing when the caller has gone during the call (its client gave up)", async () => {
    let release: () => void = () => undefined;
    const working = new Promise<void>((resolve) => {
      release = resolve;
    });
    const events: SettledPayment[] = [];
    const gone: string[] = [];
    // the caller gives up once the work has started (an event, not a fixed delay)
    let started: () => void = () => undefined;
    const inWork = new Promise<void>((resolve) => {
      started = resolve;
    });
    const route: SealedRoute = {
      price: () => PRICE,
      async handle() {
        started();
        await working;
        return { status: 200, body: { done: true } };
      },
      settled(_request, event) {
        events.push(event);
      },
      unsettled(_request, reason) {
        gone.push(reason);
      },
    };
    const t = await machineWith("skill:video-cut", route);
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { n: 1 } });
    const { header } = payFor(await post(t.machine, sealed.message));
    const caller = new AbortController();
    const pending = t.machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", "payment-signature": header }, signal: caller.signal });
    await inWork;
    caller.abort();
    release();
    expect((await pending).status).toBe(503);
    expect(t.facilitator.settled).toHaveLength(0);
    expect(events).toHaveLength(0);
    expect(gone).toEqual(["caller-gone"]);
    // the payment was released, not spent: the same signed payment pays a new call that stays
    const again = await post(t.machine, sealed.message, { "payment-signature": header });
    expect(again.status).toBe(200);
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("never changes the answer when the hook throws or rejects", async () => {
    for (const options of [{ throws: true }, { rejects: true }]) {
      const { route, events } = hookedRoute(options);
      const t = await machineWith("skill:video-cut", route);
      const { paid, sealed } = await paidCall(t.machine, { n: 1 });
      expect(paid.status).toBe(200);
      const inner = await sealed.openResponse(new Uint8Array(await paid.arrayBuffer()));
      expect(inner.status).toBe(200);
      expect(inner.receipt).not.toBeNull();
      expect(events).toHaveLength(1);
    }
  });
});
