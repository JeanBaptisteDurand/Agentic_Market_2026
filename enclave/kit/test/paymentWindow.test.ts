/**
 * The x402 payment's validity window bounds a sealed call's work (the outermost deadline of a paid
 * call): a Hedera transfer signed by the payer can only be settled until its valid start plus its
 * valid duration, so the kit stops the work `SETTLEMENT_MARGIN_MS` before that point and answers
 * `504`, never charged, instead of working for a payment it could no longer settle.
 */
import { AccountId, PrivateKey, Timestamp, TokenId, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import type { PaymentPayload } from "@x402/core/types";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_REQUEST_TIMEOUT_MS, SETTLEMENT_MARGIN_MS, type Machine, type SealedRoute } from "../src/machine.ts";
import { sealInnerRequest } from "../src/sealed.ts";
import { createTestMachine, payFor } from "../src/testing.ts";
import { paymentValidUntil, type Price } from "../src/x402.ts";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

const PRICE: Price = {
  amount: 50_000n,
  resource: "https://machine.example/sealed/v1",
  description: "one run",
  discovery: { input: { v: 1, method: "POST", path: "/run", body: {} }, inputSchema: { type: "object" } },
};

/** A payer's partially signed USDC transfer, as `@x402/hedera`'s client builds it, with a chosen valid start. */
async function signedTransfer(validStartMs: number, validSeconds = 120): Promise<string> {
  const usdc = TokenId.fromString("0.0.429274");
  const tx = new TransferTransaction()
    .addTokenTransfer(usdc, AccountId.fromString("0.0.8001"), -50_000)
    .addTokenTransfer(usdc, AccountId.fromString("0.0.9000"), 50_000)
    .setTransactionId(TransactionId.withValidStart(AccountId.fromString("0.0.7000"), Timestamp.fromDate(new Date(validStartMs))))
    .setTransactionValidDuration(validSeconds)
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .freeze();
  const signed = await tx.sign(PrivateKey.generateECDSA());
  return Buffer.from(signed.toBytes()).toString("base64");
}

const payloadWith = (transaction: unknown): PaymentPayload =>
  ({ x402Version: 2, resource: { url: "https://machine.example/sealed/v1" }, accepted: {}, payload: { transaction } }) as unknown as PaymentPayload;

describe("paymentValidUntil", () => {
  it("reads the valid start plus the valid duration of a signed Hedera transfer", async () => {
    const start = Date.UTC(2026, 11, 4, 12, 0, 0, 250);
    expect(paymentValidUntil(payloadWith(await signedTransfer(start)))).toBe(start + 120_000);
    expect(paymentValidUntil(payloadWith(await signedTransfer(start, 180)))).toBe(start + 180_000);
  });

  it("is null for what is not a readable transaction (mock payments, another method, garbage)", () => {
    for (const transaction of ["mock-ok", "", "AAAAAAAAAAAAAAAAAAAAAAAA", 42, null, undefined, "x".repeat(70_000)]) {
      expect(paymentValidUntil(payloadWith(transaction))).toBeNull();
    }
    expect(paymentValidUntil({ x402Version: 2, payload: {} } as unknown as PaymentPayload)).toBeNull();
  });
});

describe("a paid sealed call never works past its payment's window", () => {
  // The machine's clock is the test's (it stands still): a payment's window is measured against
  // it, so the time a slow runner takes to sign, seal and verify never eats into the window.
  const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);

  async function machineWith(route: SealedRoute, requestTimeoutMs = 60_000) {
    const t = await createTestMachine({ role: "skill:video-cut", config: { skillVersion: "1.0.0", requestTimeoutMs }, now: () => NOW });
    machines.push(t.machine);
    t.machine.sealedRoute("/run", route);
    await t.boot();
    return t;
  }

  /** Sends a sealed `/run`, gets the 402, pays with a transfer that stops being valid at `validUntil`. */
  async function paidCall(machine: Machine, validUntil: number) {
    const sealed = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body: { n: 1 } });
    const post = (headers: Record<string, string> = {}) =>
      machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers } });
    const required = await post();
    expect(required.status).toBe(402);
    const { header } = payFor(required, { transaction: await signedTransfer(validUntil - 120_000) });
    return { response: await post({ "payment-signature": header }), sealed };
  }

  it("stops the work before the window ends (not at the far longer request limit), answers 504 and settles nothing", async () => {
    let aborted = false;
    const route: SealedRoute = {
      price: () => PRICE,
      // works until it is told to stop: only the payment's window can stop it within the test's time
      handle: (_request, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
    };
    const t = await machineWith(route);
    const { response, sealed } = await paidCall(t.machine, NOW + SETTLEMENT_MARGIN_MS + 300);
    expect(response.status).toBe(200);
    const inner = await sealed.openResponse(new Uint8Array(await response.arrayBuffer()));
    expect(aborted).toBe(true);
    expect(inner.status).toBe(504);
    expect(JSON.stringify(inner.body)).toMatch(/payment expired/);
    expect(inner.receipt).toBeNull();
    expect(t.facilitator.settled).toHaveLength(0);
  });

  it("refuses at once, before any work, a payment whose window is already within the settlement margin", async () => {
    let ran = 0;
    const t = await machineWith({ price: () => PRICE, async handle() {
      ran++;
      return { status: 200, body: { ok: true } };
    } });
    const { response } = await paidCall(t.machine, NOW + SETTLEMENT_MARGIN_MS - 1_000);
    expect(response.status).toBe(402);
    // an x402 402, as every other: the requirements in the clear, so the client can sign a new payment and retry
    const header = response.headers.get("payment-required");
    expect(header).not.toBeNull();
    const required = decodePaymentRequiredHeader(header!);
    expect(required.accepts).toHaveLength(1);
    expect(required.error).toMatch(/expires before the call could be settled/);
    expect(() => payFor(response)).not.toThrow();
    expect(ran).toBe(0);
    expect(t.facilitator.settled).toHaveLength(0);
  });

  it("serves and settles a call that ends inside a wide window, with the request limit as before", async () => {
    const t = await machineWith({ price: () => PRICE, async handle() {
      return { status: 200, body: { ok: true } };
    } });
    const { response, sealed } = await paidCall(t.machine, NOW + 110_000);
    const inner = await sealed.openResponse(new Uint8Array(await response.arrayBuffer()));
    expect(inner.status).toBe(200);
    expect(inner.receipt).not.toBeNull();
    expect(t.facilitator.settled).toHaveLength(1);
    expect(DEFAULT_REQUEST_TIMEOUT_MS).toBe(120_000);
  });
});

describe("a sealed call's time limit counts from the body's receipt", () => {
  it("the payment's verification is inside the request limit: the work gets what is left, and the route sees it", async () => {
    // the machine's clock is the test's: the verification takes exactly 400 ms of it, whatever
    // the runner's speed (a real 400 ms timer may read as 399 ms on the wall clock, or as seconds)
    let now = Date.UTC(2026, 11, 4, 12, 0, 0);
    const t = await createTestMachine({ role: "skill:video-cut", config: { skillVersion: "1.0.0", requestTimeoutMs: 5_000 }, now: () => now });
    machines.push(t.machine);
    // a facilitator that takes 400 ms to verify
    const verify = t.facilitator.verify.bind(t.facilitator);
    t.facilitator.verify = async (payload, requirements) => {
      now += 400;
      return verify(payload, requirements);
    };
    let left = -1;
    t.machine.sealedRoute("/run", { price: () => PRICE, async handle(_request, context) {
      left = context.timeLeftMs();
      return { status: 200, body: { ok: true } };
    } });
    await t.boot();
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { n: 1 } });
    const post = (headers: Record<string, string> = {}) =>
      t.machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers } });
    const { header } = payFor(await post());
    const response = await post({ "payment-signature": header });
    const inner = await sealed.openResponse(new Uint8Array(await response.arrayBuffer()));
    expect(inner.status).toBe(200);
    expect(left).toBe(5_000 - 400);
  });
});
