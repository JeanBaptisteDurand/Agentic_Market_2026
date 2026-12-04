/**
 * The private AI gateway under load (docs/load.md § 1 and § 2): bursts of unpaid and paid sealed
 * calls, the provider's daily budget raced by concurrent calls, 12 MB bodies many at once, a
 * declared size over the limit, slow senders (headers and bodies), and callers that hang up
 * mid-answer. The gateway is the one `main.ts` serves (front door, `GATEWAY_MACHINE_LIMITS`).
 */
import { AI_SEALED_MAX_BYTES } from "@am/sdk";
import { sealInnerRequest } from "@am/enclave-kit";
import { payFor } from "@am/enclave-kit/testing";
import { estimateCallMicroUsd, findModel, GATEWAY_LARGE_CALLS } from "@am/gateway";
import { afterEach, describe, expect, it } from "vitest";
import { FLASH, gatewayWorld, payerAccount, sealedCaller, type GatewayWorld } from "../src/gatewayWorld.ts";
import { startGatewayChild } from "../src/gatewayProcess.ts";
import { burst, countOf, fetchOutcome, summary } from "../src/harness.ts";
import { BURST_MS, LOAD, record } from "../src/report.ts";
import { slowloris, trickle } from "../src/sockets.ts";

/** The large calls held at once (`GATEWAY_LARGE_CALLS.maxConcurrent`, 8). */
const POOL = GATEWAY_LARGE_CALLS.maxConcurrent;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const chat = (text: string) => ({ model: FLASH, messages: [{ role: "user", content: text }] });
const worlds: GatewayWorld[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close();
});
async function world(options: Parameters<typeof gatewayWorld>[0] = {}): Promise<GatewayWorld> {
  const w = await gatewayWorld(options);
  worlds.push(w);
  return w;
}

describe.skipIf(!LOAD)("the AI gateway under load", () => {
  it("unpaid sealed calls: 200 clients for a minute all get their 402, nothing forwarded", async () => {
    const w = await world();
    // one sealed message per client, sent again and again (a 402 gives the message back: x402 retries the same bytes)
    const messages = await Promise.all(Array.from({ length: 200 }, (_, i) => sealInnerRequest(w.machine.keys.hpke.publicKey, { path: "/v1/chat/completions", body: chat(`hello ${i}`) })));
    const result = await burst({
      clients: 200,
      durationMs: BURST_MS,
      send: (i) => fetchOutcome(`${w.origin}/sealed/v1`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: messages[i]!.message }),
    });
    record("gateway.unpaid", { ...result, providerCalls: w.provider.calls }, summary("gateway, unpaid sealed calls", result));
    expect(countOf(result, 402)).toBe(result.requests);
    expect(w.provider.calls).toBe(0);
    expect(w.facilitator.settled).toHaveLength(0);
  });

  it("paid calls from 200 payers race the provider's daily budget: never passed, a refused call is never charged", async () => {
    const model = findModel(FLASH)!;
    // the estimate of one small call (its sealed size is about 400 bytes)
    const estimate = estimateCallMicroUsd(model, 1_000);
    const w = await world({ payers: 200, providerDelayMs: 50, budgetMicroUsd: estimate * 60n });
    let worst = 0n;
    const sampler = setInterval(() => {
      const s = w.budget.state();
      if (s.spentMicroUsd + s.heldMicroUsd > worst) worst = s.spentMicroUsd + s.heldMicroUsd;
    }, 2);
    const inner: Record<string, number> = {};
    let receipts = 0;
    const result = await burst({
      clients: 200,
      durationMs: Math.min(BURST_MS, 30_000),
      async send(i, n) {
        const r = await w.call({ payer: i, body: chat(`question ${i}.${n}`) });
        if (r.inner !== null) inner[r.inner] = (inner[r.inner] ?? 0) + 1;
        if (r.receipt) receipts++;
        return { status: r.inner ?? r.outer };
      },
    });
    clearInterval(sampler);
    const state = w.budget.state();
    record("gateway.paid-budget", { ...result, budget: { daily: state.dailyMicroUsd, spent: state.spentMicroUsd, worstSpentPlusHeld: worst, estimate }, inner, receipts, settled: w.facilitator.settled.length, providerCalls: w.provider.calls }, summary("gateway, paid calls racing the provider budget", result));
    expect(worst).toBeLessThanOrEqual(state.dailyMicroUsd);
    expect(state.spentMicroUsd).toBeLessThanOrEqual(state.dailyMicroUsd);
    // every settled payment is an answered call with its receipt; every refusal went unpaid
    expect(w.facilitator.settled).toHaveLength(receipts);
    expect(receipts).toBe(inner["200"] ?? 0);
    expect(w.provider.calls).toBe(receipts);
    expect(result.errors).toEqual({});
  });

  it("12 MB bodies, 24 senders at once: the large-call pool holds 8, the rest are refused before their body is read, memory stays bounded", async () => {
    // The gateway in its own process: its memory is measured without the clients' 24 copies of 12 MB.
    const child = await startGatewayChild({ payers: 9 });
    try {
      const call = sealedCaller(child.origin, child.hpkePublicKey);
      const big = "x".repeat(AI_SEALED_MAX_BYTES - 200_000);
      const messages = await Promise.all(Array.from({ length: 24 }, (_, i) => sealInnerRequest(child.hpkePublicKey, { path: "/v1/chat/completions", body: chat(`${i}${big}`) })));
      const sizeMb = Math.round(messages[0]!.message.length / 100_000) / 10;
      const before = await child.command("gc");
      const unpaid = await burst({
        clients: 24,
        durationMs: Math.min(BURST_MS, 30_000),
        send: (i) => fetchOutcome(`${child.origin}/sealed/v1`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: messages[i]!.message }),
      });
      const duringUnpaid = await child.command("stats");
      const afterUnpaid = await child.command("gc");
      record("gateway.large-unpaid", { ...unpaid, sizeMb, server: { before: before.memory, peakRssMb: duringUnpaid.peakRssMb, after: afterUnpaid.memory, largeHeld: afterUnpaid.largeHeld } }, summary(`gateway, ${sizeMb} MB sealed bodies, 24 senders (client side)`, unpaid));
      expect(countOf(unpaid, 402) + countOf(unpaid, 503)).toBe(unpaid.requests);
      expect(afterUnpaid.largeHeld).toBe(0);

      // paid and held by the model: 8 large calls in the pool (GATEWAY_LARGE_CALLS), the 9th refused at the door,
      // a small call still served
      await child.command("hold");
      // one payer each: the gateway serves one verified x402 payment per payer at once (red team U2)
      const held = Array.from({ length: POOL }, (_, i) => call({ payer: i, body: chat(`${i}held${big}`) }));
      let stats = await child.command("stats");
      for (let k = 0; k < 400 && (stats.largeHeld < POOL || stats.providerCalls < POOL); k++) {
        await sleep(25);
        stats = await child.command("stats");
      }
      const door = await fetch(`${child.origin}/sealed/v1`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: messages[0]!.message });
      await door.arrayBuffer();
      const small = call({ payer: POOL, body: chat("small, while the pool is full") });
      for (let k = 0; k < 200 && stats.providerCalls < POOL + 1; k++) {
        await sleep(25);
        stats = await child.command("stats");
      }
      const whileHeld = stats;
      await child.command("release");
      const outcomes = await Promise.all(held);
      const smallOutcome = await small;
      const after = await child.command("gc");
      record("gateway.large-held", { heldNow: whileHeld.largeHeld, providerCallsWhileHeld: whileHeld.providerCalls, door: door.status, small: smallOutcome, outcomes: outcomes.map((o) => o.inner ?? o.outer), server: { rssWhileHeldMb: whileHeld.memory.rssMb, peakRssMb: whileHeld.peakRssMb, heapWhileHeldMb: whileHeld.memory.heapUsedMb, externalWhileHeldMb: whileHeld.memory.externalMb, after: after.memory } });
      expect(whileHeld.largeHeld).toBe(POOL);
      expect(door.status).toBe(503);
      expect(whileHeld.providerCalls).toBe(POOL + 1);
      expect(smallOutcome.inner).toBe(200);
      expect(outcomes.filter((o) => o.inner === 200)).toHaveLength(POOL);
      // the tdx.small has 2 GB, shared with the kit's other work and dstack: the gateway under its
      // worst legal load keeps room (12 held calls measured 1.2 to 1.5 GB on the laptop, hence the
      // pool of 8: 0.86 to 1.00 GB; docs/load.md § 2)
      expect(Math.max(duringUnpaid.peakRssMb, whileHeld.peakRssMb)).toBeLessThan(1_400);
      expect(after.memory.heapUsedMb).toBeLessThan(before.memory.heapUsedMb + 50);
    } finally {
      await child.stop();
    }
  });

  it("a declared size over the limit is refused before its body is read; a chunked one stops at the limit", async () => {
    const w = await world();
    const declared = await trickle(w.origin, { path: "/sealed/v1", declaredLength: 13_000_000, totalBytes: 13_000_000, chunkBytes: 65_536, everyMs: 20, timeoutMs: 30_000 });
    const chunked = await trickle(w.origin, { path: "/sealed/v1", declaredLength: null, totalBytes: 14_000_000, chunkBytes: 262_144, everyMs: 1, timeoutMs: 30_000 });
    record("gateway.oversize", { declared: { status: declared.status, ms: declared.ms, bodyBytesWritten: declared.bodyBytesWritten }, chunked: { status: chunked.status, ms: chunked.ms, bodyBytesWritten: chunked.bodyBytesWritten } });
    expect(declared.status).toBe(413);
    expect(declared.bodyBytesWritten).toBeLessThan(1_000_000);
    // past the limit the machine stops reading and answers 413; a client still pushing gets a reset
    expect([413, null]).toContain(chunked.status);
    expect(chunked.bodyBytesWritten).toBeLessThan(AI_SEALED_MAX_BYTES + 2_000_000);
  });

  it("slow senders: trickled bodies are cut at the least pace and never block the calls of 1 MB or less; 1 000 slowloris connections do not stop the service", async () => {
    const w = await world({ payers: 50 });
    const started = performance.now();
    const trickles = Array.from({ length: 14 }, () => trickle(w.origin, { path: "/sealed/v1", declaredLength: 2_000_000, totalBytes: 2_000_000, chunkBytes: 1024, everyMs: 50, timeoutMs: 60_000 }));
    await sleep(500);
    const during = await burst({
      clients: 50,
      durationMs: 8_000,
      async send(i, n) {
        const r = await w.call({ payer: i, body: chat(`small ${i}.${n}`) });
        return { status: r.inner ?? r.outer };
      },
    });
    const cut = await Promise.all(trickles);
    record("gateway.slow-bodies", { trickled: cut.map((c) => ({ status: c.status, ms: c.ms, bytes: c.bodyBytesWritten })), during: summary("small paid calls while 14 bodies trickle", during) }, summary("gateway, small paid calls during 14 trickled 2 MB bodies", during));
    expect(cut.every((c) => c.status === 408 || c.status === 503)).toBe(true);
    expect(cut.filter((c) => c.status === 408).length).toBe(POOL);
    expect(Math.max(...cut.map((c) => c.ms))).toBeLessThan(20_000);
    expect(countOf(during, 200)).toBe(during.requests);
    expect(w.front.largeHeld()).toBe(0);
    expect(performance.now() - started).toBeLessThan(60_000);

    const loris = await slowloris(w.origin, { count: 1000, everyMs: 5_000 });
    try {
      const health = await burst({ clients: 20, durationMs: 5_000, send: () => fetchOutcome(`${w.origin}/health`) });
      const paid = await w.call({ payer: 0, body: chat("still served") });
      record("gateway.slowloris", { open: loris.open(), health: summary("health during 1000 slowloris connections", health), paid }, summary("gateway health during 1000 slowloris connections", health));
      expect(countOf(health, 200)).toBe(health.requests);
      expect(paid.inner).toBe(200);
      // Node closes a connection whose head is not complete after headersTimeout (60 s, checked every 30 s)
      if (process.env.LOAD_SLOWLORIS_WAIT === "1") {
        for (let k = 0; k < 100 && loris.closed() < 1000; k++) await sleep(1_000);
        record("gateway.slowloris.closed", { closed: loris.closed(), firstMs: Math.min(...loris.closedAtMs()), lastMs: Math.max(...loris.closedAtMs()) });
        expect(loris.closed()).toBe(1000);
      }
    } finally {
      loris.stop();
    }
  });

  it("callers that hang up mid-answer pay nothing, keep their credit, and leave no session or slot held", async () => {
    const w = await world({ payers: 10 });
    w.provider.holding = true;
    const controllers = Array.from({ length: 10 }, () => new AbortController());
    const calls = controllers.map((c, i) => w.call({ payer: i, body: chat(`hang up ${i}`), signal: c.signal }).catch((e: unknown) => ({ error: String(e) })));
    for (let k = 0; k < 200 && w.provider.calls < 10; k++) await sleep(10);
    for (const c of controllers) c.abort();
    await Promise.all(calls);
    await sleep(100);
    w.provider.release();
    await sleep(300);
    const settledAfterHangUp = w.facilitator.settled.length;

    // credit: a pack bought, a call on it abandoned mid-answer, its unit kept
    const pack = await fetch(`${w.origin}/v1/credits`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: FLASH }) });
    const paidPack = await fetch(`${w.origin}/v1/credits`, { method: "POST", headers: { "content-type": "application/json", "payment-signature": payFor(pack, { payer: payerAccount(0) }).header }, body: JSON.stringify({ model: FLASH }) });
    const { token } = (await paidPack.json()) as { token: string };
    const packId = (JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString()) as { id: string }).id;
    const unitsBefore = w.credits.remaining(packId);
    w.provider.holding = true;
    const controller = new AbortController();
    const creditCall = w.call({ payer: 0, body: chat("on credit"), headers: { "x-credit-token": token }, pay: false, signal: controller.signal }).catch(() => null);
    for (let k = 0; k < 200 && w.provider.calls < 11; k++) await sleep(10);
    controller.abort();
    await creditCall;
    await sleep(100);
    w.provider.release();
    await sleep(300);
    const unitsAfter = w.credits.remaining(packId);

    // the same payers call again at once: no slot or sealed session was left held
    const again = await Promise.all(Array.from({ length: 10 }, (_, i) => w.call({ payer: i, body: chat(`again ${i}`) })));
    record("gateway.hang-up", { settledAfterHangUp, settledPack: 1, unitsBefore, unitsAfter, again: again.map((a) => a.inner) });
    expect(settledAfterHangUp).toBe(0);
    expect(unitsAfter).toBe(unitsBefore);
    expect(again.every((a) => a.inner === 200)).toBe(true);
    expect(w.facilitator.settled).toHaveLength(1 + 10);
  });
});
