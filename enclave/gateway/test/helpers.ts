/**
 * A gateway with every network edge faked: the kit's test machine (mock TEE, facilitator,
 * Hedera, registries) and a fake RedPill behind a fake ACI verification.
 */
import { CostMeter, sealInnerRequest, type Machine } from "@am/enclave-kit";
import { createTestMachine, type TestMachine } from "@am/enclave-kit/testing";
import { keccak256, toBytes, type Hex } from "viem";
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
  /** The front door `main.ts` serves (the large calls' pool, then the machine's app). */
  front: GatewayFrontDoor;
  /** POSTs a sealed inner request through the front door; returns the outer response and the opened inner one (when 200). */
  sealed(path: string, body: unknown, options?: { headers?: Record<string, string>; payment?: string }): Promise<{ outer: Response; inner: Awaited<ReturnType<Awaited<ReturnType<typeof sealInnerRequest>>["openResponse"]>> | null; plaintext: Uint8Array }>;
};

export async function createTestGateway(
  options: { requireProof?: boolean; receiptAudit?: "sync" | "async"; admitted?: boolean; logSink?: (line: string) => void; largeCalls?: { maxConcurrent: number; maxPerPayer: number } } = {},
): Promise<TestGateway> {
  // the production limits (main.ts)
  const t = await createTestMachine({
    role: "inference",
    config: { ...GATEWAY_MACHINE_LIMITS },
    ...(options.admitted === undefined ? {} : { admitted: options.admitted }),
    ...(options.logSink ? { logSink: options.logSink } : {}),
  });
  const provider = createFakeProvider();
  const guard = new ProviderGuard({ verifier: provider, retryMs: 0 });
  const credits = new CreditBook({ machine: t.machine.keys.address, signer: t.machine.keys.account, requireProof: options.requireProof ?? false }); // tests opt in to bare tokens; the default is required
  const costs = new CostMeter();
  const front = installGateway({ machine: t.machine, guard, credits, costs, log: { info() {}, warn() {}, error() {}, addSecret() {} }, upstream: { baseURL: "https://api.redpill.ai/v1", apiKey: "rp-test-key-not-real" }, receiptAudit: options.receiptAudit ?? "sync", ...(options.largeCalls ? { largeCalls: options.largeCalls } : {}) });
  return {
    ...t,
    provider,
    guard,
    credits,
    costs,
    front,
    async sealed(path, body, opts = {}) {
      const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path, body, headers: opts.headers ?? {} });
      const outer = await front.fetch(
        new Request("http://gateway.test/sealed/v1", {
          method: "POST",
          body: sealed.message,
          headers: { "content-type": "application/octet-stream", "content-length": String(sealed.message.length), ...(opts.payment ? { "payment-signature": opts.payment } : {}) },
        }),
      );
      const inner = outer.status === 200 ? await sealed.openResponse(new Uint8Array(await outer.clone().arrayBuffer())) : null;
      return { outer, inner, plaintext: sealed.plaintext };
    },
  };
}

export function stopAll(machines: Machine[]): void {
  for (const m of machines.splice(0)) m.stop();
}
