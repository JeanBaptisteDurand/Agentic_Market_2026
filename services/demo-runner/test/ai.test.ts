/**
 * The site's AI chat through the demo runner (README "The AI chat"), offline: the CLI's fake gateway
 * (`packages/cli/test/fakes.ts`: sells packs in x402, opens sealed calls and checks the credit proof),
 * a fake chain, a fake signer. No key, no network.
 */
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashBody, sealedBytesOf } from "@am/sdk";
import { keccak256, recoverMessageAddress, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it, vi } from "vitest";
import * as bridge from "../../../packages/cli/src/bridge/gateway.ts";
import { createX402Payer } from "../../../packages/cli/src/payments.ts";
import { openInner, sealInner } from "../../../packages/cli/src/sealed.ts";
import { GATEWAY_ACCOUNT, GATEWAY_AGENT_ID, PAYER_ACCOUNT, SKILL_ACCOUNT, SKILL_AGENT_ID, addMachine, emptyWorld, fakeChain, fakeSigner, makeMachine, router, sealedMachine } from "../../../packages/cli/test/fakes.ts";
import { AI_SEALED_MAX, aiCreditProofMessage, createAiRelay, creditPackId, packUnitsLeft, type AiGrant } from "../src/ai.ts";
import { createDemoRunnerApp } from "../src/app.ts";
import { AI_DAY_REFUSAL, createAiBudget, createDemoBudget, fileDayCounter, fileTotalCounter } from "../src/budget.ts";
import { DEFAULT_AI_MODEL, loadConfig } from "../src/config.ts";
import { startDemoRunner } from "../src/server.ts";

const GATEWAY_URL = "https://gateway.machine.test";
/** A key-shaped test value made at run time (never a committed literal, never funded). */
const DEMO_KEY = keccak256(stringToHex("demo-runner ai test key"));
const demo = privateKeyToAccount(DEMO_KEY);
const PAYER = demo.address.toLowerCase() as `0x${string}`;
const PACK = 150_000n;

type Wrap = (inner: typeof globalThis.fetch) => typeof globalThis.fetch;

async function aiWorld(options: { payTo?: string; daily?: bigint; total?: bigint; admitted?: boolean; wrap?: Wrap; perClient?: number; perHour?: number; relayTimeoutMs?: number; signMessage?: (m: string) => Promise<`0x${string}`>; configured?: boolean } = {}) {
  const world = emptyWorld();
  const gateway = await makeMachine("ai-gateway", "inference", GATEWAY_ACCOUNT, GATEWAY_AGENT_ID);
  addMachine(world, gateway, { admitted: options.admitted ?? true });
  // another admitted machine (a skill): its account is a valid payTo for its own role only
  addMachine(world, await makeMachine("some-skill", "skill:trapped-demo", SKILL_ACCOUNT, SKILL_AGENT_ID));
  const gate = sealedMachine(gateway, GATEWAY_URL, { payer: PAYER, creditOffer: { amount: PACK.toString(), payTo: options.payTo ?? GATEWAY_ACCOUNT } });
  const toGateway = vi.fn(options.wrap ? options.wrap(gate.fetchFn) : gate.fetchFn);
  const fetchFn = router([[GATEWAY_URL, toGateway as typeof globalThis.fetch]]);
  const dir = await mkdtemp(join(tmpdir(), "demo-runner-ai-"));
  const total = createDemoBudget({ counter: fileTotalCounter(join(dir, "budget.json")), total: options.total ?? 2_000_000n, perRun: 50_000n });
  const aiBudget = createAiBudget({ counter: fileDayCounter(join(dir, "ai-budget.json")), daily: options.daily ?? 750_000n, perPack: PACK, total });
  const { signer, sign } = fakeSigner(PAYER_ACCOUNT);
  const reads = fakeChain(world);
  let client = "203.0.113.7";
  let clock = Date.now();
  const relay = createAiRelay({
    now: () => clock,
    gatewayUrl: GATEWAY_URL,
    reads,
    fetch: fetchFn,
    payer: createX402Payer({ signer, guard: aiBudget, payToReads: reads, fetch: fetchFn }),
    payerAddress: PAYER,
    payerAccount: PAYER_ACCOUNT,
    signMessage: options.signMessage ?? ((message) => demo.signMessage({ message })),
    model: DEFAULT_AI_MODEL,
    packPrice: PACK,
    budget: aiBudget,
    ...(options.relayTimeoutMs ? { relayTimeoutMs: options.relayTimeoutMs } : {}),
  });
  const app = createDemoRunnerApp({
    sealed: null,
    budget: total,
    account: PAYER_ACCOUNT,
    attackerOrigin: "http://127.0.0.1:1",
    clientKey: () => client,
    now: () => clock,
    secrets: [DEMO_KEY],
    ai: { relay: options.configured === false ? null : relay, budget: aiBudget, model: DEFAULT_AI_MODEL, unitPrice: 15_000n, payer: { account: PAYER_ACCOUNT, address: PAYER }, perClient: options.perClient ?? 1000, perHour: options.perHour ?? 1000 },
  });
  const credit = (body: unknown) => app.request("/ai/credit", { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const sealed = (bytes: Uint8Array) => app.request("/ai/sealed", { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes as Uint8Array<ArrayBuffer> });
  /** Packs paid: each one is one signed x402 transfer (the fake gateway answers 402, then sells). */
  const paidPacks = () => sign.mock.calls.length;
  return { app, ai: { relay: options.configured === false ? null : relay, budget: aiBudget, model: DEFAULT_AI_MODEL, unitPrice: 15_000n, payer: { account: PAYER_ACCOUNT, address: PAYER } }, relay, gate, gateway, sign, total, aiBudget, dir, credit, sealed, toGateway, paidPacks, setClient: (c: string) => (client = c), advance: (ms: number) => (clock += ms) };
}

const HASH = `0x${"ab".repeat(32)}`;
const oneUnit = { bodySha256: HASH, sealedBytes: 20_000 };

/** What the site's browser does: hash the body, ask a credit, seal the inner request with the token and proof to the gateway's admitted key. */
async function ask(w: Awaited<ReturnType<typeof aiWorld>>, question: string, folder: string) {
  const body = { model: DEFAULT_AI_MODEL, messages: [{ role: "system", content: `Working folder:\n${folder}` }, { role: "user", content: question }] };
  const bodySha256 = hashBody(JSON.stringify(body));
  const estimate = sealedBytesOf(Buffer.byteLength(JSON.stringify(body)) + 9000);
  const creditResponse = await w.credit({ bodySha256, sealedBytes: estimate });
  expect(creditResponse.status).toBe(200);
  const grant = (await creditResponse.json()) as AiGrant;
  const message = await sealInner(w.gateway.hpke.publicKey, { v: 1, method: "POST", path: "/v1/chat/completions", headers: { "x-credit-token": grant.token, "x-credit-proof": grant.proof }, body });
  return { body, bodySha256, grant, message };
}

describe("POST /ai/credit: the proof and the units", () => {
  it("signs exactly the gateway's message, over the hash only, with the demo account's key", async () => {
    const w = await aiWorld();
    const response = await w.credit(oneUnit);
    expect(response.status).toBe(200);
    const grant = (await response.json()) as AiGrant;
    expect(grant).toMatchObject({ packId: expect.stringMatching(/^[0-9a-f]{32}$/), payer: PAYER, model: DEFAULT_AI_MODEL, units: 1, gateway: { address: w.gateway.address } });
    expect(grant.proof).toMatch(/^0x[0-9a-f]{130}$/);
    // the message: `<name> credit v1\n<pack id>\n0x<sha256>`, written as the bridge (and the gateway) write it
    const body = { model: DEFAULT_AI_MODEL, messages: [{ role: "user", content: "hello" }] };
    expect(aiCreditProofMessage(grant.packId, hashBody(JSON.stringify(body)))).toBe(bridge.creditProofMessage(grant.packId, body));
    expect(aiCreditProofMessage(grant.packId, HASH)).toBe(`sealcell credit v1\n${grant.packId}\n${HASH}`);
    expect((await recoverMessageAddress({ message: aiCreditProofMessage(grant.packId, HASH), signature: grant.proof })).toLowerCase()).toBe(PAYER);
  });

  it("reads the gateway's answers as the bridge does (pack id, units left)", () => {
    const token = `${Buffer.from(JSON.stringify({ v: 1, id: "a".repeat(32) })).toString("base64url")}.0x00`;
    for (const t of [token, "no-dot", ".x", `${Buffer.from("{}").toString("base64url")}.0x`, `${Buffer.from(JSON.stringify({ id: "A".repeat(32) })).toString("base64url")}.s`]) expect(creditPackId(t)).toBe(bridge.creditPackId(t));
    for (const r of [null, "credit pack used up", "credit pack has 3 units left, this call needs 4", "credit pack has 1 unit left", "unknown credit pack", "credit token of another payer"]) expect(packUnitsLeft(r)).toBe(bridge.packUnitsLeft(r));
  });

  it("end to end: the gateway opens the call, finds a valid proof and answers; the runner relayed only ciphertext", async () => {
    const w = await aiWorld();
    const { message, body } = await ask(w, "What does this folder do?", "src/index.ts: export const x = 1;");
    const response = await w.sealed(message.sealed.message);
    expect(response.status).toBe(200);
    // only Content-Type of the gateway's headers (it also sent PAYMENT-RESPONSE)
    expect([...response.headers.keys()]).toEqual(["content-type"]);
    const inner = await openInner(message, new Uint8Array(await response.arrayBuffer()));
    expect(inner.status).toBe(200);
    expect(inner.body).toEqual({ echo: body });
    expect(w.gate.log.proofs).toEqual([true]);
    // what reached the gateway on /sealed/v1 is the browser's bytes, unchanged
    const sent = w.toGateway.mock.calls.map(([input, init]) => [String(input instanceof Request ? input.url : input), init] as const).find(([url]) => url.endsWith("/sealed/v1"));
    expect(new Uint8Array(sent?.[1]?.body as Uint8Array)).toEqual(message.sealed.message);
    expect(Buffer.from(message.sealed.message).toString("utf8")).not.toContain("What does this folder do?");
  });

  it("counts the units it issued per pack and buys a new pack (x402, 0.15) only when the current one cannot cover the call", async () => {
    const w = await aiWorld();
    for (let i = 0; i < 10; i++) expect((await w.credit(oneUnit)).status).toBe(200);
    expect(w.paidPacks()).toBe(1);
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.relay.packs()).toEqual([expect.objectContaining({ requests: 10, issued: 10 })]);
    // the 11th: a new pack
    const eleventh = (await (await w.credit(oneUnit)).json()) as AiGrant;
    expect(w.paidPacks()).toBe(2);
    expect(w.relay.packs()).toEqual([expect.objectContaining({ id: eleventh.packId, issued: 1 })]);
    // a 2-unit call (over 1 MB + 16 KiB sealed) with 9 left: from the same pack
    const two = (await (await w.credit({ bodySha256: HASH, sealedBytes: 1_050_000 })).json()) as AiGrant;
    expect(two).toMatchObject({ units: 2, packId: eleventh.packId });
    for (let i = 0; i < 6; i++) await w.credit(oneUnit);
    expect(w.relay.packs()[0]).toMatchObject({ issued: 9 });
    // 1 left: a 2-unit call buys a new pack; the old one keeps its last unit for a 1-unit call
    const big = (await (await w.credit({ bodySha256: HASH, sealedBytes: 1_050_000 })).json()) as AiGrant;
    expect(big.packId).not.toBe(eleventh.packId);
    const small = (await (await w.credit(oneUnit)).json()) as AiGrant;
    expect(small.packId).toBe(eleventh.packId);
    expect(w.paidPacks()).toBe(3);
    expect(await w.aiBudget.spentToday()).toBe(3n * PACK);
    expect(await w.total.spent()).toBe(3n * PACK);
  });

  it("questions at once share one purchase", async () => {
    const w = await aiWorld();
    const answers = await Promise.all([1, 2, 3, 4].map(() => w.credit(oneUnit)));
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(w.paidPacks()).toBe(1);
    expect(w.relay.packs()[0]).toMatchObject({ issued: 4 });
  });

  it("size limits and bad bodies", async () => {
    const w = await aiWorld();
    expect((await w.credit({ bodySha256: HASH, sealedBytes: AI_SEALED_MAX + 1 })).status).toBe(413);
    expect((await w.credit({ bodySha256: HASH, sealedBytes: AI_SEALED_MAX })).status).toBe(200);
    expect((await w.credit({ bodySha256: HASH.toUpperCase().replace("0X", "0x"), sealedBytes: 10 })).status).toBe(400);
    expect((await w.credit({ bodySha256: HASH.slice(2), sealedBytes: 10 })).status).toBe(400);
    expect((await w.credit({ bodySha256: HASH, sealedBytes: 1.5 })).status).toBe(400);
    expect((await w.credit({ bodySha256: HASH, sealedBytes: 10, extra: 1 })).status).toBe(400);
    expect((await w.credit("not json")).status).toBe(400);
    expect((await w.credit({ bodySha256: HASH, sealedBytes: 10, pad: "x".repeat(2000) })).status).toBe(413);
    expect((await w.sealed(new Uint8Array(AI_SEALED_MAX + 1))).status).toBe(413);
    expect((await w.sealed(new Uint8Array(0))).status).toBe(400);
  });
});

describe("the caps", () => {
  it("per visitor per hour (an IPv6 visitor by its /64), then all visitors together per hour", async () => {
    const w = await aiWorld({ perClient: 3, perHour: 6 });
    for (let i = 0; i < 3; i++) expect((await w.credit(oneUnit)).status).toBe(200);
    const refused = await w.credit(oneUnit);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(3000);
    w.setClient("2001:db8:1:2::1");
    expect((await w.credit(oneUnit)).status).toBe(200);
    w.setClient("2001:db8:1:2:ffff::9");
    expect((await w.credit(oneUnit)).status).toBe(200);
    w.setClient("2001:db8:1:2::77");
    expect((await w.credit(oneUnit)).status).toBe(200);
    w.setClient("2001:db8:1:2::78");
    expect((await w.credit(oneUnit)).status).toBe(429); // the /64 has had 3
    w.setClient("198.51.100.9");
    const hour = await w.credit(oneUnit);
    expect(hour.status).toBe(429); // 6 issued this hour, all visitors together
    expect(((await hour.json()) as { error: string }).error).toMatch(/this hour/);
    w.advance(3_600_001);
    expect((await w.credit(oneUnit)).status).toBe(200);
  });

  it("the hourly windows count size units: a question over 1 MB counts twice (review of 5/12, finding 4)", async () => {
    const w = await aiWorld({ perClient: 3, perHour: 5 });
    const big = { bodySha256: HASH, sealedBytes: 1_050_000 };
    expect((await w.credit(big)).status).toBe(200); // 2 of the visitor's 3
    expect((await w.credit(big)).status).toBe(429); // 4 > 3
    expect((await w.credit(oneUnit)).status).toBe(200); // 3 of 3
    expect((await w.credit(oneUnit)).status).toBe(429);
    w.setClient("198.51.100.30");
    expect((await w.credit(big)).status).toBe(200); // all visitors: 3 + 2 = 5 units, the hour's cap
    const hour = await w.credit(oneUnit);
    expect(hour.status).toBe(429); // 6 > 5
    expect(((await hour.json()) as { error: string }).error).toMatch(/this hour/);
    // 40 two-unit credits an hour can no longer burn 80 units: what was issued is what was counted
    expect(w.relay.packs().reduce((sum, p) => sum + p.issued, 0)).toBe(5);
  });

  it("a failed purchase or signature is a 503 with a short Retry-After, never a 502 or 500 (review of 5/12, finding 3)", async () => {
    const down = await aiWorld({
      wrap: (inner) => (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input instanceof Request ? input.url : input).endsWith("/v1/credits")) throw new Error("connection reset");
        return inner(input, init);
      }) as typeof globalThis.fetch,
    });
    const refused = await down.credit(oneUnit);
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("30");
    const unsigned = await aiWorld({ signMessage: async () => Promise.reject(new Error("no signer")) });
    const response = await unsigned.credit(oneUnit);
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("30");
  });

  it("the AI's day cap: 503 once its packs are bought, nothing more signed; a new UTC day starts again", async () => {
    const w = await aiWorld({ daily: 300_000n });
    for (let i = 0; i < 20; i++) expect((await w.credit(oneUnit)).status).toBe(200);
    const spent = await w.credit(oneUnit);
    expect(spent.status).toBe(503);
    expect(((await spent.json()) as { error: string }).error).toContain(AI_DAY_REFUSAL);
    expect(w.sign).toHaveBeenCalledTimes(2);
    expect(await w.aiBudget.spentToday()).toBe(300_000n);
    const file = JSON.parse(await readFile(join(w.dir, "ai-budget.json"), "utf8")) as { version: number; days: Record<string, string> };
    expect(Object.values(file.days)).toEqual(["300000"]);
  });

  it("the AI never pushes the demo's total past its cap (2 USDC): refused, and its day gives the amount back", async () => {
    const w = await aiWorld();
    // the trapped-skill runs already spent 1.90 USDC of the 2
    for (let i = 0; i < 38; i++) expect((await w.total.reserve(50_000n)).allowed).toBe(true);
    const response = await w.credit(oneUnit);
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: string }).error).toMatch(/demo budget is spent/);
    expect(w.sign).not.toHaveBeenCalled();
    expect(await w.total.spent()).toBe(1_900_000n);
    expect(await w.aiBudget.spentToday()).toBe(0n);
    // and the trapped skill's own per-run cap is unchanged (0.05)
    expect((await w.total.reserve(60_000n)).allowed).toBe(false);
  });

  it("no setting puts the AI's day above the total, or buys an unpriced model", () => {
    expect(() => loadConfig({ DEMO_RUNNER_AI_DAILY_USDC: "3" })).toThrow(/at most DEMO_RUNNER_TOTAL_USDC/);
    expect(() => loadConfig({ DEMO_RUNNER_AI_MODEL: "some/other-model" })).toThrow(/prices/);
    const config = loadConfig({});
    expect(config).toMatchObject({ gatewayUrl: null, aiModel: DEFAULT_AI_MODEL, aiPackPrice: 150_000n, aiDailyCap: 750_000n, aiPerClient: 8, aiPerHour: 40 });
    expect(loadConfig({ DEMO_RUNNER_GATEWAY_URL: "https://gw.example/" }).gatewayUrl).toBe("https://gw.example");
    expect(() => loadConfig({ DEMO_RUNNER_GATEWAY_URL: "http://gw.example" })).toThrow(/https/);
  });
});

describe("I16 and I1 before any payment", () => {
  it("a pack whose payTo is not the admitted inference key (and its agentWallet) is refused: nothing signed, nothing counted", async () => {
    const w = await aiWorld({ payTo: SKILL_ACCOUNT, perClient: 1 });
    const response = await w.credit(oneUnit);
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: string }).error).toMatch(/I16/);
    expect(w.sign).not.toHaveBeenCalled();
    expect(await w.aiBudget.spentToday()).toBe(0n);
    expect(await w.total.spent()).toBe(0n);
    // the refused question did not count against the visitor
    expect((await w.credit(oneUnit)).status).toBe(503);
  });

  it("a gateway not admitted now: 503 on credit and on relay; not configured: 503", async () => {
    const w = await aiWorld({ admitted: false });
    const response = await w.credit(oneUnit);
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: string }).error).toMatch(/not admitted/);
    expect(w.sign).not.toHaveBeenCalled();
    // the refusal is kept 30 s: health polled meanwhile reads nothing more on Hedera
    const reads = w.toGateway.mock.calls.length;
    for (let i = 0; i < 5; i++) await w.app.request("/ai/health");
    expect(w.toGateway.mock.calls.length).toBe(reads);
    w.advance(30_001);
    await w.app.request("/ai/health");
    expect(w.toGateway.mock.calls.length).toBe(reads + 1);
    const off = await aiWorld({ configured: false });
    expect((await off.credit(oneUnit)).status).toBe(503);
    expect((await off.sealed(new Uint8Array([1, 2, 3]))).status).toBe(503);
    expect(await (await off.app.request("/ai/health")).json()).toMatchObject({ ok: true, configured: false, model: null, gateway: null, payer: null, unitUsdc: "0.015" });
  });
});

describe("POST /ai/sealed: the relay", () => {
  it("relays twice per credit within 3 minutes, never without a credit", async () => {
    const w = await aiWorld();
    expect((await w.sealed(new Uint8Array([1, 2, 3]))).status).toBe(429);
    expect(w.toGateway.mock.calls.length).toBe(0);
    const { message } = await ask(w, "q", "f");
    expect((await w.sealed(message.sealed.message)).status).toBe(200);
    // the one retry of the same bytes is relayed too (the real gateway answers its kept answer)
    expect((await w.sealed(message.sealed.message)).status).toBe(200);
    expect((await w.sealed(message.sealed.message)).status).toBe(429);
    // a credit's relays expire after 3 minutes
    const late = await ask(w, "q2", "f");
    w.advance(180_001);
    expect((await w.sealed(late.message.sealed.message)).status).toBe(429);
    // a body larger than the size its credit was issued for is not relayed
    await w.credit(oneUnit);
    expect((await w.sealed(new Uint8Array(1_020_000))).status).toBe(413);
  });

  it("passes status, body and only Content-Type, Retry-After and X-Credit-Refused", async () => {
    const answer = new Uint8Array([9, 8, 7, 6]);
    const w = await aiWorld({
      wrap: (inner) => (async (input: string | URL | Request, init?: RequestInit) => {
        if (!String(input instanceof Request ? input.url : input).endsWith("/sealed/v1")) return inner(input, init);
        return new Response(answer, { status: 503, headers: { "content-type": "application/octet-stream", "retry-after": "5", "x-credit-refused": "busy", "set-cookie": "a=b", "x-machine": "secret-ish", "payment-response": "x" } });
      }) as typeof globalThis.fetch,
    });
    await w.credit(oneUnit);
    const response = await w.sealed(new Uint8Array([1, 2, 3]));
    expect(response.status).toBe(503);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(answer);
    expect(Object.fromEntries(response.headers)).toEqual({ "content-type": "application/octet-stream", "retry-after": "5", "x-credit-refused": "busy" });
  });

  it("a 402 is passed through and never paid; its units-left count corrects the pack down", async () => {
    const w = await aiWorld({
      wrap: (inner) => (async (input: string | URL | Request, init?: RequestInit) => {
        if (!String(input instanceof Request ? input.url : input).endsWith("/sealed/v1")) return inner(input, init);
        return new Response(JSON.stringify({ error: "payment required" }), {
          status: 402,
          headers: { "content-type": "application/json", "PAYMENT-REQUIRED": "eyJ4NDAyVmVyc2lvbiI6Mn0=", "x-credit-refused": "credit pack has 3 units left, this call needs 4 (one per started MB): buy a new pack" },
        });
      }) as typeof globalThis.fetch,
    });
    await w.credit(oneUnit);
    expect(w.sign).toHaveBeenCalledTimes(1); // the pack
    const response = await w.sealed(new Uint8Array([1, 2, 3]));
    expect(response.status).toBe(402);
    expect(response.headers.get("payment-required")).toBeNull();
    expect(response.headers.get("x-credit-refused")).toMatch(/3 units left/);
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.toGateway.mock.calls.filter(([input]) => String(input).endsWith("/sealed/v1"))).toHaveLength(1);
    // one visitor's report (and its retry) changes nothing: the runner cannot read which token it sealed
    await w.sealed(new Uint8Array([1, 2, 3]));
    expect(w.relay.packs()[0]).toMatchObject({ requests: 10, issued: 1 });
    // a second visitor whose credit came from the same pack says the same: the count follows it down
    w.setClient("198.51.100.20");
    await w.credit(oneUnit);
    expect((await w.sealed(new Uint8Array([1, 2, 3]))).status).toBe(402);
    expect(w.relay.packs()[0]).toMatchObject({ requests: 10, issued: 7 });
    expect(w.sign).toHaveBeenCalledTimes(1);
  });

  it("one visitor relaying an old, used-up pack's token cannot retire the fresh packs (review of 5/12, finding 2)", async () => {
    // the real gateway checks the old pack's proof, then answers "used up": the runner cannot tell which pack
    const w = await aiWorld({
      perClient: 8,
      perHour: 40,
      wrap: (inner) => (async (input: string | URL | Request, init?: RequestInit) => {
        if (!String(input instanceof Request ? input.url : input).endsWith("/sealed/v1")) return inner(input, init);
        return new Response("{}", { status: 402, headers: { "x-credit-refused": "credit pack used up" } });
      }) as typeof globalThis.fetch,
    });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await w.credit(oneUnit)).status);
      for (let k = 0; k < 2; k++) expect((await w.sealed(new Uint8Array([1, 2, 3]))).status).toBe(402);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200]);
    // one pack paid, 6 of its 10 units issued: the visitor spent what it was given, nothing more
    expect(w.paidPacks()).toBe(1);
    expect(await w.aiBudget.spentToday()).toBe(PACK);
    expect(w.relay.packs()).toEqual([expect.objectContaining({ requests: 10, issued: 6 })]);
  });

  it("a gateway that does not answer within the limit: 504", async () => {
    const w = await aiWorld({
      relayTimeoutMs: 50,
      wrap: (inner) => (async (input: string | URL | Request, init?: RequestInit) => {
        if (!String(input instanceof Request ? input.url : input).endsWith("/sealed/v1")) return inner(input, init);
        return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      }) as typeof globalThis.fetch,
    });
    await w.credit(oneUnit);
    const response = await w.sealed(new Uint8Array([1, 2, 3]));
    expect(response.status).toBe(504);
  });
});

describe("through a real HTTP server", () => {
  it("a slow answer (the model thinking) is relayed whole: the visitor's open connection does not cut the relay", async () => {
    const w = await aiWorld({
      wrap: (inner) => (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input instanceof Request ? input.url : input).endsWith("/sealed/v1")) await new Promise((r) => setTimeout(r, 300));
        return inner(input, init);
      }) as typeof globalThis.fetch,
    });
    const server = await startDemoRunner({ sealed: null, budget: w.total, account: PAYER_ACCOUNT, attackerOrigin: "http://127.0.0.1:1", secrets: [DEMO_KEY], port: 0, ai: w.ai });
    try {
      const body = { model: DEFAULT_AI_MODEL, messages: [{ role: "user", content: "hi" }] };
      const creditResponse = await fetch(`${server.origin}/ai/credit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bodySha256: hashBody(JSON.stringify(body)), sealedBytes: 10_000 }) });
      expect(creditResponse.status).toBe(200);
      const grant = (await creditResponse.json()) as AiGrant;
      const message = await sealInner(w.gateway.hpke.publicKey, { v: 1, method: "POST", path: "/v1/chat/completions", headers: { "x-credit-token": grant.token, "x-credit-proof": grant.proof }, body });
      const response = await fetch(`${server.origin}/ai/sealed`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: message.sealed.message as Uint8Array<ArrayBuffer> });
      expect(response.status).toBe(200);
      const inner = await openInner(message, new Uint8Array(await response.arrayBuffer()));
      expect(inner.body).toEqual({ echo: body });
      expect(w.gate.log.proofs).toEqual([true]);
    } finally {
      await server.close();
    }
  });
});

describe("health and secrecy", () => {
  it("GET /ai/health: public values only", async () => {
    const w = await aiWorld();
    await w.credit(oneUnit);
    const health = await (await w.app.request("/ai/health")).json();
    expect(health).toEqual({
      ok: true,
      configured: true,
      model: DEFAULT_AI_MODEL,
      gateway: { address: w.gateway.address, role: "inference" },
      payer: { account: PAYER_ACCOUNT, address: PAYER },
      unitUsdc: "0.015",
      today: { spentUsdc: "0.15", capUsdc: "0.75" },
      perClient: { max: 1000, windowSeconds: 3600 },
    });
  });

  it("the demo key never appears in an answer or a log, even when signing fails", async () => {
    const log = vi.spyOn(console, "log");
    const err = vi.spyOn(console, "error");
    const w = await aiWorld({ signMessage: async () => Promise.reject(new Error(`cannot sign with ${DEMO_KEY}`)) });
    const texts = [
      await (await w.credit(oneUnit)).text(),
      await (await w.credit({ bodySha256: "bad", sealedBytes: 1 })).text(),
      await (await w.sealed(new Uint8Array([1]))).text(),
      await (await w.app.request("/ai/health")).text(),
    ];
    const good = await aiWorld();
    texts.push(await (await good.credit(oneUnit)).text(), await (await good.sealed(new Uint8Array([1, 2]))).text());
    const needle = DEMO_KEY.slice(2, 22);
    for (const t of texts) expect(t.toLowerCase()).not.toContain(needle);
    for (const call of [...log.mock.calls, ...err.mock.calls]) expect(String(call).toLowerCase()).not.toContain(needle);
    log.mockRestore();
    err.mockRestore();
  });
});
