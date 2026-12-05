/**
 * A gateway with every network edge faked: the kit's test machine (mock TEE, facilitator,
 * Hedera, registries) and a fake RedPill behind a fake ACI verification.
 */
import { CostMeter, sealInnerRequest, type Machine } from "@am/enclave-kit";
import { createTestMachine, type TestMachine } from "@am/enclave-kit/testing";
import { keccak256, toBytes, type Hex } from "viem";
import { ProviderBudget } from "../src/budget.ts";
import { CreditBook } from "../src/credits.ts";
import { GATEWAY_MACHINE_LIMITS, installGateway, type GatewayFrontDoor } from "../src/gateway.ts";
import { ProviderGuard, type ProviderSession, type ProviderVerifier } from "../src/provider.ts";

export type UpstreamCall = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

export type FakeProvider = ProviderVerifier & {
  /** Make the next verifications fail (a fake or expired provider proof). */
  failing: string | null;
  /** Make the attestation already expired. */
  expired: boolean;
  /** Make RedPill's receipts fail their verification. */
  badReceipts: boolean;
  /** Hold every upstream answer until `release()` (to test concurrency limits). */
  hold: boolean;
  /** Never answer: the request is sent, then only the caller's signal ends it (a timeout). */
  hang: boolean;
  /** Answer this instead of the usual 200 (a 5xx, a refusal, an answer without usage…). */
  respond: ((url: string) => Response) | null;
  release(): void;
  calls: UpstreamCall[];
  verifications: number;
};

export function createFakeProvider(now: () => number = Date.now): FakeProvider {
  let waiting: Array<() => void> = [];
  const self: FakeProvider = {
    failing: null,
    expired: false,
    badReceipts: false,
    hold: false,
    hang: false,
    respond: null,
    calls: [],
    verifications: 0,
    release() {
      for (const resolve of waiting.splice(0)) resolve();
    },
    async verify() {
      self.verifications++;
      if (self.failing) return { ok: false, reason: self.failing };
      const verifiedAt = now();
      const session: ProviderSession = {
        check: {
          provider: "redpill",
          verifiedAt,
          expiresAt: self.expired ? verifiedAt - 1 : verifiedAt + 3_600_000,
          reportHash: keccak256(toBytes(`report ${self.verifications}`)) as Hex,
          composeHash: "ab".repeat(32),
          verdict: "VERIFIED (4 pass)",
        },
        async fetch(url, init) {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
          self.calls.push({ url, headers, body });
          if (self.hold) await new Promise<void>((resolve) => waiting.push(resolve));
          if (self.hang) {
            await new Promise<void>((_, reject) => {
              const signal = init?.signal;
              const abort = () => reject(new DOMException("This operation was aborted", "AbortError"));
              if (signal?.aborted) abort();
              else signal?.addEventListener("abort", abort, { once: true });
            });
          }
          if (self.respond) return self.respond(url);
          const anthropic = url.endsWith("/messages");
          const answer = anthropic
            ? { id: "msg_1", type: "message", role: "assistant", content: [{ type: "text", text: "Hi there" }], usage: { input_tokens: 20_000, output_tokens: 1_000 } }
            : { id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Hi there" }, finish_reason: "stop" }], usage: { prompt_tokens: 20_000, completion_tokens: 1_000 } };
          return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json", "x-receipt-id": `rcpt-${self.calls.length}` } });
        },
        async verifyReceipt() {
          return self.badReceipts ? { ok: false, detail: "NOT VERIFIED (1 fail: receipt-1)" } : { ok: true, detail: "VERIFIED" };
        },
      };
      return { ok: true, session };
    },
  };
  return self;
}

export type TestGateway = TestMachine & {
  provider: FakeProvider;
  guard: ProviderGuard;
  credits: CreditBook;
  costs: CostMeter;
  budget: ProviderBudget;
  /** The front door `main.ts` serves (the large calls' pool, then the machine's app). */
  front: GatewayFrontDoor;
  /** POSTs a sealed inner request through the front door; returns the outer response and the opened inner one (when 200). */
  sealed(path: string, body: unknown, options?: { headers?: Record<string, string>; payment?: string; chunked?: boolean; declaredLength?: string }): Promise<{ outer: Response; inner: Awaited<ReturnType<Awaited<ReturnType<typeof sealInnerRequest>>["openResponse"]>> | null; plaintext: Uint8Array }>;
  /** POSTs sealed bytes as they are through the front door (a message sealed by the test itself). */
  post(message: Uint8Array): Promise<Response>;
};

export async function createTestGateway(
  options: { requireProof?: boolean; receiptAudit?: "sync" | "async"; admitted?: boolean; logSink?: (line: string) => void; largeCalls?: { maxConcurrent: number; maxPerPayer: number }; budgetMicroUsd?: bigint; now?: () => number; requestTimeoutMs?: number } = {},
): Promise<TestGateway> {
  // the production limits (main.ts)
  const t = await createTestMachine({
    role: "inference",
    config: { ...GATEWAY_MACHINE_LIMITS, ...(options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: options.requestTimeoutMs }) },
    ...(options.admitted === undefined ? {} : { admitted: options.admitted }),
    ...(options.logSink ? { logSink: options.logSink } : {}),
  });
  const provider = createFakeProvider();
  const guard = new ProviderGuard({ verifier: provider, retryMs: 0 });
  const credits = new CreditBook({ machine: t.machine.keys.address, signer: t.machine.keys.account, requireProof: options.requireProof ?? false }); // tests opt in to bare tokens; the default is required
  const costs = new CostMeter();
  const budget = new ProviderBudget({ ...(options.budgetMicroUsd === undefined ? {} : { dailyMicroUsd: options.budgetMicroUsd }), ...(options.now ? { now: options.now } : {}) });
  const front = installGateway({ machine: t.machine, guard, credits, costs, budget, log: { info() {}, warn() {}, error() {}, addSecret() {} }, upstream: { baseURL: "https://api.redpill.ai/v1", apiKey: "rp-test-key-not-real" }, receiptAudit: options.receiptAudit ?? "sync", ...(options.largeCalls ? { largeCalls: options.largeCalls } : {}) });
  return {
    ...t,
    provider,
    guard,
    credits,
    costs,
    budget,
    front,
    async sealed(path, body, opts = {}) {
      const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path, body, headers: opts.headers ?? {} });
      // the bytes as a stream of 64 KiB chunks, without content-length (chunked), or with a declared length (true or not)
      const chunks = (bytes: Uint8Array) =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (let at = 0; at < bytes.length; at += 65_536) controller.enqueue(bytes.slice(at, at + 65_536));
            controller.close();
          },
        });
      const length = opts.chunked ? {} : { "content-length": opts.declaredLength ?? String(sealed.message.length) };
      const outer = await front.fetch(
        new Request("http://gateway.test/sealed/v1", {
          method: "POST",
          body: opts.chunked || opts.declaredLength !== undefined ? chunks(sealed.message) : sealed.message,
          headers: { "content-type": "application/octet-stream", ...length, ...(opts.payment ? { "payment-signature": opts.payment } : {}) },
          duplex: "half",
        } as RequestInit),
      );
      const inner = outer.status === 200 ? await sealed.openResponse(new Uint8Array(await outer.clone().arrayBuffer())) : null;
      return { outer, inner, plaintext: sealed.plaintext };
    },
    post(message) {
      return Promise.resolve(
        front.fetch(new Request("http://gateway.test/sealed/v1", { method: "POST", body: message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", "content-length": String(message.length) } })),
      );
    },
  };
}

export function stopAll(machines: Machine[]): void {
  for (const m of machines.splice(0)) m.stop();
}
