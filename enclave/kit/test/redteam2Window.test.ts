/**
 * Red team, second round, goal 6 (docs/security-review-2.md), G3: a payment whose valid start is in
 * the future. The kit bounds a paid call's work by the payment's window, read from the payer's
 * signed transfer (valid start plus valid duration). A payer picks its valid start: one set 2
 * minutes ahead gave a window that ends 4 minutes from now, so the kit gave the work its whole
 * request limit (and the skill gate's "the window covers the worst case" check of G1 passed). Hedera
 * refuses such a transfer (a valid start after the consensus time, or a duration over 180 s), so the
 * settlement fails after the work: free work, only counted against the payer's unpaid allowance.
 * The kit now refuses, before any work, a payment that stays valid longer than Hedera allows from
 * now (402 with the requirements in the clear: sign a new one).
 */
import { AccountId, PrivateKey, Timestamp, TokenId, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { afterEach, describe, expect, it } from "vitest";
import type { Machine, SealedRoute } from "../src/machine.ts";
import { sealInnerRequest } from "../src/sealed.ts";
import { createTestMachine, payFor } from "../src/testing.ts";
import type { Price } from "../src/x402.ts";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);

const PRICE: Price = {
  amount: 50_000n,
  resource: "https://machine.example/sealed/v1",
  description: "one run",
  discovery: { input: { v: 1, method: "POST", path: "/run", body: {} }, inputSchema: { type: "object" } },
};

async function signedTransfer(validStartMs: number, validSeconds: number): Promise<string> {
  const usdc = TokenId.fromString("0.0.429274");
  const tx = new TransferTransaction()
    .addTokenTransfer(usdc, AccountId.fromString("0.0.8001"), -50_000)
    .addTokenTransfer(usdc, AccountId.fromString("0.0.9000"), 50_000)
    .setTransactionId(TransactionId.withValidStart(AccountId.fromString("0.0.7000"), Timestamp.fromDate(new Date(validStartMs))))
    .setTransactionValidDuration(validSeconds)
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .freeze();
  return Buffer.from((await tx.sign(PrivateKey.generateECDSA())).toBytes()).toString("base64");
}

async function setup() {
  let worked = 0;
  const route: SealedRoute = {
    price: () => PRICE,
    async handle() {
      worked++;
      return { status: 200, body: { ok: true } };
    },
  };
  const t = await createTestMachine({ role: "skill:video-cut", config: { skillVersion: "1.0.0", requestTimeoutMs: 240_000 }, now: () => NOW });
  machines.push(t.machine);
  t.machine.sealedRoute("/run", route);
  await t.boot();
  const call = async (validStartMs: number, validSeconds: number) => {
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { n: 1 } });
    const post = (headers: Record<string, string> = {}) =>
      t.machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers } });
    const required = await post();
    expect(required.status).toBe(402);
    return post({ "payment-signature": payFor(required, { transaction: await signedTransfer(validStartMs, validSeconds) }).header });
  };
  return { t, call, worked: () => worked };
}

describe("G3: a payment whose valid start is in the future", () => {
  it("is refused before any work (before: the work had the whole request limit, then Hedera would refuse the transfer)", async () => {
    const s = await setup();
    // valid from 110 s ahead for 120 s: a window ending 230 s from now, which no Hedera node accepts now
    const response = await s.call(NOW + 110_000, 120);
    expect(response.status).toBe(402);
    expect(response.headers.get("payment-required")).not.toBeNull();
    expect(s.worked()).toBe(0);
    expect(s.t.facilitator.settled).toHaveLength(0);
  });

  it("held: the longest valid payment Hedera takes (180 s, started a few seconds ago) is served", async () => {
    const s = await setup();
    const response = await s.call(NOW - 5_000, 180);
    expect(response.status).toBe(200);
    expect(s.worked()).toBe(1);
    expect(s.t.facilitator.settled).toHaveLength(1);
  });
});
