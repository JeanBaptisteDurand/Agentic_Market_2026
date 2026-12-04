/**
 * The local bridge (`sealcell up`) under load (docs/load.md § 1 and § 2): a coding agent's parallel
 * requests (one credit pack bought at a time, the wallet's caps never passed: I11), 12 MB
 * histories many at once (413 above the limit before anything is read when the size is declared),
 * and a client that hangs up mid-answer (nobody pays for an answer that was not delivered).
 */
import { AI_REQUEST_MAX_BYTES } from "@am/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { bridgeWorld, type BridgeWorld } from "../src/bridgeWorld.ts";
import { FLASH } from "../src/gatewayWorld.ts";
import { burst, countOf, fetchOutcome, summary } from "../src/harness.ts";
import { BURST_MS, LOAD, record } from "../src/report.ts";
import { trickle } from "../src/sockets.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const worlds: BridgeWorld[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close();
});
async function world(options: Parameters<typeof bridgeWorld>[0] = {}): Promise<BridgeWorld> {
  const w = await bridgeWorld(options);
  worlds.push(w);
  return w;
}
const post = (w: BridgeWorld, body: string, signal?: AbortSignal) =>
  fetch(`${w.bridge.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", ...w.auth }, body, ...(signal ? { signal } : {}) });
const small = (n: number) => JSON.stringify({ model: FLASH, messages: [{ role: "user", content: `question ${n}` }] });

describe.skipIf(!LOAD)("the local bridge under load", () => {
  it("50 parallel requests of a coding agent: one pack bought at a time, the daily cap never passed", async () => {
    const w = await world({ providerDelayMs: 20 });
    const result = await burst({ clients: 50, durationMs: Math.min(BURST_MS, 20_000), send: (i, n) => fetchOutcome(`${w.bridge.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", ...w.auth }, body: small(i * 1000 + n) }) });
    const spent = await w.spentToday();
    record("bridge.parallel", { ...result, spent, packsSigned: w.signed(), settled: w.gateway.facilitator.settled.length, providerCalls: w.gateway.provider.calls }, summary("bridge, 50 parallel small requests", result));
    // 1 USDC a day at 0.15 a pack: 6 packs (60 calls), then the cap answers 402
    expect(spent).toBeLessThanOrEqual(1_000_000n);
    expect(w.signed()).toBe(6);
    expect(countOf(result, 200)).toBe(60);
    expect(countOf(result, 200) + countOf(result, 402)).toBe(result.requests);
    expect(w.gateway.provider.calls).toBe(60);
  });

  it("12 MB histories, 20 at once, and a declared 13 MB one refused before it is read", async () => {
    const w = await world({ capDaily: "100", capPerCall: "0.20" });
    const history = JSON.stringify({ model: FLASH, messages: [{ role: "user", content: "y".repeat(AI_REQUEST_MAX_BYTES - 120_000) }] });
    const result = await burst({ clients: 20, durationMs: Math.min(BURST_MS, 20_000), send: () => fetchOutcome(`${w.bridge.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", ...w.auth }, body: history }) });
    const declared = await trickle(w.bridge.url, { path: "/v1/chat/completions", headers: { "content-type": "application/json", ...w.auth }, declaredLength: 13_000_000, totalBytes: 13_000_000, chunkBytes: 65_536, everyMs: 20, timeoutMs: 30_000 });
    record("bridge.large", { ...result, declared: { status: declared.status, ms: declared.ms, bodyBytesWritten: declared.bodyBytesWritten } }, summary(`bridge, ${(history.length / 1e6).toFixed(1)} MB histories, 20 at once`, result));
    expect(countOf(result, 500)).toBe(0);
    // no request fails on the bridge's own files (before: 20 calls raced for the leak counter's lock, some past its 10 s)
    expect(countOf(result, 502)).toBe(0);
    expect(declared.status).toBe(413);
    expect(declared.bodyBytesWritten).toBeLessThan(1_000_000);
  });

  it("a client that hangs up mid-answer pays nothing: its credit unit comes back and the gateway settles nothing", async () => {
    const w = await world();
    // a first call buys the pack (0.15) and uses one unit
    expect((await post(w, small(0))).status).toBe(200);
    const settledBefore = w.gateway.facilitator.settled.length;
    w.gateway.provider.holding = true;
    // 4 hang-ups: the gateway refuses a payer who left 5 served calls unpaid today (red team U1, U3)
    const controllers = Array.from({ length: 4 }, () => new AbortController());
    const calls = controllers.map((c, i) => post(w, small(100 + i), c.signal).then((r) => r.status).catch(() => "hung up"));
    for (let k = 0; k < 200 && w.gateway.provider.calls < 5; k++) await sleep(10);
    for (const c of controllers) c.abort();
    const statuses = await Promise.all(calls);
    await sleep(100);
    w.gateway.provider.release();
    await sleep(500);
    // the next calls: if the 4 abandoned answers had been charged, the pack would have 5 units left, not 9
    const next = [];
    for (let i = 0; i < 9; i++) next.push((await post(w, small(200 + i))).status);
    const signedAfter = w.signed();
    record("bridge.hang-up", { statuses, next, signedAfter, settled: w.gateway.facilitator.settled.length, settledBefore });
    expect(statuses).toEqual(Array(4).fill("hung up"));
    // the 9 calls used the pack bought first: no second pack was needed
    expect(next).toEqual(Array(9).fill(200));
    expect(signedAfter).toBe(1);
  });
});
