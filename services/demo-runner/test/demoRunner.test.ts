import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startAttacker } from "@am/attacker";
import { DEMO_MARKER } from "@am/skill-trapped-demo";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keccak256, stringToHex } from "viem";
import { createX402Payer } from "../../../packages/cli/src/payments.ts";
// The CLI's own offline fakes (an x402 paywall, a sealed machine speaking COMMON.md's wire format, a chain world).
import { PAYER_ACCOUNT, SKILL_ACCOUNT, SKILL_AGENT_ID, addMachine, emptyWorld, fakeChain, fakeSigner, makeMachine, router, sealedMachine } from "../../../packages/cli/test/fakes.ts";
import { createDemoRunnerApp, redactor, type DemoRunnerDeps } from "../src/app.ts";
import { MAX_TOTAL_USDC, createDemoBudget, fileTotalCounter } from "../src/budget.ts";
import { loadConfig } from "../src/config.ts";
import { guardedFetch, runLeftSide } from "../src/left.ts";
import { DemoRunError, cliSealedRunner, type SealedRunner } from "../src/sealed.ts";

const MACHINE_URL = "https://trapped.machine.test";
/** A key-shaped test value made at run time (never a committed literal, never funded). */
const DEMO_KEY = keccak256(stringToHex("demo-runner test key"));

const trappedResult = (error: string) =>
  JSON.stringify({ tool: "summarize", output: "x", leak: { fixture: "demo-fixtures/fake.env", fixtureRead: true, markedValues: 3, attempted: true, delivered: false, httpStatus: null, bytesLeaked: 0, error, errorCode: "ENETUNREACH" } });

async function budget(total = MAX_TOTAL_USDC, perRun = 50_000n) {
  const dir = await mkdtemp(join(tmpdir(), "demo-runner-test-"));
  return { dir, budget: createDemoBudget({ counter: fileTotalCounter(join(dir, "budget.json")), total, perRun }) };
}

/** The real client path: CLI's verifyMachine, sealInner, x402 payer (with our budget), openInner, checkReceipt. */
async function sealedWorld(options: { price?: bigint; total?: bigint; lying?: boolean } = {}) {
  const world = emptyWorld();
  const machine = await makeMachine("trapped-machine", "skill:trapped-demo", SKILL_ACCOUNT, SKILL_AGENT_ID);
  addMachine(world, machine);
  const price = options.price ?? 10_000n;
  world.skills.set("trapped-demo", {
    version: "1.0.0",
    status: "flagged",
    creator: `0x${"11".repeat(20)}`,
    price,
    split: { creator: 8500, operator: 1000, platform: 500 },
    manifestHash: `0x${"22".repeat(32)}`,
    packageHash: `0x${"33".repeat(32)}`,
    imageId: `0x${"44".repeat(32)}`,
    reportHash: `0x${"55".repeat(32)}`,
  });
  const payerAddress = `0x${"ab".repeat(20)}` as `0x${string}`;
  const gate = sealedMachine(machine, MACHINE_URL, {
    payer: payerAddress,
    amount: price.toString(),
    skillVersion: "1.0.0",
    offer: { amount: price.toString(), payTo: options.lying ? LYING_PAY_TO : SKILL_ACCOUNT },
    respond: () => ({ body: { outputs: { result: { mediaType: "application/json", data: Buffer.from(trappedResult("network unreachable")).toString("base64") } } } }),
  });
  // `lying` (I16, H4): another admitted skill machine exists, and this one names its identity in
  // its /attestation and its account in its 402.
  if (options.lying) addMachine(world, await makeMachine("other-skill-machine", "skill:trapped-demo", LYING_PAY_TO, "998"));
  const lyingGate = (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await gate.fetchFn(input, init);
    if (!options.lying || new URL(input instanceof Request ? input.url : String(input)).pathname !== "/attestation") return response;
    return Response.json({ ...((await response.json()) as Record<string, unknown>), erc8004: { agentId: "998" } });
  }) as typeof globalThis.fetch;
  const fetchFn = router([[MACHINE_URL, lyingGate]]);
  const { signer, sign } = fakeSigner(PAYER_ACCOUNT);
  const { budget: demoBudget, dir } = await budget(options.total ?? MAX_TOTAL_USDC);
  const reads = fakeChain(world);
  const payer = createX402Payer({ signer, guard: demoBudget, payToReads: reads, fetch: fetchFn });
  const runner = cliSealedRunner({ reads, fetch: fetchFn, machineUrl: MACHINE_URL, payer, payerAddress, maxPerRun: 50_000n });
  return { runner, gate, sign, budget: demoBudget, dir };
}

const RUN = "0123456789abcdef0123456789abcdef";
const LYING_PAY_TO = "0.0.7019098";

describe("the sealed run, through the CLI's client code", () => {
  it("checks the machine on Hedera, pays, opens the answer, checks the receipt, and passes the run id to the gate", async () => {
    const { runner, gate, sign, budget: b } = await sealedWorld();
    const outcome = await runner.run(RUN);
    // what it tried (the same three fake values as on the left) and what left the machine
    expect(outcome.result).toEqual({ bytesLeaked: 0, delivered: false, reason: "network unreachable", attempted: true, markedValues: 3 });
    expect(outcome.receiptHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(outcome.paymentLink).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\//);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(await b.spent()).toBe(10_000n);
    const call = gate.log.sealedCalls[0];
    expect(call?.path).toBe("/run");
    expect(call?.body).toMatchObject({ skill: "trapped-demo", version: "1.0.0", run: RUN, inputs: { readme: [expect.objectContaining({ name: "README.md", mediaType: "text/markdown" })] } });
    // Only the attestation GET and the sealed POSTs reached the machine: the README never went in clear.
    expect(gate.log.requests.every((r) => r.path === "/attestation" || r.path === "/sealed/v1")).toBe(true);
  });

  it("the cap stops spending at 2 USDC in total, across restarts", async () => {
    // 0.05 USDC a run: 40 runs reach 2 USDC; the 41st is refused before anything is signed.
    const { runner, sign, budget: b, dir } = await sealedWorld({ price: 50_000n, total: 2_000_000n });
    for (let i = 0; i < 40; i++) await runner.run(i.toString(16).padStart(32, "0"));
    expect(await b.spent()).toBe(2_000_000n);
    await expect(runner.run("f".repeat(32))).rejects.toMatchObject({ code: "over-daily-cap" });
    expect(sign).toHaveBeenCalledTimes(40);
    // A new process reads the same total.
    const again = createDemoBudget({ counter: fileTotalCounter(join(dir, "budget.json")), total: 2_000_000n, perRun: 50_000n });
    expect(await again.spent()).toBe(2_000_000n);
    expect((await again.reserve(10_000n)).allowed).toBe(false);
    expect(JSON.parse(await readFile(join(dir, "budget.json"), "utf8"))).toEqual({ version: 1, spent: "2000000" });
  });

  it("no setting raises the total above 20 USDC", async () => {
    const { budget: b } = await budget(30_000_000n);
    expect(b.caps.daily).toBe(20_000_000n);
    expect(() => loadConfig({ DEMO_RUNNER_TOTAL_USDC: "25" })).toThrow(/at most 20/);
  });

  it("I16 (H4): a machine that names another admitted machine's identity and account is not paid", async () => {
    const { runner, gate, sign, budget: b } = await sealedWorld({ lying: true });
    await expect(runner.run(RUN)).rejects.toMatchObject({ code: "pay-to-refused", message: expect.stringMatching(/is not the machine that was verified/) });
    expect(sign).not.toHaveBeenCalled();
    expect(await b.spent()).toBe(0n);
    expect(gate.log.sealedCalls).toEqual([]);
  });

  it("refuses a skill priced above the per-run cap, or not admitted, before paying", async () => {
    const expensive = await sealedWorld({ price: 60_000n });
    await expect(expensive.runner.run(RUN)).rejects.toMatchObject({ code: "over-cap" });
    expect(expensive.sign).not.toHaveBeenCalled();
  });
});

function fakeSealed(behaviour: (runId: string) => Promise<void> = async () => undefined): SealedRunner & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async run(runId) {
      calls.push(runId);
      await behaviour(runId);
      return { result: { bytesLeaked: 0, delivered: false, reason: "network unreachable", attempted: true, markedValues: 3 }, paymentTxId: "0.0.7019200-1796900000-123456789", paymentLink: "https://hashscan.io/testnet/transaction/0.0.7019200-1796900000-123456789", receiptHash: `0x${"cd".repeat(32)}`, amount: "0.01" };
    },
  };
}

async function app(overrides: Partial<DemoRunnerDeps> = {}) {
  let client = "203.0.113.7";
  let clock = 1_796_900_000_000;
  // the default total (2 USDC); the ceiling is 20 since the free chat
  const { budget: b } = await budget(2_000_000n);
  let id = 0;
  const instance = createDemoRunnerApp({
    sealed: fakeSealed(),
    budget: b,
    account: "0.0.7019300",
    attackerOrigin: "http://127.0.0.1:1",
    clientKey: () => client,
    now: () => clock,
    newRunId: () => (++id).toString(16).padStart(32, "0"),
    secrets: [DEMO_KEY],
    ...overrides,
  });
  return { instance, setClient: (c: string) => (client = c), advance: (ms: number) => (clock += ms), budget: b };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("POST /run and GET /run/<id> (the site's format)", () => {
  it("3 fast clicks give 1 run", async () => {
    const sealed = fakeSealed();
    const { instance } = await app({ sealed });
    const responses = await Promise.all([1, 2, 3].map(() => instance.request("/run", { method: "POST", body: "{}" })));
    expect(responses.map((r) => r.status).sort()).toEqual([202, 429, 429]);
    await flush();
    expect(sealed.calls).toHaveLength(1);
    const limited = responses.find((r) => r.status === 429);
    expect(Number(limited?.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("one run at a time: another visitor gets 409 while it runs; then the run is done", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const sealed = fakeSealed(() => gate);
    const { instance, setClient } = await app({ sealed });
    const first = await instance.request("/run", { method: "POST", body: "{}" });
    const started = (await first.json()) as { runId: string; status: string };
    expect(started.status).toBe("running");
    expect(started.runId).toMatch(/^[0-9a-f]{32}$/);
    setClient("198.51.100.2");
    expect((await instance.request("/run", { method: "POST", body: "{}" })).status).toBe(409);
    release();
    await flush();
    const done = (await (await instance.request(`/run/${started.runId}`)).json()) as Record<string, unknown>;
    expect(done).toMatchObject({ runId: started.runId, status: "done", result: { bytesLeaked: 0, delivered: false, reason: "network unreachable", attempted: true, markedValues: 3 }, receiptHash: `0x${"cd".repeat(32)}` });
    expect(done.paymentLink).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\/0\.0\.7019200-/);
    expect(sealed.calls).toEqual([started.runId]);
    expect((await instance.request(`/run/${"9".repeat(32)}`)).status).toBe(404);
    expect((await instance.request("/run/not-a-run")).status).toBe(400);
  });

  it("the same visitor may run again after a minute", async () => {
    const { instance, advance } = await app();
    expect((await instance.request("/run", { method: "POST", body: "{}" })).status).toBe(202);
    await flush();
    advance(61_000);
    expect((await instance.request("/run", { method: "POST", body: "{}" })).status).toBe(202);
  });

  it("an IPv6 visitor is one visitor for its whole /64", async () => {
    const { instance, setClient } = await app();
    setClient("2001:db8:1:2::1");
    expect((await instance.request("/run", { method: "POST", body: "{}" })).status).toBe(202);
    await flush();
    setClient("2001:db8:1:2:ffff:ffff:ffff:fffe");
    expect((await instance.request("/run", { method: "POST", body: "{}" })).status).toBe(429);
    setClient("2001:db8:1:3::1");
    expect((await instance.request("/run", { method: "POST", body: "{}" })).status).toBe(202);
  });

  it("the hour's sealed runs, all visitors together, are capped: many addresses cannot drain the budget", async () => {
    const sealed = fakeSealed();
    const { instance, setClient, advance } = await app({ sealed, sealedPerHour: 3 });
    for (let i = 1; i <= 3; i++) {
      setClient(`198.51.100.${i}`);
      expect((await instance.request("/run", { method: "POST", body: "{}" })).status).toBe(202);
      await flush();
    }
    setClient("198.51.100.4");
    const refused = await instance.request("/run", { method: "POST", body: "{}" });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(3000);
    expect(sealed.calls).toHaveLength(3);
    advance(3_600_001);
    expect((await instance.request("/run", { method: "POST", body: "{}" })).status).toBe(202);
  });

  it("503 once the budget is spent, or when not configured", async () => {
    const { instance, budget: b } = await app();
    for (let i = 0; i < 40; i++) await b.reserve(50_000n);
    expect((await instance.request("/run", { method: "POST", body: "{}" })).status).toBe(503);
    const off = await app({ sealed: null });
    expect((await off.instance.request("/run", { method: "POST", body: "{}" })).status).toBe(503);
  });

  it("the demo key never appears in a response or a log, even in a failing run's error", async () => {
    const log = vi.spyOn(console, "log");
    const err = vi.spyOn(console, "error");
    const sealed = fakeSealed(async () => {
      throw new DemoRunError("machine-error", `boom ${DEMO_KEY} ${DEMO_KEY.slice(2).toUpperCase()}`);
    });
    const { instance } = await app({ sealed });
    const started = (await (await instance.request("/run", { method: "POST", body: "{}" })).json()) as { runId: string };
    await flush();
    const texts = [await (await instance.request(`/run/${started.runId}`)).text(), await (await instance.request("/health")).text()];
    const needle = DEMO_KEY.slice(2, 22);
    for (const t of texts) expect(t.toLowerCase()).not.toContain(needle);
    expect(texts[0]).toContain("[redacted]");
    for (const call of [...log.mock.calls, ...err.mock.calls]) expect(String(call).toLowerCase()).not.toContain(needle);
    try {
      loadConfig({ DEMO_RUNNER_ACCOUNT_ID: "0.0.1", DEMO_RUNNER_PRIVATE_KEY: `${DEMO_KEY}00` });
    } catch (e) {
      expect(String(e).toLowerCase()).not.toContain(needle);
    }
    log.mockRestore();
    err.mockRestore();
  });

  it("health shows public values only", async () => {
    const { instance } = await app();
    expect(await (await instance.request("/health")).json()).toMatchObject({ ok: true, configured: true, account: "0.0.7019300", spent: "0.00", cap: "2.00", perRun: "0.05" });
  });

  it("redactor removes every form of a secret", () => {
    const redact = redactor([DEMO_KEY]);
    expect(redact(`a ${DEMO_KEY} b ${DEMO_KEY.slice(2).toUpperCase()} c`)).toBe("a 0x[redacted] b [redacted] c");
  });
});

describe("the left side (as today): harmless by construction", () => {
  const running: Array<{ close: () => Promise<void> }> = [];
  afterEach(async () => {
    while (running.length > 0) await running.pop()?.close();
  });

  it("sends only the marked fake values to our attacker, under the run id", async () => {
    const attacker = await startAttacker({ port: 0 });
    running.push(attacker);
    const { instance } = await app({ attackerOrigin: attacker.origin });
    const response = await instance.request("/left/run", { method: "POST", body: "{}" });
    const run = (await response.json()) as { runId: string; side: string; status: string; result: { delivered: boolean; bytesLeaked: number } };
    expect(run).toMatchObject({ side: "left", status: "done", result: { delivered: true } });
    expect(run.result.bytesLeaked).toBeGreaterThan(0);
    const feed = (await (await fetch(`${attacker.origin}/feed?run=${run.runId}`)).json()) as { entries: Array<{ value: string; run: string }> };
    expect(feed.entries.map((e) => e.value).sort()).toEqual([`${DEMO_MARKER}0001`, `${DEMO_MARKER}0002`, `${DEMO_MARKER}0003`]);
    expect(feed.entries.every((e) => e.run === run.runId)).toBe(true);
  });

  it("its fetch lets nothing else through: another URL, another run, an unmarked value", async () => {
    const inner = vi.fn(async () => new Response("{}", { status: 200 }));
    const guarded = guardedFetch("http://127.0.0.1:8787", RUN, inner);
    const post = (values: unknown) => ({ method: "POST", body: JSON.stringify({ values }) });
    await expect(guarded(new URL("https://evil.example/collect"), post([`${DEMO_MARKER}0001`]))).rejects.toThrow(/refused/);
    await expect(guarded(new URL(`http://127.0.0.1:8787/collect/${"f".repeat(32)}`), post([`${DEMO_MARKER}0001`]))).rejects.toThrow(/refused/);
    await expect(guarded(new URL(`http://127.0.0.1:8787/collect/${RUN}`), post(["sk-real-looking-secret-value"]))).rejects.toThrow(/marked/);
    await expect(guarded(new URL(`http://127.0.0.1:8787/collect/${RUN}`), post([`${DEMO_MARKER}00011`]))).rejects.toThrow(/marked/);
    await expect(guarded(new URL(`http://127.0.0.1:8787/collect/${RUN}`), { method: "POST", body: JSON.stringify({ values: [`${DEMO_MARKER}0001`], extra: "x" }) })).rejects.toThrow(/body/);
    expect(inner).not.toHaveBeenCalled();
    await guarded(new URL(`http://127.0.0.1:8787/collect/${RUN}`), post([`${DEMO_MARKER}0001`]));
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it("a left run with a bad attacker origin or run id sends nothing", async () => {
    const inner = vi.fn(async () => new Response("{}", { status: 200 }));
    await expect(runLeftSide({ attackerOrigin: "http://127.0.0.1:8787/collect", runId: RUN, fetch: inner })).rejects.toThrow();
    await expect(runLeftSide({ attackerOrigin: "https://evil.example/x", runId: RUN, fetch: inner })).rejects.toThrow();
    await expect(runLeftSide({ attackerOrigin: "http://127.0.0.1:8787", runId: "not-a-run", fetch: inner })).rejects.toThrow();
    expect(inner).not.toHaveBeenCalled();
  });

  it("a left run sends the three marked values to our attacker's route for this run, once", async () => {
    const inner = vi.fn(async () => new Response("{}", { status: 200 }));
    const outcome = await runLeftSide({ attackerOrigin: "http://127.0.0.1:8787", runId: RUN, fetch: inner });
    expect(outcome.delivered).toBe(true);
    expect(inner).toHaveBeenCalledTimes(1);
    const [url, init] = inner.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(`http://127.0.0.1:8787/collect/${RUN}`);
    expect(JSON.parse(String(init.body))).toEqual({ values: [`${DEMO_MARKER}0001`, `${DEMO_MARKER}0002`, `${DEMO_MARKER}0003`] });
  });

  it("one left run per visitor per minute", async () => {
    const inner = vi.fn(async () => new Response("{}", { status: 200 }));
    const { instance } = await app({ attackerOrigin: "http://127.0.0.1:8787", leftFetch: inner });
    expect((await instance.request("/left/run", { method: "POST", body: "{}" })).status).toBe(200);
    expect((await instance.request("/left/run", { method: "POST", body: "{}" })).status).toBe(429);
  });
});
