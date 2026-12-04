/** The inference gateway, offline, and a plan buyer pointed at it (shared by the plan and video-cut tests). */
import { silentLogger, type Price, type SealedRoute } from "@am/enclave-kit";
import { createTestMachine, type TestMachine } from "@am/enclave-kit/testing";
import type { PaymentRequirements, SchemeNetworkClient } from "@x402/core/types";
import { afterEach } from "vitest";
import { DailySpend, PlanBuyer } from "../src/plan.ts";
import { fakeReads } from "./helpers.ts";

/** The payer the mock gateway knows (its payer directory): our machine, in these tests. */
export const PLAN_PAYER = { account: "0.0.8001", address: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" } as const;

const gateways: TestMachine[] = [];
afterEach(() => {
  for (const g of gateways.splice(0)) g.machine.stop();
});

/** The inference gateway, offline: a kit machine of role `inference` selling one chat completion for `amount`. */
export async function mockGateway(answer: string | (() => string), amount = 15_000n) {
  const t = await createTestMachine({ role: "inference" });
  gateways.push(t);
  const calls: unknown[] = [];
  const price: Price = { amount, resource: "https://machine.example/sealed/v1", description: "one call", discovery: { input: {}, inputSchema: { type: "object" } } };
  const route: SealedRoute = {
    price: () => price,
    async handle(request) {
      calls.push(request.body);
      return { status: 200, body: { object: "chat.completion", choices: [{ message: { role: "assistant", content: typeof answer === "string" ? answer : answer() } }] } };
    },
  };
  t.machine.sealedRoute("/v1/chat/completions", route);
  await t.boot();
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => t.machine.app.request(new URL(String(url)).pathname, init)) as typeof globalThis.fetch;
  return { gateway: t, calls, fetch, account: t.machine.state.account!, address: t.machine.keys.address, hpke: t.machine.keys.hpkePublicKey };
}

/** A Hedera `exact` client that signs nothing real: it counts how often it was asked to sign. */
export function countingScheme(): SchemeNetworkClient & { signed: PaymentRequirements[] } {
  const self = {
    scheme: "exact",
    signed: [] as PaymentRequirements[],
    async createPaymentPayload(x402Version: number, requirements: PaymentRequirements) {
      self.signed.push(requirements);
      // a nonce per signature, as a real signed transaction differs each time (the replay guard)
      return { x402Version, payload: { transaction: "mock-ok", payer: PLAN_PAYER.account, nonce: self.signed.length } };
    },
  };
  return self;
}

export async function planBuyerFor(g: Awaited<ReturnType<typeof mockGateway>>, options: { reads?: ReturnType<typeof fakeReads>; dailyCap?: bigint; price?: bigint } = {}) {
  const scheme = countingScheme();
  const reads = options.reads ?? fakeReads({ gatewayAddress: g.address, gatewayAccount: g.account, gatewayHpke: g.hpke });
  const buyer = new PlanBuyer({
    gatewayUrl: "https://gateway.example",
    reads,
    scheme: () => scheme,
    machineAddress: PLAN_PAYER.address,
    price: options.price ?? 15_000n,
    daily: new DailySpend(options.dailyCap ?? 1_000_000n),
    log: silentLogger,
    fetch: g.fetch,
  });
  return { buyer, scheme, reads };
}

