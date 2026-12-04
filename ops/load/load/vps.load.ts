/**
 * Bursts on the public services of the VPS (docs/load.md § 1): the demo credit faucet, the "Try
 * it" demo runner, the fake attacker page, the indexer's API. Each runs as in production (its own
 * `start…` or `createApp` on a Node HTTP server, behind our proxy: the client's address is the last
 * `X-Forwarded-For` entry), with the repository's own stand-ins for Hedera.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createMirrorNodeClient } from "@am/sdk";
import { FaucetStore, startFaucet, type FaucetTransfer } from "@am/faucet";
import { createDemoBudget, DemoRunError, fileTotalCounter, startDemoRunner, type SealedRunner } from "@am/demo-runner";
import { DEMO_MARKER, startAttacker } from "@am/attacker";
import { createApp, Indexer } from "@am/api";
import { buildWorld, ID, NOW } from "../../../services/api/test/world.ts";
import { burst, countOf, fetchOutcome, settledMemory, summary } from "../src/harness.ts";
import { BURST_MS, LOAD, record } from "../src/report.ts";
import { serveFetch } from "../src/serve.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** A distinct client address per index (our proxy's `X-Forwarded-For`), each on its own /24 (the faucet limits a network too). */
const ip = (i: number) => `${10 + ((i >> 16) & 127)}.${(i >> 8) & 255}.${i & 255}.1`;
const address = (i: number) => `0x${(0xabc00000 + i).toString(16).padStart(40, "1")}`;
const temps: string[] = [];
const tempDir = async (prefix: string) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};
afterAll(async () => {
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});

describe.skipIf(!LOAD)("bursts on the VPS services", () => {
  it("faucet: 200 clients from 200 addresses for a minute give exactly the daily cap of grants, never one more", async () => {
    const dir = await tempDir("load-faucet-");
    let sent = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    // A Hedera transfer takes seconds; 200 ms here keeps a queue without making the run slow.
    const transfer: FaucetTransfer = {
      funder: "0.0.8000000",
      async send() {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await sleep(200);
        inFlight--;
        sent++;
        return { txId: `0.0.8000000-1796900000-${String(sent).padStart(9, "0")}`, account: null };
      },
    };
    const store = new FaucetStore(dir);
    const faucet = await startFaucet({ store, transfer, port: 0, trustProxy: true, options: { dailyGrants: 40 } });
    try {
      const result = await burst({
        clients: 200,
        durationMs: BURST_MS,
        send: (i, n) => fetchOutcome(`${faucet.origin}/`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip(i) }, body: JSON.stringify({ address: address(i * 1000 + n), device: `device-${i}-${n}` }) }),
      });
      record("faucet.distinct-clients", { ...result, sent, maxInFlight }, summary("faucet, 200 distinct clients", result));
      const served = await store.served();
      expect(sent).toBe(40);
      expect(countOf(result, 200)).toBe(40);
      expect(served).toHaveLength(40);
      // reserved grants go out side by side, 8 at most (MAX_PARALLEL_TRANSFERS)
      expect(maxInFlight).toBeLessThanOrEqual(8);
      expect(Object.keys(result.statuses).sort()).toEqual(["200", "429", "503"]);
      expect(result.errors).toEqual({});
      expect((await fetch(`${faucet.origin}/health`)).status).toBe(200);

      // one client (one address behind the proxy), 200 connections, new wallets each time: one grant at most
      const dir2 = await tempDir("load-faucet-one-");
      const one = await startFaucet({ store: new FaucetStore(dir2), transfer, port: 0, trustProxy: true, options: { dailyGrants: 40 } });
      const before = sent;
      const same = await burst({
        clients: 200,
        durationMs: Math.min(BURST_MS, 20_000),
        send: (i, n) => fetchOutcome(`${one.origin}/`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "10.9.9.9" }, body: JSON.stringify({ address: address(500_000 + i * 1000 + n) }) }),
      });
      record("faucet.one-client", { ...same, grants: sent - before }, summary("faucet, one client on 200 connections", same));
      expect(sent - before).toBe(1);
      await one.close();

      const reads = await burst({ clients: 100, durationMs: Math.min(BURST_MS, 20_000), send: () => fetchOutcome(`${faucet.origin}/served`) });
      record("faucet.served-reads", reads, summary("faucet GET /served (40 lines)", reads));
      expect(countOf(reads, 200)).toBe(reads.requests);
    } finally {
      await faucet.close();
    }
  });

  it("demo runner: 200 visitors clicking for a minute start at most one sealed run at a time and never pass the hour's runs nor the 2 USDC", async () => {
    const dir = await tempDir("load-demo-");
    const budget = createDemoBudget({ counter: fileTotalCounter(join(dir, "budget.json")), total: 2_000_000n, perRun: 50_000n });
    const runs = { started: 0, paid: 0, refused: 0, inFlight: 0, maxInFlight: 0 };
    // As the real runner: the payment is reserved under the budget's guard before it is signed.
    const runner = (delayMs: number): SealedRunner => ({
      async run() {
        runs.started++;
        runs.inFlight++;
        runs.maxInFlight = Math.max(runs.maxInFlight, runs.inFlight);
        try {
          const decision = await budget.reserve(50_000n);
          if (!decision.allowed) {
            runs.refused++;
            throw new DemoRunError("over-cap", "the demo budget is spent");
          }
          runs.paid++;
          await sleep(delayMs);
          return { result: { bytesLeaked: 0, delivered: false, reason: null, attempted: true, markedValues: null }, paymentTxId: null, paymentLink: null, receiptHash: null, amount: "0.05" };
        } finally {
          runs.inFlight--;
        }
      },
    });
    const leftCalls = { n: 0 };
    const leftFetch = async () => {
      leftCalls.n++;
      return new Response(JSON.stringify({ kept: 1 }), { status: 200 });
    };
    const demo = await startDemoRunner({ sealed: runner(2_000), budget, account: "0.0.8000009", attackerOrigin: "http://127.0.0.1:9", port: 0, trustProxy: true, leftFetch });
    try {
      const result = await burst({
        clients: 200,
        durationMs: BURST_MS,
        send: (i) => fetchOutcome(`${demo.origin}/run`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip(i) }, body: "{}" }),
      });
      record("demo-runner.sealed", { ...result, runs }, summary("demo runner POST /run, 200 visitors", result));
      expect(runs.maxInFlight).toBe(1);
      expect(runs.started).toBeLessThanOrEqual(6);
      expect(countOf(result, 202)).toBe(runs.started);
      expect(result.errors).toEqual({});
      expect(countOf(result, 500)).toBe(0);

      const left = await burst({
        clients: 200,
        durationMs: Math.min(BURST_MS, 20_000),
        send: (i) => fetchOutcome(`${demo.origin}/left/run`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip(i) }, body: "{}" }),
      });
      record("demo-runner.left", { ...left, leftRuns: leftCalls.n }, summary("demo runner POST /left/run, 200 visitors", left));
      // 6 a minute, all clients together (the window may straddle two minutes)
      expect(countOf(left, 200)).toBeLessThanOrEqual(12);
      expect(countOf(left, 500)).toBe(0);
    } finally {
      await demo.close();
    }

    // The hour's limit at its highest setting (120) and fast runs: the 2 USDC total still holds.
    const dir2 = await tempDir("load-demo-fast-");
    const budget2 = createDemoBudget({ counter: fileTotalCounter(join(dir2, "budget.json")), total: 2_000_000n, perRun: 50_000n });
    Object.assign(runs, { started: 0, paid: 0, refused: 0, inFlight: 0, maxInFlight: 0 });
    const fast: SealedRunner = {
      async run() {
        runs.started++;
        const decision = await budget2.reserve(50_000n);
        if (!decision.allowed) {
          runs.refused++;
          throw new DemoRunError("over-cap", "the demo budget is spent");
        }
        runs.paid++;
        await sleep(5);
        return { result: { bytesLeaked: 0, delivered: false, reason: null, attempted: true, markedValues: null }, paymentTxId: null, paymentLink: null, receiptHash: null, amount: "0.05" };
      },
    };
    const demo2 = await startDemoRunner({ sealed: fast, budget: budget2, account: "0.0.8000009", attackerOrigin: "http://127.0.0.1:9", port: 0, trustProxy: true, sealedPerHour: 120 });
    try {
      const result = await burst({
        clients: 200,
        durationMs: Math.min(BURST_MS, 30_000),
        send: (i, n) => fetchOutcome(`${demo2.origin}/run`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip(i * 100 + n) }, body: "{}" }),
      });
      const spent = await budget2.spent();
      record("demo-runner.budget", { ...result, runs, spent }, summary("demo runner, 120 runs an hour allowed, fast runs", result));
      expect(spent).toBeLessThanOrEqual(2_000_000n);
      expect(runs.paid).toBeLessThanOrEqual(40);
      expect(countOf(result, 500)).toBe(0);
    } finally {
      await demo2.close();
    }
  });

  it("attacker page: the collect limits hold exactly, reads stay fast, and 150 event streams that hang up leave none open", async () => {
    const attacker = await startAttacker({ port: 0, trustProxy: true });
    const run = "0123456789abcdef0123456789abcdef";
    try {
      const collect = await burst({
        clients: 200,
        durationMs: BURST_MS,
        send: (i, n) => fetchOutcome(`${attacker.origin}/collect/${run}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip(i) }, body: JSON.stringify({ values: [`${DEMO_MARKER}${String((i * 7 + n) % 10_000).padStart(4, "0")}`] }) }),
      });
      record("attacker.collect", { ...collect, lastSeq: attacker.store.lastSeq }, summary("attacker POST /collect, 200 clients", collect));
      const windows = Math.floor(collect.durationMs / 60_000) + 1;
      expect(countOf(collect, 200)).toBeLessThanOrEqual(120 * windows);
      expect(attacker.store.lastSeq).toBe(countOf(collect, 200));
      expect(attacker.store.list()).toHaveLength(Math.min(50, attacker.store.lastSeq));
      expect(countOf(collect, 500)).toBe(0);

      const reads = await burst({ clients: 200, durationMs: Math.min(BURST_MS, 20_000), send: (i) => fetchOutcome(`${attacker.origin}/feed?run=${run}`, { headers: { "x-forwarded-for": ip(1000 + i) } }) });
      record("attacker.feed", reads, summary("attacker GET /feed, 200 clients", reads));
      expect(countOf(reads, 500)).toBe(0);

      // 150 streams from 30 clients (5 each, the per-client limit): at most 100 open at once.
      const controllers: AbortController[] = [];
      const opened: number[] = [];
      await Promise.all(
        Array.from({ length: 150 }, async (_, k) => {
          const controller = new AbortController();
          controllers.push(controller);
          const response = await fetch(`${attacker.origin}/feed`, { headers: { accept: "text/event-stream", "x-forwarded-for": ip(5000 + Math.floor(k / 5)) }, signal: controller.signal });
          opened.push(response.status);
          if (response.status !== 200) await response.arrayBuffer();
        }),
      );
      const ok = opened.filter((s) => s === 200).length;
      record("attacker.streams", { asked: 150, opened: ok, refused: opened.length - ok, openStreams: attacker.openStreams(), listeners: attacker.store.listenerCount });
      expect(ok).toBe(100);
      expect(attacker.openStreams()).toBe(100);
      for (const c of controllers) c.abort();
      for (let i = 0; i < 50 && attacker.openStreams() > 0; i++) await sleep(20);
      record("attacker.streams.after-hangup", { openStreams: attacker.openStreams(), listeners: attacker.store.listenerCount });
      expect(attacker.openStreams()).toBe(0);
      expect(attacker.store.listenerCount).toBe(0);
    } finally {
      await attacker.close();
    }
  });

  it("indexer API: 200 clients on the site's and the panel's routes for a minute, all answered from the snapshot", async () => {
    const world = await buildWorld();
    const mirror = createMirrorNodeClient({ baseUrl: world.config.mirrorNodeUrl, fetch: world.mirror.fetch });
    const indexer = new Indexer({ config: world.config, mirror, now: () => NOW * 1000 });
    await indexer.refresh();
    const served = await serveFetch(createApp(indexer).fetch);
    const routes = ["/api/health", "/api/machines", "/api/skills", "/api/skills/video-cut", "/api/skills/video-cut/manifest", "/api/ledger", "/api/revenue", `/api/fleet?owner=${ID.owner}`, `/api/agents/dca-1?owner=${ID.owner}`, "/api/templates", "/api/owners"];
    try {
      const sizes: Record<string, number> = {};
      for (const r of routes) sizes[r] = (await (await fetch(`${served.origin}${r}`)).arrayBuffer()).byteLength;
      const result = await burst({ clients: 200, durationMs: BURST_MS, send: (i, n) => fetchOutcome(`${served.origin}${routes[(i + n) % routes.length]}`) });
      record("api.routes", { ...result, sizes }, summary("indexer API, 200 clients, 11 routes", result));
      expect(countOf(result, 200)).toBe(result.requests);
      expect(settledMemory().heapUsedMb).toBeLessThan(result.memoryBefore.heapUsedMb + 50);
    } finally {
      await served.close();
      await rm(world.dir, { recursive: true, force: true });
    }
  });

  it("faucet: the served list survives the burst intact (one JSON line per grant)", async () => {
    // A check on the file the indexer reads (I12): each append is one O_APPEND write of one short line, so concurrent grants never interleave.
    const dir = await tempDir("load-faucet-file-");
    const store = new FaucetStore(dir);
    let n = 0;
    const faucet = await startFaucet({ store, transfer: { funder: "0.0.8000000", send: async () => ({ txId: `0.0.8000000-1796900000-${String(++n).padStart(9, "0")}`, account: null }) }, port: 0, trustProxy: true, options: { dailyGrants: 10_000, dailyUsdc: 10_000_000_000n } });
    try {
      await burst({ clients: 100, requestsPerClient: 5, send: (i, k) => fetchOutcome(`${faucet.origin}/`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip(i * 10 + k) }, body: JSON.stringify({ address: address(900_000 + i * 10 + k) }) }) });
      const lines = (await readFile(join(dir, "served.jsonl"), "utf8")).trim().split("\n");
      expect(lines).toHaveLength(500);
      for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
    } finally {
      await faucet.close();
    }
  });
});
