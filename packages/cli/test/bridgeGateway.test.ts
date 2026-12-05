/**
 * Long coding sessions end to end: the real bridge (its HTTP app, the gateway client, the x402
 * payer with I11 and I16, the sealed format, the receipt check) against the real gateway
 * (`installGateway` on the kit's `Machine`, built with `GATEWAY_MACHINE_LIMITS` as in production),
 * with a fake model provider, a mock facilitator and fake chain reads. Nothing touches a network.
 */
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { AI_REQUEST_MAX_BYTES, aiSizeUnits, BridgeStatusSchema, sealedBytesOf, type BridgeStatus } from "@am/sdk";
import { CostMeter, createLogger, createMachineKeys, createMockAttester, Machine, PaymentGate } from "@am/enclave-kit";
import { createMockAdmission, createMockErc8004, createMockFacilitator, createMockHedera, createMockPayers, createMockRegistryOperator } from "@am/enclave-kit/testing";
import { CreditBook, GATEWAY_MACHINE_LIMITS, installGateway, ProviderBudget, ProviderGuard, type ProviderSession } from "@am/gateway";
import type { ClientHederaSigner } from "@x402/hedera";
import { keccak256, toBytes } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChainReads } from "../src/chain.ts";
import { configPath, envName, resolveConfig } from "../src/config.ts";
import { createBridgeRuntime } from "../src/bridge/up.ts";
import { createX402Payer } from "../src/payments.ts";
import { createFileSpendGuard } from "../src/spend.ts";
import { tempDir, testAccount, TEST_AUTH, TEST_LOCAL_TOKEN } from "./helpers.ts";

const GATEWAY_URL = "https://gateway.example";
const PAYER_ACCOUNT = "0.0.8123";
const FLASH = "deepseek/deepseek-v4.1-flash-1017";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

/** RedPill behind a fake ACI check: every request is recorded, every answer has a receipt id. */
function fakeProvider() {
  const self = {
    calls: [] as Array<{ url: string; bytes: number; messages: number }>,
    /** While set, answers wait until `release()`. */
    held: null as null | Array<() => void>,
    /** The next answers' HTTP status (a refusal the provider does not bill: 400). */
    status: 200,
    release() {
      for (const resolve of (self.held ?? []).splice(0)) resolve();
      self.held = null;
    },
    async verify(): Promise<{ ok: true; session: ProviderSession }> {
      const verifiedAt = Date.now();
      return {
        ok: true,
        session: {
          check: { provider: "redpill", verifiedAt, expiresAt: verifiedAt + 3_600_000, reportHash: keccak256(toBytes("report")), composeHash: "ab".repeat(32), verdict: "VERIFIED (4 pass)" },
          async fetch(url, init) {
            const text = String(init?.body);
            self.calls.push({ url, bytes: Buffer.byteLength(text), messages: (JSON.parse(text) as { messages: unknown[] }).messages.length });
            const waiting = self.held;
            if (waiting !== null) await new Promise<void>((resolve) => waiting.push(resolve));
            if (self.status !== 200) return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "refused" } }), { status: self.status });
            const answer = { id: "msg_1", type: "message", role: "assistant", model: FLASH, content: [{ type: "text", text: "Done." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 2_000_000, output_tokens: 10 } };
            return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json", "x-receipt-id": `rcpt-${self.calls.length}` } });
          },
          async verifyReceipt() {
            return { ok: true, detail: "VERIFIED" };
          },
        },
      };
    },
  };
  return self;
}

async function world(options: { budget?: ProviderBudget; env?: Record<string, string>; intercept?: (request: Request) => Response | null } = {}) {
  const payer = testAccount("long-session payer");
  const payerAddress = payer.address.toLowerCase() as `0x${string}`;
  const keys = await createMachineKeys();
  const log = createLogger({ sink: () => {} });
  const facilitator = createMockFacilitator();
  const verify = facilitator.verify.bind(facilitator);
  const settle = facilitator.settle.bind(facilitator);
  // each signed transfer is distinct (`mock-ok#n`, so two payments are not one replayed); the mock accepts `mock-ok`
  const mockTx = (payload: { payload: Record<string, unknown> }) => ({ ...payload.payload, transaction: String(payload.payload["transaction"]).split("#")[0], payer: PAYER_ACCOUNT });
  facilitator.verify = async (payload, requirements) => verify({ ...payload, payload: mockTx(payload) }, requirements);
  facilitator.settle = async (payload, requirements) => settle({ ...payload, payload: mockTx(payload) }, requirements);
  let machine: Machine | null = null;
  machine = await Machine.create(
    {
      role: "inference",
      imageVersion: "0.1.0-test",
      publicUrl: GATEWAY_URL,
      enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
      identity: { name: "test gateway", description: "A gateway in a test.", services: [] },
      pollMs: { funding: 5, admission: 5, retry: 5 },
      maxInFlightPerPayer: 20,
      ...GATEWAY_MACHINE_LIMITS,
    },
    {
      keys,
      attester: createMockAttester(),
      hedera: createMockHedera(),
      admission: createMockAdmission(true),
      erc8004: createMockErc8004({ owner: keys.address }),
      registry: createMockRegistryOperator(),
      payments: new PaymentGate({ facilitators: [facilitator], payTo: () => machine?.payTo ?? null, log }),
      payers: createMockPayers({ [PAYER_ACCOUNT]: payerAddress }),
      log,
    },
  );
  machines.push(machine);
  const provider = fakeProvider();
  // served through the gateway's front door, as in production (it meters the sealed body: the price by size)
  const front = installGateway({ machine, guard: new ProviderGuard({ verifier: provider, retryMs: 0 }), credits: new CreditBook({ machine: keys.address, signer: keys.account }), costs: new CostMeter(), log, upstream: { baseURL: "https://api.redpill.ai/v1", apiKey: "rp-test-key-not-real" }, ...(options.budget ? { budget: options.budget } : {}) });
  await machine.start();
  const gateway = machine;

  // The chain: the gateway's key admitted for inference, its ERC-8004 wallet (212 is the mock's first id).
  const reads: ChainReads = {
    chainId: async () => 296,
    isAdmitted: async (address, role) => address.toLowerCase() === keys.address && role === "inference",
    admissionOf: async (address) => (address.toLowerCase() === keys.address ? { hpkeKey: keys.hpkePublicKey, admittedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 86_400 } : null),
    evmAddressOf: async (id) => (id === gateway.payTo ? keys.address : null),
    agentWalletOf: async (id) => (id === 212n ? keys.address : null),
    skillLatest: async () => null,
    skillGet: async () => null,
    receiptUsed: async () => false,
    averageRatingX100: async () => 0n,
  };

  // HTTP to the gateway goes to its app; every request is counted.
  const requests: Array<{ method: string; path: string }> = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push({ method: request.method, path: new URL(request.url).pathname });
    return options.intercept?.(request) ?? front.fetch(request);
  }) as typeof globalThis.fetch;

  const home = await tempDir();
  const configDir = join(home, "cfg");
  const config = await resolveConfig({ env: { HOME: home, [envName("CONFIG_DIR")]: configDir, [envName("GATEWAY_URL")]: GATEWAY_URL, ...options.env }, home });
  let signed = 0;
  const sign = vi.fn(async () => `mock-ok#${++signed}`);
  const signer: ClientHederaSigner = { accountId: PAYER_ACCOUNT, createPartiallySignedTransferTransaction: sign };
  const guard = createFileSpendGuard({ path: configPath(configDir, "spend"), caps: config.caps });
  const proofs = vi.fn((message: string) => payer.signMessage({ message }));
  const runtime = createBridgeRuntime(config, {
    localToken: TEST_LOCAL_TOKEN,
    fetch: fetchFn,
    reads,
    accountOf: async () => gateway.payTo,
    getPayer: async () => ({ payer: createX402Payer({ signer, guard, payToReads: reads, fetch: fetchFn }), address: payerAddress, accountId: PAYER_ACCOUNT, signMessage: proofs }),
  });
  const host = `127.0.0.1:${config.bridgePort}`;
  const post = (path: string, text: string, headers: Record<string, string> = {}, signal?: AbortSignal) =>
    runtime.app.request(path, { method: "POST", headers: { ...TEST_AUTH, host, "content-type": "application/json", "anthropic-version": "2023-06-01", ...headers }, body: text, ...(signal ? { signal } : {}) });
  const status = async (): Promise<BridgeStatus> => BridgeStatusSchema.parse(await (await runtime.app.request("/local/status", { headers: { ...TEST_AUTH, host } })).json());
  const packs = async (): Promise<number[]> => {
    const text = await readFile(configPath(configDir, "credits"), "utf8").catch(() => null);
    return text === null ? [] : (JSON.parse(text) as { credits: Array<{ remaining: number }> }).credits.map((c) => c.remaining);
  };
  // receipts checked by the bridge (signer, payer, request, and the amount of the call's size)
  const receipts = () => ({ checked: runtime.gateway.status().receiptsChecked, problems: runtime.gateway.status().receiptProblems });
  return { gateway, provider, facilitator, requests, sign, proofs, post, status, packs, receipts, configDir };
}

/** A /v1/messages request of about `bytes` bytes of JSON (one long message). */
const sized = (bytes: number, model: string = FLASH) => JSON.stringify({ model, max_tokens: 1024, messages: [{ role: "user", content: "x".repeat(bytes) }] });

/** A coding agent's history of about `megabytes` MB of JSON (many turns of code). */
function history(megabytes: number): string {
  const turn = "export const value = computeSomething(input, options); // a line of code\n".repeat(1000);
  const messages: Array<{ role: string; content: string }> = [];
  let size = 0;
  while (size < megabytes * 1_000_000) {
    messages.push({ role: messages.length % 2 === 0 ? "user" : "assistant", content: turn });
    size += JSON.stringify(turn).length + 32;
  }
  return JSON.stringify({ model: FLASH, max_tokens: 1024, messages });
}

describe("a long coding session through the bridge and the gateway", () => {
  it("an 8 MB /v1/messages request goes through, paid by one credit like any call; a 13 MB one gets 413 before anything is paid", async () => {
    const w = await world();
    const eight = history(8);
    expect(eight.length).toBeGreaterThan(8_000_000);
    const response = await w.post("/v1/messages", eight);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ type: "message", content: [{ type: "text", text: "Done." }] });
    // the provider got the whole history, once
    expect(w.provider.calls).toHaveLength(1);
    expect(w.provider.calls[0]!.messages).toBe((JSON.parse(eight) as { messages: unknown[] }).messages.length);
    expect(w.provider.calls[0]!.bytes).toBeGreaterThan(8_000_000);
    // one pack bought (0.15 USDC for 10 units): the 8 MB history took 8 of them
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(await w.packs()).toEqual([2]);
    expect(w.receipts()).toEqual({ checked: 1, problems: 0 });
    const after8 = await w.status();
    expect(after8.spend.spentToday).toBe("0.15");
    expect(after8.leaks.sentInClearToUnverifiedBytes).toBe(0);
    expect(after8.leaks.sentEncryptedToVerifiedBytes).toBeGreaterThan(8_000_000);
    const sealedBefore = w.requests.filter((r) => r.path === "/sealed/v1").length;
    const verifiedBefore = w.facilitator.verified.length;

    const thirteen = history(13);
    expect(thirteen.length).toBeGreaterThan(AI_REQUEST_MAX_BYTES);
    const refused = await w.post("/v1/messages", thirteen);
    expect(refused.status).toBe(413);
    expect(await refused.json()).toMatchObject({ type: "error", error: { type: "request_too_large" } });
    // nothing sent to the gateway, nothing signed or paid, nothing counted
    expect(w.requests.filter((r) => r.path === "/sealed/v1").length).toBe(sealedBefore);
    expect(w.facilitator.verified.length).toBe(verifiedBefore);
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.provider.calls).toHaveLength(1);
    const after13 = await w.status();
    expect(after13.spend.spentToday).toBe("0.15");
    expect(after13.leaks).toEqual(after8.leaks);
  }, 120_000);

  it("count_tokens on the same history is answered by the bridge alone", async () => {
    const w = await world();
    const response = await w.post("/v1/messages/count_tokens", history(8));
    expect(response.status).toBe(200);
    expect((await response.json()) as { input_tokens: number }).toEqual({ input_tokens: expect.any(Number) });
    expect(w.requests).toEqual([]);
    expect(w.provider.calls).toHaveLength(0);
    expect(w.sign).not.toHaveBeenCalled();
  }, 60_000);
});

describe("price by size, the same at the bridge and at the gateway", () => {
  it("a 0.5 MB call takes one unit of the pack; a 3.2 MB call four; each receipt's amount is the price of its size", async () => {
    const w = await world();
    expect((await w.post("/v1/messages", sized(500_000))).status).toBe(200);
    expect(await w.packs()).toEqual([9]);
    expect((await w.post("/v1/messages", sized(3_200_000))).status).toBe(200);
    expect(await w.packs()).toEqual([5]);
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.receipts()).toEqual({ checked: 2, problems: 0 });
    expect((await w.status()).spend.spentToday).toBe("0.15");
  }, 60_000);

  it("a call larger than what is left buys a new pack; the old one is kept for smaller calls", async () => {
    const w = await world();
    expect((await w.post("/v1/messages", sized(3_200_000))).status).toBe(200);
    // 6.5 MB: 7 units, 6 left
    expect((await w.post("/v1/messages", sized(6_500_000))).status).toBe(200);
    expect(w.sign).toHaveBeenCalledTimes(2);
    expect((await w.packs()).sort()).toEqual([3, 6]);
    // a small call uses the pack that has just enough
    expect((await w.post("/v1/messages", sized(1000))).status).toBe(200);
    expect((await w.packs()).sort()).toEqual([2, 6]);
    expect(w.receipts()).toEqual({ checked: 3, problems: 0 });
    expect(w.sign).toHaveBeenCalledTimes(2);
  }, 60_000);

  it("a 12 MB GLM-5.3 call (0.60 USDC) is refused by the 0.20 per-call cap before anything is signed, with how to raise it", async () => {
    const w = await world();
    const body = sized(11_900_000, "z-ai/glm-5.3");
    expect(aiSizeUnits(sealedBytesOf(body.length + 200))).toBe(12);
    const response = await w.post("/v1/messages", body);
    expect(response.status).toBe(402);
    const error = ((await response.json()) as { error: { message: string } }).error.message;
    expect(error).toMatch(/12 size units × 0\.05 USDC = 0\.60 USDC/);
    expect(error).toMatch(/above the per-call cap of 0\.20 USDC \(I11\)\. Nothing was signed or paid/);
    expect(error).toContain(`${envName("CAP_PER_CALL")}=0.60`);
    // nothing signed (neither a payment nor a credit proof), nothing bought, nothing sealed
    expect(w.sign).not.toHaveBeenCalled();
    expect(w.proofs).not.toHaveBeenCalled();
    expect(w.requests.filter((r) => r.path === "/sealed/v1" || r.path === "/v1/credits")).toEqual([]);
    expect(w.provider.calls).toHaveLength(0);
    expect((await w.status()).spend.spentToday).toBe("0.00");
  }, 60_000);

  it("a Flash call larger than a pack (11 units, 0.165 USDC) is paid in one x402 payment of exactly its price", async () => {
    const w = await world();
    const response = await w.post("/v1/messages", sized(11_000_000));
    expect(response.status).toBe(200);
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.requests.filter((r) => r.path === "/v1/credits")).toEqual([]);
    expect(w.facilitator.settled).toHaveLength(1);
    expect((await w.status()).spend.spentToday).toBe("0.165");
    expect(w.receipts()).toEqual({ checked: 1, problems: 0 });
    expect(await w.packs()).toEqual([]);
  }, 60_000);

  it("the gateway's spent provider budget reaches the client as a clear 503 with its reason, nothing paid", async () => {
    const budget = new ProviderBudget({ dailyMicroUsd: 1_000n });
    const held = budget.hold(1_000n);
    if (held.ok) held.hold.settle(1_000n);
    const w = await world({ budget });
    const response = await w.post("/v1/messages", sized(1000));
    expect(response.status).toBe(503);
    const error = ((await response.json()) as { error: { message: string } }).error.message;
    expect(error).toMatch(/the gateway refuses to serve: this gateway's daily model budget .* is spent/);
    expect(w.facilitator.settled).toHaveLength(0);
    expect(w.provider.calls).toHaveLength(0);
  }, 60_000);

  it("GLM-5.3 under the default 0.20 cap: no 0.50 pack is bought, a call of up to 4 units is paid alone at the price of its size", async () => {
    const w = await world();
    expect((await w.post("/v1/messages", sized(1000, "z-ai/glm-5.3"))).status).toBe(200);
    expect((await w.post("/v1/messages", sized(3_200_000, "z-ai/glm-5.3"))).status).toBe(200);
    expect(w.requests.filter((r) => r.path === "/v1/credits")).toEqual([]);
    expect(w.facilitator.settled).toHaveLength(2);
    expect((await w.status()).spend.spentToday).toBe("0.25");
    expect(w.receipts()).toEqual({ checked: 2, problems: 0 });
    expect(await w.packs()).toEqual([]);
  }, 60_000);

  it("GLM-5.3 at 5 units: the advice is the size price, and following it lets the call through (paid alone, no pack)", async () => {
    const refused = await world();
    const body = sized(4_500_000, "z-ai/glm-5.3");
    const response = await refused.post("/v1/messages", body);
    expect(response.status).toBe(402);
    expect(((await response.json()) as { error: { message: string } }).error.message).toContain("wallet caps --per-call 0.25");
    const raised = await world({ env: { [envName("CAP_PER_CALL")]: "0.25" } });
    expect((await raised.post("/v1/messages", body)).status).toBe(200);
    expect(raised.requests.filter((r) => r.path === "/v1/credits")).toEqual([]);
    expect((await raised.status()).spend.spentToday).toBe("0.25");
  }, 60_000);

  it("a pack whose last units are in flight is kept when another call buys a pack, so a failed call gets them back", async () => {
    const w = await world();
    w.provider.held = [];
    // 9.5 MB: the whole pack (10 units), held at the provider
    const big = w.post("/v1/messages", sized(9_500_000));
    while (w.provider.calls.length < 1) await new Promise((r) => setTimeout(r, 5));
    expect(await w.packs()).toEqual([0]);
    // meanwhile a small call buys a second pack; the first, empty but in flight, stays
    w.provider.status = 400;
    const small = w.post("/v1/messages", sized(1000));
    while (w.provider.calls.length < 2) await new Promise((r) => setTimeout(r, 5));
    w.provider.release();
    expect((await big).status).toBe(400);
    expect((await small).status).toBe(400);
    // neither failed call was paid: both packs whole
    expect((await w.packs()).sort((a, b) => a - b)).toEqual([10, 10]);
    expect(w.sign).toHaveBeenCalledTimes(2);
  }, 60_000);

  it("a client that hangs up mid-answer still spends its credit unit: the pack was paid in advance, so the gateway charges the answer and settles nothing more (docs/load.md)", async () => {
    const w = await world();
    expect((await w.post("/v1/messages", sized(1000))).status).toBe(200);
    expect(await w.packs()).toEqual([9]);
    w.provider.held = [];
    const client = new AbortController();
    const call = Promise.resolve(w.post("/v1/messages", sized(1000), {}, client.signal)).catch(() => null);
    while (w.provider.calls.length < 2) await new Promise((r) => setTimeout(r, 5));
    client.abort();
    w.provider.release();
    await call;
    await new Promise((r) => setTimeout(r, 50));
    // since 5/12 (gwvc), a credit pack is paid in advance: the gateway charges an abandoned answer
    // as if its caller had stayed (the kit's chargedWhenCallerGone), so the unit is spent (8 left),
    // and the gateway settled nothing more than the pack
    expect(await w.packs()).toEqual([8]);
    expect(w.facilitator.settled).toHaveLength(1);
    expect((await w.post("/v1/messages", sized(1000))).status).toBe(200);
    expect(await w.packs()).toEqual([7]);
  }, 60_000);

  it("a call that fails before it is sent (the leak counter cannot write) gives its credit units back (docs/load.md)", async () => {
    const w = await world();
    expect((await w.post("/v1/messages", sized(1000))).status).toBe(200);
    expect(await w.packs()).toEqual([9]);
    // the leak counter's file cannot be read: the call stops before anything is sent
    const leaks = configPath(w.configDir, "leaks");
    await rm(leaks, { force: true });
    await mkdir(leaks);
    const failed = await w.post("/v1/messages", sized(1000));
    expect(failed.status).toBe(502);
    expect(w.provider.calls).toHaveLength(1);
    expect(await w.packs()).toEqual([9]);
    await rm(leaks, { recursive: true, force: true });
    expect((await w.post("/v1/messages", sized(1000))).status).toBe(200);
    expect(await w.packs()).toEqual([8]);
  }, 60_000);

  it("a gateway that refuses every pack: one call buys two packs at most, then a clear error", async () => {
    const w = await world({ intercept: (request) => (new URL(request.url).pathname === "/sealed/v1" ? new Response("{}", { status: 402, headers: { "x-credit-refused": "unknown credit pack" } }) : null) });
    const response = await w.post("/v1/messages", sized(1000));
    expect(response.status).toBe(402);
    expect(((await response.json()) as { error: { message: string } }).error.message).toMatch(/refused 2 credit packs for this call \(unknown credit pack\); nothing more is paid/);
    expect(w.requests.filter((r) => r.path === "/v1/credits" && r.method === "POST").length).toBeLessThanOrEqual(4);
    expect(w.sign).toHaveBeenCalledTimes(2);
    expect((await w.status()).spend.spentToday).toBe("0.30");
  }, 60_000);
});
