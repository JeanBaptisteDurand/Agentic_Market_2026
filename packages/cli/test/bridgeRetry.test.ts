/**
 * The bridge sends the same sealed bytes once more after a network error (docs/contracts/enclave-api.md,
 * "A charged answer lost on the way"; security review, goal 5, remains 4), end to end against the
 * real gateway (`installGateway` on the kit's `Machine`, `GATEWAY_MACHINE_LIMITS` as in production),
 * with a fake model provider, a mock facilitator and fake chain reads. The line between the bridge's
 * gateway client and the gateway is a test transport that can drop a call before it arrives, after
 * the gateway answered (and charged), or halfway through the answer's body.
 *
 * What must hold: the resend carries exactly the bytes first sent, never a payment header; the
 * gateway's kept answer is served with nothing run, settled or consumed again; a `402` on the
 * resend is never paid; a client that hung up gets no resend.
 */
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { CostMeter, createLogger, createMachineKeys, createMockAttester, Machine, PaymentGate } from "@am/enclave-kit";
import { createMockAdmission, createMockErc8004, createMockFacilitator, createMockHedera, createMockPayers, createMockRegistryOperator } from "@am/enclave-kit/testing";
import { CreditBook, GATEWAY_MACHINE_LIMITS, installGateway, ProviderGuard, type ProviderSession } from "@am/gateway";
import type { ClientHederaSigner } from "@x402/hedera";
import { keccak256, toBytes } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeError, createGatewayClient } from "../src/bridge/gateway.ts";
import type { ChainReads } from "../src/chain.ts";
import { configPath } from "../src/config.ts";
import { createLeakCounter, createReceiptStore } from "../src/ledger.ts";
import { createX402Payer } from "../src/payments.ts";
import { createFileSpendGuard } from "../src/spend.ts";
import { tempDir, testAccount } from "./helpers.ts";

const GATEWAY_URL = "https://gateway.example";
const PAYER_ACCOUNT = "0.0.8124";
const FLASH = "deepseek/deepseek-v4.1-flash-1017";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

/** One sealed POST as it left the bridge: its bytes and whether it carried a payment. */
type Sent = { bytes: Uint8Array; paid: boolean };

/** What the line does to one sealed POST: pass it, drop it before or after the gateway, or break its answer's body; or a handler of its own (`forward` reaches the gateway). */
type Fate = "pass" | "drop-before" | "drop-after" | "break-body" | Response | ((request: Request, forward: (request: Request) => Promise<Response>) => Promise<Response>);

/** Hands a request to the gateway; the test decides what happens to the n-th sealed POST (0-based). */
type Transport = (sealedIndex: number, sent: Sent) => Fate;

function provider() {
  const self = {
    calls: 0,
    held: null as null | Array<() => void>,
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
          async fetch() {
            self.calls += 1;
            const waiting = self.held;
            if (waiting !== null) await new Promise<void>((resolve) => waiting.push(resolve));
            const answer = { id: "msg_1", type: "message", role: "assistant", model: FLASH, content: [{ type: "text", text: "Done." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 20, output_tokens: 10 } };
            return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json", "x-receipt-id": `rcpt-${self.calls}` } });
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

/** A response whose headers arrive, then whose body breaks halfway. */
async function brokenHalfway(answer: Response): Promise<Response> {
  const whole = new Uint8Array(await answer.arrayBuffer());
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) return controller.error(new TypeError("terminated: other side closed"));
      sent = true;
      controller.enqueue(whole.subarray(0, whole.length >> 1));
    },
  });
  return new Response(body, { status: 200, headers: answer.headers });
}

/** `answerCache: false`: the gateway keeps no charged answer (as when its few minutes ran out, or it was too large to keep). */
async function world(transport: Transport = () => "pass", options: { answerCache?: false } = {}) {
  const payer = testAccount("bridge retry payer");
  const payerAddress = payer.address.toLowerCase() as `0x${string}`;
  const keys = await createMachineKeys();
  const log = createLogger({ sink: () => {} });
  const facilitator = createMockFacilitator();
  const verify = facilitator.verify.bind(facilitator);
  const settle = facilitator.settle.bind(facilitator);
  // each signed transfer is distinct (`mock-ok#n`); the mock accepts `mock-ok`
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
      ...options,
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
  const model = provider();
  const book = new CreditBook({ machine: keys.address, signer: keys.account });
  const front = installGateway({ machine, guard: new ProviderGuard({ verifier: model, retryMs: 0 }), credits: book, costs: new CostMeter(), log, upstream: { baseURL: "https://api.redpill.ai/v1", apiKey: "rp-test-key-not-real" } });
  await machine.start();
  const gateway = machine;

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

  const sealed: Sent[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname !== "/sealed/v1") return front.fetch(request);
    const sent: Sent = { bytes: new Uint8Array(await request.clone().arrayBuffer()), paid: request.headers.has("payment-signature") || request.headers.has("x-payment") };
    sealed.push(sent);
    const fate = transport(sealed.length - 1, sent);
    if (fate instanceof Response) return fate;
    if (typeof fate === "function") return fate(request, async (r) => front.fetch(r));
    if (fate === "drop-before") throw new TypeError("fetch failed: connect ECONNRESET");
    const answer = await front.fetch(request);
    // a client that hung up gets a network error, as a real fetch gives it
    if (request.signal.aborted) throw new DOMException("This operation was aborted", "AbortError");
    if (fate === "drop-after" && answer.status === 200) {
      await answer.arrayBuffer();
      throw new TypeError("fetch failed: socket hang up");
    }
    if (fate === "break-body" && answer.status === 200) return brokenHalfway(answer);
    return answer;
  }) as typeof globalThis.fetch;

  const home = await tempDir();
  const configDir = join(home, "cfg");
  let signed = 0;
  const sign = vi.fn(async () => `mock-ok#${++signed}`);
  const signer: ClientHederaSigner = { accountId: PAYER_ACCOUNT, createPartiallySignedTransferTransaction: sign };
  const guard = createFileSpendGuard({ path: configPath(configDir, "spend"), caps: { perCall: 200_000n, daily: 5_000_000n } });
  const client = createGatewayClient({
    gatewayUrl: GATEWAY_URL,
    gatewayKey: null,
    reads,
    fetch: fetchFn,
    getPayer: async () => ({ payer: createX402Payer({ signer, guard, payToReads: reads, fetch: fetchFn }), address: payerAddress, accountId: PAYER_ACCOUNT, signMessage: (message: string) => payer.signMessage({ message }) }),
    leaks: createLeakCounter(configPath(configDir, "leaks")),
    receipts: createReceiptStore(configPath(configDir, "receipts")),
    creditsPath: configPath(configDir, "credits"),
    perCallCap: 200_000n,
  });
  const packs = async (): Promise<number[]> => {
    const text = await readFile(configPath(configDir, "credits"), "utf8").catch(() => null);
    return text === null ? [] : (JSON.parse(text) as { credits: Array<{ remaining: number }> }).credits.map((c) => c.remaining);
  };
  const ask = (bytes: number, signal?: AbortSignal) => client.complete("/v1/messages", { model: FLASH, max_tokens: 64, messages: [{ role: "user", content: "x".repeat(bytes) }] }, {}, signal);
  /** What the gateway's book says each local pack has left (null: a pack it does not know). */
  const gatewayPacks = async (): Promise<Array<number | null>> => {
    const text = await readFile(configPath(configDir, "credits"), "utf8").catch(() => null);
    const tokens = text === null ? [] : (JSON.parse(text) as { credits: Array<{ token: string }> }).credits.map((c) => c.token);
    return tokens.map((token) => book.remaining((JSON.parse(Buffer.from(token.slice(0, token.lastIndexOf(".")), "base64url").toString("utf8")) as { id: string }).id));
  };
  return { client, model, facilitator, sealed, sign, guard, packs, gatewayPacks, ask, machine: gateway };
}

const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

async function refusal(call: Promise<unknown>): Promise<BridgeError> {
  const error = await call.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(BridgeError);
  return error as BridgeError;
}

describe("a call paid from a credit pack, its line broken", () => {
  it("an answer lost after the gateway charged it: the same bytes once more get the kept answer, one unit spent, nothing run or bought again", async () => {
    const w = await world((n) => (n === 0 ? "drop-after" : "pass"));
    const result = await w.ask(1000);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ content: [{ type: "text", text: "Done." }] });
    expect(result.receipt.ok).toBe(true);
    // two sealed POSTs, byte for byte the same, neither with a payment
    expect(w.sealed).toHaveLength(2);
    expect(same(w.sealed[0]!.bytes, w.sealed[1]!.bytes)).toBe(true);
    expect(w.sealed.map((s) => s.paid)).toEqual([false, false]);
    // run once, one unit taken, the pack bought once and settled once
    expect(w.model.calls).toBe(1);
    expect(await w.packs()).toEqual([9]);
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.facilitator.settled).toHaveLength(1);
    expect(w.client.status().receiptsChecked).toBe(1);
  }, 60_000);

  it("a first copy that never reached the gateway: the resend is served as the call, once", async () => {
    const w = await world((n) => (n === 0 ? "drop-before" : "pass"));
    const result = await w.ask(1000);
    expect(result.status).toBe(200);
    expect(w.sealed).toHaveLength(2);
    expect(same(w.sealed[0]!.bytes, w.sealed[1]!.bytes)).toBe(true);
    expect(w.model.calls).toBe(1);
    expect(await w.packs()).toEqual([9]);
    expect(w.sign).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("an answer whose body breaks halfway: the same bytes once more, the kept answer read whole", async () => {
    const w = await world((n) => (n === 0 ? "break-body" : "pass"));
    const result = await w.ask(1000);
    expect(result.status).toBe(200);
    expect(result.receipt.ok).toBe(true);
    expect(w.sealed).toHaveLength(2);
    expect(same(w.sealed[0]!.bytes, w.sealed[1]!.bytes)).toBe(true);
    expect(w.model.calls).toBe(1);
    expect(await w.packs()).toEqual([9]);
    expect(w.facilitator.settled).toHaveLength(1);
  }, 60_000);

  it("a 402 on the resend is never paid: no new pack, no other bytes, a clear error", async () => {
    const w = await world((n) => (n === 0 ? "drop-before" : new Response("{}", { status: 402, headers: { "x-credit-refused": "spent" } })));
    const error = await refusal(w.ask(1000));
    expect(error.status).toBe(402);
    expect(error.code).toBe("credit-refused");
    expect(error.message).toMatch(/sent again after a network error \(spent\); nothing more is paid/);
    expect(w.sealed).toHaveLength(2);
    expect(same(w.sealed[0]!.bytes, w.sealed[1]!.bytes)).toBe(true);
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.facilitator.settled).toHaveLength(1);
    expect(w.model.calls).toBe(0);
  }, 60_000);

  it("an answer charged, lost, and no longer kept: the resend's 400 keeps the units spent and says so", async () => {
    const w = await world((n) => (n === 0 ? "drop-after" : "pass"), { answerCache: false });
    const error = await refusal(w.ask(1000));
    expect(error.status).toBe(502);
    expect(error.code).toBe("answer-lost");
    expect(error.message).toMatch(/no longer keeps that answer.*units stay spent; nothing more was paid/);
    expect(w.sealed).toHaveLength(2);
    expect(same(w.sealed[0]!.bytes, w.sealed[1]!.bytes)).toBe(true);
    expect(w.sealed.map((s) => s.paid)).toEqual([false, false]);
    expect(w.model.calls).toBe(1);
    // the gateway took one unit: so does the local pack
    expect(await w.packs()).toEqual([9]);
    // the next call uses the same pack, in step with the gateway (no new pack bought)
    const next = await w.ask(1000);
    expect(next.status).toBe(200);
    expect(await w.packs()).toEqual([8]);
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.facilitator.settled).toHaveLength(1);
  }, 60_000);

  it("a 402 on the resend after a broken body drops the pack at once (nothing paid again)", async () => {
    const w = await world((n) => (n === 0 ? "break-body" : new Response("{}", { status: 402, headers: { "x-credit-refused": "spent" } })));
    const error = await refusal(w.ask(1000));
    expect(error.status).toBe(502);
    expect(w.sealed).toHaveLength(2);
    expect(same(w.sealed[0]!.bytes, w.sealed[1]!.bytes)).toBe(true);
    expect(w.model.calls).toBe(1);
    expect(await w.packs()).toEqual([]);
    expect(w.sign).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("a resend that breaks too: one resend only, the units stay spent", async () => {
    const w = await world(() => "break-body");
    const error = await refusal(w.ask(1000));
    expect(error.status).toBe(502);
    expect(error.message).toMatch(/broke off on the way and could not be fetched again/);
    expect(w.sealed).toHaveLength(2);
    expect(w.model.calls).toBe(1);
    expect(await w.packs()).toEqual([9]);
  }, 60_000);

  it("a client that hung up gets no resend: the gateway sees its caller gone and the unit comes back", async () => {
    const w = await world();
    w.model.held = [];
    const client = new AbortController();
    const call = w.ask(1000, client.signal).catch((e: unknown) => e);
    while (w.model.calls < 1) await new Promise((r) => setTimeout(r, 5));
    client.abort();
    w.model.release();
    expect(await call).toBeInstanceOf(BridgeError);
    await new Promise((r) => setTimeout(r, 50));
    expect(w.sealed).toHaveLength(1);
    expect(await w.packs()).toEqual([10]);
    expect(w.facilitator.settled).toHaveLength(1);
  }, 60_000);
});

describe("a call paid alone in x402 (larger than a pack), its line broken", () => {
  // 11 MB of Flash: 11 size units, 0.165 USDC, paid on the sealed request itself
  const BIG = 11_000_000;

  it("the paid answer lost after the gateway settled it: the same bytes with no payment get the kept answer, paid once", async () => {
    const w = await world((n, sent) => (sent.paid && n === 1 ? "drop-after" : "pass"));
    const result = await w.ask(BIG);
    expect(result.status).toBe(200);
    expect(result.receipt.ok).toBe(true);
    // the unpaid ask (402), the paid request (lost), the resend: same bytes, payment only on the second
    expect(w.sealed.map((s) => s.paid)).toEqual([false, true, false]);
    expect(same(w.sealed[1]!.bytes, w.sealed[2]!.bytes)).toBe(true);
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.facilitator.settled).toHaveLength(1);
    expect(w.model.calls).toBe(1);
    expect(await w.guard.spentToday()).toBe(165_000n);
  }, 120_000);

  it("the paid answer's body breaks halfway: the same bytes with no payment, the kept answer read whole", async () => {
    const w = await world((n, sent) => (sent.paid && n === 1 ? "break-body" : "pass"));
    const result = await w.ask(BIG);
    expect(result.status).toBe(200);
    expect(result.receipt.ok).toBe(true);
    expect(w.sealed.map((s) => s.paid)).toEqual([false, true, false]);
    expect(same(w.sealed[1]!.bytes, w.sealed[2]!.bytes)).toBe(true);
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.facilitator.settled).toHaveLength(1);
    expect(w.model.calls).toBe(1);
  }, 120_000);

  it("the paid answer lost and no longer kept: the resend's 400 says the payment was made, paid once", async () => {
    const w = await world((n, sent) => (sent.paid && n === 1 ? "drop-after" : "pass"), { answerCache: false });
    const error = await refusal(w.ask(BIG));
    expect(error.status).toBe(502);
    expect(error.code).toBe("answer-lost");
    expect(error.message).toMatch(/no longer keeps that answer.*the payment was made and stays counted today.*nothing more was paid/);
    expect(w.sealed.map((s) => s.paid)).toEqual([false, true, false]);
    expect(same(w.sealed[1]!.bytes, w.sealed[2]!.bytes)).toBe(true);
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.facilitator.settled).toHaveLength(1);
    expect(w.model.calls).toBe(1);
    expect(await w.guard.spentToday()).toBe(165_000n);
  }, 120_000);

  it("a paid request that never arrived: the resend gets a 402, which is never paid; the payment stays counted", async () => {
    const w = await world((n, sent) => (sent.paid && n === 1 ? "drop-before" : "pass"));
    const error = await refusal(w.ask(BIG));
    expect(error.code).toBe("payment-unconfirmed");
    expect(error.message).toMatch(/nothing more was paid/);
    expect(w.sealed.map((s) => s.paid)).toEqual([false, true, false]);
    expect(same(w.sealed[1]!.bytes, w.sealed[2]!.bytes)).toBe(true);
    // signed once, never again; nothing ran or settled; the signed payment stays counted (it may have settled)
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.facilitator.settled).toHaveLength(0);
    expect(w.model.calls).toBe(0);
    expect(await w.guard.spentToday()).toBe(165_000n);
  }, 120_000);
});

/**
 * Security review 2, goal 2, "What remains": the bridge gave a pack's units back on a resend refused
 * as `409` or busy, while the first copy could still be charged, so the local count of the pack ran
 * ahead of the gateway's and a later call dropped the pack with its last units. Now a `409` (another
 * copy waits for the call: it settles) keeps the units spent, as the gateway does; a busy resend
 * (nothing known) keeps them counted, and the gateway's next refusal of the pack ("has N units left")
 * sets the local count to the gateway's instead of dropping the pack. On the code before the fix the
 * first test left the local pack one unit above the gateway's, and the second dropped a pack that
 * still had 2 units.
 */
describe("the bridge's credit pack stays in step with the gateway after a resend refused", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // the kit's busy answer, as it refuses a copy before reading its body
  const busy = () => Response.json({ error: "this machine is busy: try again shortly" }, { status: 503, headers: { "retry-after": "5" } });

  it("a resend refused 409 (another copy of the bytes waits for the call, which then settles): its units stay spent here too", async () => {
    const copies: Array<Promise<Response>> = [];
    let gateway: Machine | null = null;
    let model: ReturnType<typeof provider> | null = null;
    const w = await world((n) =>
      n === 0
        ? async (request, forward) => {
            const bytes = new Uint8Array(await request.arrayBuffer());
            const post = (signal?: AbortSignal) => new Request(request.url, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes, ...(signal ? { signal } : {}) });
            // the first copy reaches the gateway; the line breaks while it is being served
            const line = new AbortController();
            copies.push(forward(post(line.signal)));
            while (model!.calls < 1) await sleep(5);
            // a third party with a copy of these bytes waits for the answer (it cannot open it)
            copies.push(forward(post()));
            while (gateway!.retriesWaiting < 1) await sleep(5);
            line.abort();
            throw new TypeError("fetch failed: socket hang up");
          }
        : "pass",
    );
    gateway = w.machine;
    model = w.model;
    w.model.held = [];
    const error = await refusal(w.ask(1000));
    expect(error.code).toBe("answer-lost");
    expect(error.message).toMatch(/still serving this very request.*units stay spent/);
    // the resend was the second sealed POST the bridge sent, the same bytes, unpaid
    expect(w.sealed).toHaveLength(2);
    expect(same(w.sealed[0]!.bytes, w.sealed[1]!.bytes)).toBe(true);
    w.model.release();
    await Promise.all(copies);
    // the gateway charged the call once (its waiting copy was the caller): 9 units left there and here
    expect(await w.gatewayPacks()).toEqual([9]);
    expect(await w.packs()).toEqual([9]);
    expect(w.facilitator.settled).toHaveLength(1);
    const next = await w.ask(1000);
    expect(next.status).toBe(200);
    expect(await w.packs()).toEqual([8]);
    expect(w.sign).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("a resend refused busy: the units stay counted, and the gateway's refusal later sets the pack to its count, whose last units still serve a smaller call", async () => {
    const w = await world((n) => (n === 0 ? "drop-after" : n === 1 ? busy() : "pass"));
    // charged at the gateway, its answer lost, the resend refused busy: nothing known, counted as left
    const error = await refusal(w.ask(1000));
    expect(error.code).toBe("gateway-busy");
    expect(w.facilitator.settled).toHaveLength(1);
    expect(await w.packs()).toEqual([10]);
    // seven one-unit calls: 3 left here, 2 at the gateway
    for (let i = 0; i < 7; i++) expect((await w.ask(1000)).status).toBe(200);
    expect(await w.packs()).toEqual([3]);
    expect(await w.gatewayPacks()).toEqual([2]);
    // a three-unit call: the gateway says the pack has 2 units left; the pack is kept at 2, a new one is bought for this call
    const large = await w.ask(2_500_000);
    expect(large.status).toBe(200);
    expect((await w.packs()).sort((a, b) => a - b)).toEqual([2, 7]);
    expect((await w.gatewayPacks()).sort()).toEqual([2, 7]);
    expect(w.sign).toHaveBeenCalledTimes(2);
    // a two-unit call spends the old pack's last units (the smallest pack that fits), at the gateway too
    const small = await w.ask(1_500_000);
    expect(small.status).toBe(200);
    expect(await w.packs()).toEqual([7]);
    expect(w.sign).toHaveBeenCalledTimes(2);
  }, 60_000);
});
