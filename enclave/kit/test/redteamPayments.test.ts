/**
 * Red team goal 5 (docs/security-review.md), on the kit's payment path:
 *
 * - R1: the replay guard keyed a payment on the JSON of its scheme payload. The same signed Hedera
 *   transfer, re-wrapped (an extra field next to `transaction`, or its base64 with a trailing
 *   newline, which every decoder ignores), was a "new" payment: verified again, the work done
 *   again, then its settlement failed (Hedera refuses a transaction id it has seen). Work for free,
 *   as many times as there are wrappings.
 * - U1 to U3 at the kit's level (the gateway's own tests prove them end to end): a payer past its
 *   daily allowance of unpaid work is refused before any work; one x402 payment of a payer at a
 *   time; a facilitator network error does not count against the payer.
 *
 * The transfer is built with the Hedera SDK offline (no key, no signature, no network): the kit
 * only reads its transaction id.
 */
import { AccountId, TokenId, TransactionId, TransferTransaction } from "@x402/hedera";
import { afterEach, describe, expect, it } from "vitest";
import type { Machine, SealedRoute } from "../src/machine.ts";
import { sealInnerRequest } from "../src/sealed.ts";
import { createTestMachine, payFor, type MockFacilitator } from "../src/testing.ts";
import { waitUntil } from "./helpers.ts";
import { paymentReplayKey, type Price } from "../src/x402.ts";
import { encodePaymentSignatureHeader, decodePaymentSignatureHeader } from "@x402/core/http";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

const PRICE: Price = {
  amount: 15_000n,
  resource: "https://machine.example/sealed/v1",
  description: "one test call",
  discovery: { input: { v: 1, method: "POST", path: "/work", body: {} }, inputSchema: { type: "object" } },
};

async function machineWith(config: Parameters<typeof createTestMachine>[0] = {}) {
  const work = { runs: 0 };
  let hold: Promise<void> | null = null;
  const route: SealedRoute = {
    price: () => PRICE,
    async handle() {
      work.runs++;
      if (hold) await hold;
      return { status: 200, body: { done: work.runs } };
    },
  };
  const t = await createTestMachine(config);
  machines.push(t.machine);
  t.machine.sealedRoute("/work", route);
  await t.boot();
  return { ...t, work, holdWork: (p: Promise<void> | null) => (hold = p) };
}

async function call(machine: Machine, header?: string, signal?: AbortSignal) {
  const sealed = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/work", body: { n: Math.random() } });
  const outer = await machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...(header ? { "payment-signature": header } : {}) }, ...(signal ? { signal } : {}) });
  const inner = outer.status === 200 ? await sealed.openResponse(new Uint8Array(await outer.arrayBuffer())) : null;
  return { outer, inner };
}

/** A transfer of 0.015 USDC from 0.0.8001 to the machine, unsigned, as bytes in base64 (what `payload.transaction` carries). */
function transferBase64(payTo: string, validStartSeconds: number): string {
  const tx = new TransferTransaction()
    .addTokenTransfer(TokenId.fromString("0.0.429274"), AccountId.fromString("0.0.8001"), -15_000)
    .addTokenTransfer(TokenId.fromString("0.0.429274"), AccountId.fromString(payTo), 15_000)
    .setTransactionId(TransactionId.withValidStart(AccountId.fromString("0.0.7000"), timestamp(validStartSeconds)))
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .freeze();
  return Buffer.from(tx.toBytes()).toString("base64");
}

function timestamp(seconds: number) {
  // the SDK's Timestamp, reached through a TransactionId it generates (the package does not export the class)
  const generated = TransactionId.generate(AccountId.fromString("0.0.7000"));
  const Timestamp = (generated.validStart as unknown as { constructor: new (s: number, n: number) => unknown }).constructor;
  return new Timestamp(seconds, 42) as Parameters<typeof TransactionId.withValidStart>[1];
}

/**
 * The facilitator, close to `@x402/hedera` with Hedera behind it: a payload whose transaction
 * decodes is valid; settling a transaction id already submitted fails (Hedera answers
 * DUPLICATE_TRANSACTION), whatever wraps it.
 */
function hederaLikeFacilitator(f: MockFacilitator) {
  const submitted = new Set<string>();
  f.verify = async (payload) => {
    const p = payload.payload as { transaction?: unknown };
    try {
      TransferTransaction.fromBytes(Buffer.from(String(p.transaction), "base64"));
    } catch {
      return { isValid: false, invalidReason: "invalid_exact_hedera_payload_transaction_could_not_be_decoded" };
    }
    return { isValid: true, payer: "0.0.8001" };
  };
  f.settle = async (payload, requirements) => {
    const tx = TransferTransaction.fromBytes(Buffer.from(String((payload.payload as { transaction: string }).transaction), "base64"));
    const id = tx.transactionId!.toString();
    if (submitted.has(id)) return { success: false, errorReason: "DUPLICATE_TRANSACTION", transaction: "", network: requirements.network, payer: "0.0.8001" };
    submitted.add(id);
    return { success: true, transaction: id, network: requirements.network, payer: "0.0.8001" };
  };
  return submitted;
}

describe("R1: one signed transfer, re-wrapped, pays once and serves once", () => {
  it("refuses the same Hedera transaction under another wrapping before any work", async () => {
    const t = await machineWith();
    const submitted = hederaLikeFacilitator(t.facilitator);
    const required = (await call(t.machine)).outer;
    expect(required.status).toBe(402);
    const signed = decodePaymentSignatureHeader(payFor(required).header);
    // a valid start just past (red team 2, G3: one in the future is now refused before the check below)
    const transaction = transferBase64(t.machine.payTo!, Math.floor(Date.now() / 1000) - 5);
    const wrap = (payload: Record<string, unknown>) => encodePaymentSignatureHeader({ ...signed, payload });

    const first = await call(t.machine, wrap({ transaction }));
    expect(first.inner?.status).toBe(200);
    expect(submitted.size).toBe(1);

    const errors: string[] = [];
    for (const payload of [{ transaction, note: "again" }, { transaction: `${transaction}\n` }, { transaction: transaction.replace(/=+$/, "") }]) {
      const again = await call(t.machine, wrap(payload));
      expect(again.outer.status).toBe(402);
      errors.push(((await again.outer.json()) as { error?: string }).error ?? "");
    }
    // Before the fix: 4 runs (each wrapping did the work again, then its settlement failed: DUPLICATE_TRANSACTION).
    expect(t.work.runs).toBe(1);
    expect(errors.every((e) => /already used/.test(e))).toBe(true);
  });

  it("keys a Hedera payment on its transaction id, and anything else on its canonical JSON", () => {
    const transaction = transferBase64("0.0.9000", 1_796_960_100);
    const a = paymentReplayKey({ x402Version: 2, accepted: {} as never, payload: { transaction } } as never, "h1");
    const b = paymentReplayKey({ x402Version: 2, accepted: {} as never, payload: { transaction: `${transaction}\n`, extra: 1 } } as never, "h2");
    const c = paymentReplayKey({ x402Version: 2, accepted: {} as never, payload: { transaction: transferBase64("0.0.9000", 1_796_960_101) } } as never, "h3");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    const mock1 = paymentReplayKey({ x402Version: 2, accepted: {} as never, payload: { transaction: "mock-ok", nonce: 1 } } as never, "m1");
    const mock2 = paymentReplayKey({ x402Version: 2, accepted: {} as never, payload: { transaction: "mock-ok", nonce: 2 } } as never, "m2");
    expect(mock1).not.toBe(mock2);
  });
});

describe("U1 to U3 at the kit: unpaid work is bounded per payer", () => {
  it("a payer who hangs up after the work is refused, before any work, past its daily allowance", async () => {
    const t = await machineWith({ config: { unpaidPerPayerDaily: 2 } });
    const required = (await call(t.machine)).outer;
    for (let i = 0; i < 4; i++) {
      const caller = new AbortController();
      let release: () => void = () => undefined;
      t.holdWork(new Promise<void>((r) => (release = r)));
      let answered = false;
      const pending = call(t.machine, payFor(required).header, caller.signal)
        .catch(() => null)
        .finally(() => (answered = true));
      // The first two reach the work: hang up while it runs (mid-work, whatever the scheduling).
      // The next two must be refused before it: wait for their answer (or for a wrong third run).
      if (i < 2) await waitUntil(() => t.work.runs === i + 1);
      else await waitUntil(() => answered || t.work.runs > 2);
      caller.abort();
      release();
      await pending;
    }
    t.holdWork(null);
    // two hang-ups done the work; the next two were refused before it
    expect(t.work.runs).toBe(2);
    expect(t.facilitator.settled).toHaveLength(0);
    const refused = await call(t.machine, payFor(required).header);
    expect(refused.inner).toMatchObject({ status: 429, receipt: null });
    expect(refused.outer.headers.get("payment-response")).toBeNull();
    expect(t.work.runs).toBe(2);
  });

  it("one x402 payment of a payer at a time: the second is refused while the first is served, then served", async () => {
    const t = await machineWith();
    const required = (await call(t.machine)).outer;
    let release: () => void = () => undefined;
    t.holdWork(new Promise<void>((r) => (release = r)));
    const first = call(t.machine, payFor(required).header);
    while (t.work.runs === 0) await new Promise((r) => setTimeout(r, 2));
    const second = await call(t.machine, payFor(required).header);
    expect(second.inner).toMatchObject({ status: 429, receipt: null });
    release();
    t.holdWork(null);
    expect((await first).inner?.status).toBe(200);
    expect((await call(t.machine, payFor(required).header)).inner?.status).toBe(200);
    expect(t.facilitator.settled).toHaveLength(2);
  });

  it("a facilitator that cannot be reached does not count against the payer; a refused settlement does", async () => {
    const t = await machineWith({ config: { unpaidPerPayerDaily: 1 } });
    const required = (await call(t.machine)).outer;
    const settle = t.facilitator.settle.bind(t.facilitator);
    t.facilitator.settle = async () => {
      throw new Error("facilitator unreachable");
    };
    expect((await call(t.machine, payFor(required).header)).outer.status).toBe(402);
    t.facilitator.settle = settle;
    expect(t.machine.unpaidCount({ accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" })).toBe(0);
    t.facilitator.failSettlement = true;
    expect((await call(t.machine, payFor(required).header)).outer.status).toBe(402);
    expect(t.machine.unpaidCount({ accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" })).toBe(1);
    t.facilitator.failSettlement = false;
    expect((await call(t.machine, payFor(required).header)).inner?.status).toBe(429);
  });

  it("refuses settings that would turn the limits off", async () => {
    await expect(createTestMachine({ config: { unpaidPerPayerDaily: 0 } })).rejects.toThrow(RangeError);
    await expect(createTestMachine({ config: { maxX402InFlightPerPayer: 0 } })).rejects.toThrow(RangeError);
  });
});
