/**
 * The private AI gateway as `main.ts` builds it (`installGateway` on a kit `Machine` with
 * `GATEWAY_MACHINE_LIMITS`, served through its front door), every network edge faked with the
 * kit's own doubles (TEE, Hedera, admission, ERC-8004, x402 facilitator) and a fake model provider
 * behind a fake ACI check; served on 127.0.0.1 by the Node HTTP server, as in production.
 */
import { CostMeter, createLogger, createMachineKeys, createMockAttester, Machine, PaymentGate, sealInnerRequest } from "@am/enclave-kit";
import { createMockAdmission, createMockErc8004, createMockFacilitator, createMockHedera, createMockPayers, createMockRegistryOperator, payFor, type MockFacilitator } from "@am/enclave-kit/testing";
import { CreditBook, GATEWAY_MACHINE_LIMITS, GATEWAY_REQUEST_TIMEOUT_MS, installGateway, ProviderBudget, ProviderGuard, type GatewayFrontDoor, type ProviderSession } from "@am/gateway";
import { keccak256, toBytes } from "viem";
import { serveFetch, type Served } from "./serve.ts";

export const FLASH = "deepseek/deepseek-v4.1-flash-1017";

/** Payer `i`: its `0.0.x` and EVM address (as the mock directory maps them). */
export const payerAccount = (i: number) => `0.0.${8_100_000 + i}`;
export const payerAddress = (i: number) => `0x${(i + 1).toString(16).padStart(40, "5")}`;

export type FakeModelProvider = {
  calls: number;
  /** Answers wait this long (ms). */
  delayMs: number;
  /** While true, answers wait until `release()`. */
  holding: boolean;
  release(): void;
  verify(): Promise<{ ok: true; session: ProviderSession }>;
};

/** RedPill behind a fake ACI check; the usage it reports: about 4 bytes per input token (1 M at most, one context), 500 output tokens. */
export function fakeModelProvider(delayMs = 0): FakeModelProvider {
  let held: Array<() => void> = [];
  const self: FakeModelProvider = {
    calls: 0,
    delayMs,
    holding: false,
    release() {
      self.holding = false;
      for (const r of held.splice(0)) r();
    },
    async verify() {
      const verifiedAt = Date.now();
      return {
        ok: true,
        session: {
          check: { provider: "redpill", verifiedAt, expiresAt: verifiedAt + 3_600_000, reportHash: keccak256(toBytes("report")), composeHash: "ab".repeat(32), verdict: "VERIFIED (4 pass)" },
          async fetch(url, init) {
            self.calls++;
            const bytes = Buffer.byteLength(String(init?.body));
            if (self.holding) await new Promise<void>((resolve) => held.push(resolve));
            if (self.delayMs > 0) await new Promise((r) => setTimeout(r, self.delayMs));
            const signal = init?.signal;
            if (signal?.aborted) throw new DOMException("This operation was aborted", "AbortError");
            const anthropic = url.endsWith("/messages");
            // about 4 bytes a token, never more than a 1 M-token context (what a real model can bill)
            const usage = Math.min(Math.ceil(bytes / 4), 1_048_576);
            const answer = anthropic
              ? { id: "msg_1", type: "message", role: "assistant", model: FLASH, content: [{ type: "text", text: "Done." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: usage, output_tokens: 500 } }
              : { id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: usage, completion_tokens: 500 } };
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

export type SealedCall = (options: { payer: number; body: unknown; path?: string; pay?: boolean; headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ outer: number; inner: number | null; receipt: boolean }>;

/** A client of a sealed machine at `origin`: seals to its key, sends, pays the 402 when asked (mock payment of payer `i`), opens the answer. */
export function sealedCaller(origin: string, hpkePublicKey: Uint8Array): SealedCall {
  return async ({ payer, body, path = "/v1/chat/completions", pay = true, headers = {}, signal }) => {
    const sealed = await sealInnerRequest(hpkePublicKey, { path, body, headers });
    const post = (extra: Record<string, string>) =>
      fetch(`${origin}/sealed/v1`, { method: "POST", headers: { "content-type": "application/octet-stream", ...extra }, body: sealed.message, ...(signal ? { signal } : {}) });
    let response = await post({});
    if (response.status === 402 && pay) {
      const { header } = payFor(response, { payer: payerAccount(payer) });
      await response.arrayBuffer();
      response = await post({ "payment-signature": header });
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (response.status !== 200) return { outer: response.status, inner: null, receipt: false };
    const inner = await sealed.openResponse(bytes);
    return { outer: 200, inner: inner.status, receipt: inner.receipt !== null && inner.receipt !== undefined };
  };
}

export type GatewayWorld = {
  machine: Machine;
  front: GatewayFrontDoor;
  served: Served;
  origin: string;
  facilitator: MockFacilitator;
  provider: FakeModelProvider;
  budget: ProviderBudget;
  credits: CreditBook;
  /** One sealed call: sealed to the machine's key, sent, paid on its 402 when `pay`; the outer status and, on 200, the inner one. */
  call: SealedCall;
  close(): Promise<void>;
};

export async function gatewayWorld(options: { payers?: number; providerDelayMs?: number; budgetMicroUsd?: bigint; largeCalls?: { maxConcurrent: number; maxPerPayer: number } } = {}): Promise<GatewayWorld> {
  const keys = await createMachineKeys();
  const log = createLogger({ sink: () => {} });
  const facilitator = createMockFacilitator();
  const table: Record<string, string> = {};
  for (let i = 0; i < (options.payers ?? 1); i++) table[payerAccount(i)] = payerAddress(i);
  let machine: Machine | null = null;
  machine = await Machine.create(
    {
      role: "inference",
      imageVersion: "0.1.0-load",
      publicUrl: "https://gateway.example",
      enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
      identity: { name: "load gateway", description: "A gateway under load.", services: [] },
      pollMs: { funding: 5, admission: 5, retry: 5 },
      maxInFlightPerPayer: 20,
      requestTimeoutMs: GATEWAY_REQUEST_TIMEOUT_MS,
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
      payers: createMockPayers(table),
      log,
    },
  );
  const provider = fakeModelProvider(options.providerDelayMs ?? 0);
  const budget = new ProviderBudget(options.budgetMicroUsd === undefined ? {} : { dailyMicroUsd: options.budgetMicroUsd });
  const credits = new CreditBook({ machine: keys.address, signer: keys.account, requireProof: false });
  const front = installGateway({
    machine,
    guard: new ProviderGuard({ verifier: provider, retryMs: 0 }),
    credits,
    costs: new CostMeter(),
    budget,
    log,
    upstream: { baseURL: "https://api.redpill.ai/v1", apiKey: "rp-load-key-not-real" },
    ...(options.largeCalls ? { largeCalls: options.largeCalls } : {}),
  });
  await machine.start();
  await machine.ledger.flush();
  const served = await serveFetch(front.fetch);
  const m = machine;
  return {
    machine: m,
    front,
    served,
    origin: served.origin,
    facilitator,
    provider,
    budget,
    credits,
    call: sealedCaller(served.origin, m.keys.hpke.publicKey),
    async close() {
      m.stop();
      await served.close();
    },
  };
}
