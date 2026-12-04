/**
 * One transfer, one answer (review of the x402 settlement look-up, 4/12: three skeptics).
 *
 * 1. A Hedera transaction id can carry a `nonce` (`/1`) or the `scheduled` flag (`?scheduled`). A payer signs
 *    twins of a payment that differ only there: each had its own replay key, Hedera refuses each twin at
 *    precheck, the facilitator answers `transaction_failed` (unclear), the look-up asked the mirror node for the
 *    id without its suffix, found the ORIGINAL settled transfer and judged it "landed": one transfer bought two
 *    or more answers, packs or credits. Now a payment whose id carries either is refused at `check()` before
 *    `/verify` (a user payment never carries one), every written form of one id is one payment (the canonical
 *    id), and the look-up only accepts a mirror record with `nonce` 0 and `scheduled` false.
 * 2. A payer named by its EVM address: the look-up checked that one account paid the price, not that it was
 *    the payer. Now the payer's `0.0.x` account must be the one debited.
 * 3. A mirror node that answers 404, then stops answering until the deadline: "unknown", not "absent".
 * 4. An "earlier" verdict (the record predates the attempt) can be the machine's clock running ahead of
 *    Hedera's: it is not counted as unpaid work unless this gate saw that transaction settle.
 *
 * Every test below failed on the code before the fix (the attack worked).
 */
import { AccountId, PrivateKey, Timestamp, TokenId, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { decodeHcsMessage, LedgerLineMessageSchema } from "@am/sdk";
import { inspectHederaTransaction } from "@x402/hedera";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeTransactionId } from "../src/ids.ts";
import type { Machine } from "../src/machine.ts";
import { sealInnerRequest } from "../src/sealed.ts";
import { judgeSettlement, mirrorSettlementLookup } from "../src/settlementLookup.ts";
import { createMockFacilitator, createTestMachine, payFor, type MockFacilitator, type TestMachine } from "../src/testing.ts";
import { PaymentGate, paymentReplayKey, type Price } from "../src/x402.ts";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

const PRICE: Price = {
  amount: 10_000n,
  resource: "https://machine.example/v1/credits",
  description: "one pack",
  discovery: { input: {}, inputSchema: { type: "object" } },
};

/** The payer's signed USDC transfer (0.0.8001 → payTo, fee payer 0.0.7000), with the id variant it chose. */
async function signed(validStartMs: number, opts: { nonce?: number; scheduled?: boolean; payTo?: string; from?: string } = {}): Promise<string> {
  const usdc = TokenId.fromString("0.0.429274");
  const id = new TransactionId(AccountId.fromString("0.0.7000"), Timestamp.fromDate(new Date(validStartMs)), opts.scheduled ?? false, opts.nonce ?? null);
  const tx = new TransferTransaction()
    .addTokenTransfer(usdc, AccountId.fromString(opts.from ?? "0.0.8001"), -10_000)
    .addTokenTransfer(usdc, AccountId.fromString(opts.payTo ?? "0.0.9000"), 10_000)
    .setTransactionId(id)
    .setTransactionValidDuration(120)
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .freeze();
  const s = await tx.sign(PrivateKey.generateECDSA());
  return Buffer.from(s.toBytes()).toString("base64");
}

/** Hedera through a facilitator: a plain id settles once; a twin (nonce, scheduled) or a duplicate is refused at precheck → `transaction_failed`. */
function hederaLikeFacilitator(onSettle: () => void = () => {}): MockFacilitator & { moved: number } {
  const inner = createMockFacilitator();
  const self = Object.assign(inner, { moved: 0 });
  const seen = new Set<string>();
  self.settle = async (payload, requirements) => {
    self.settled.push(payload);
    const id = inspectHederaTransaction((payload.payload as { transaction: string }).transaction).transactionId;
    if (/[/?]/.test(id) || seen.has(id)) return { success: false, errorReason: "transaction_failed", errorMessage: "TRANSACTION_ID_FIELD_NOT_ALLOWED", transaction: "", network: requirements.network, payer: "0.0.8001" };
    seen.add(id);
    self.moved++;
    onSettle();
    return { success: true, transaction: id, network: requirements.network, payer: "0.0.8001" };
  };
  return self;
}

function consensusText(ms: number): string {
  return `${Math.floor(ms / 1000)}.${String((ms % 1000) * 1_000_000).padStart(9, "0")}`;
}

/** The mirror node: the original plain transfer (nonce 0, not scheduled), at `consensusAt()`, from `from()` to `payTo()`. */
function mirrorOf(validStartMs: number, consensusAt: () => number, payTo: () => string = () => "0.0.9000", from: () => string = () => "0.0.8001") {
  const dashed = normalizeTransactionId(TransactionId.withValidStart(AccountId.fromString("0.0.7000"), Timestamp.fromDate(new Date(validStartMs))).toString())!;
  const paths: string[] = [];
  return {
    paths,
    mirror: {
      getJson: async (path: string) => {
        paths.push(path);
        if (!path.endsWith(dashed)) return null;
        return {
          transactions: [
            {
              transaction_id: dashed,
              nonce: 0,
              scheduled: false,
              result: "SUCCESS",
              consensus_timestamp: consensusText(consensusAt()),
              token_transfers: [
                { token_id: "0.0.429274", account: from(), amount: -10_000 },
                { token_id: "0.0.429274", account: payTo(), amount: 10_000 },
              ],
            },
          ],
        };
      },
    },
  };
}

async function buy(gate: PaymentGate, transaction: string, payer?: string): Promise<string> {
  const { header } = payFor(await gate.paymentRequired(PRICE), { transaction, ...(payer ? { payer } : {}) });
  const decision = await gate.check(new Headers({ "payment-signature": header }), PRICE);
  if (decision.kind !== "verified") return "402-at-check";
  const s = await gate.settle(decision.payment, PRICE);
  return s.ok ? "settled" : `refused:${s.reason}`;
}

async function revenueLines(t: TestMachine): Promise<number> {
  await t.machine.ledger.flush();
  const messages = t.hedera.messages.get(t.machine.state.ledgerTopic!) ?? [];
  return messages.map((m) => decodeHcsMessage(LedgerLineMessageSchema, m)).filter((l) => l.ok && l.message.line.kind === "revenue").length;
}

describe("a transaction id twin (nonce, scheduled) of a settled payment never buys a second answer", () => {
  it("the gate: twins /1, /2 and ?scheduled are refused at check, before /verify; one transfer, one settlement", async () => {
    let clock = Date.now();
    const start = clock - 5_000;
    let settledAt = 0;
    const facilitator = hederaLikeFacilitator(() => (settledAt = clock));
    const { mirror } = mirrorOf(start, () => settledAt + 2_000);
    const gate = new PaymentGate({ facilitators: [facilitator], payTo: () => "0.0.9000", now: () => clock, settlementLookup: mirrorSettlementLookup({ mirror, sleep: async () => {} }) });
    expect(await buy(gate, await signed(start))).toBe("settled");
    const verifiedBefore = facilitator.verified.length;
    clock += 1_500;
    expect(await buy(gate, await signed(start, { nonce: 1 }))).toBe("402-at-check");
    expect(await buy(gate, await signed(start, { nonce: 2 }))).toBe("402-at-check");
    expect(await buy(gate, await signed(start, { scheduled: true }))).toBe("402-at-check");
    expect(facilitator.verified.length).toBe(verifiedBefore); // never reached /verify
    expect(facilitator.moved).toBe(1);
  });

  it("the gate: a twin presented at the same time as the payment is refused at check too", async () => {
    const start = Date.now() - 5_000;
    const facilitator = hederaLikeFacilitator();
    const gate = new PaymentGate({ facilitators: [facilitator], payTo: () => "0.0.9000" });
    const check = async (transaction: string) => gate.check(new Headers({ "payment-signature": payFor(await gate.paymentRequired(PRICE), { transaction }).header }), PRICE);
    const [a, b, c] = await Promise.all([check(await signed(start)), check(await signed(start, { nonce: 1 })), check(await signed(start, { scheduled: true }))]);
    expect(a.kind).toBe("verified");
    expect(b.kind).toBe("required");
    expect(c.kind).toBe("required");
    if (b.kind === "required") expect(JSON.stringify(await b.response.json())).toContain("nonce");
  });

  it("every written form of one id is one payment: an explicit /0 nonce has the plain payment's replay key", async () => {
    const start = Date.now() - 5_000;
    const key = async (opts: { nonce?: number }) => paymentReplayKey({ x402Version: 2, payload: { transaction: await signed(start, opts) } } as never, "");
    expect(await key({ nonce: 0 })).toBe(await key({}));
  });

  it("the realistic timing (one x402 slot per payer): twins at T+4.5 s and T+8 s are refused at check, never settled", async () => {
    const T = Date.now();
    let clock = T;
    const start = T - 5_000;
    const facilitator = hederaLikeFacilitator(() => (clock += 3_000)); // submit + receipt
    const { mirror } = mirrorOf(start, () => T + 2_000);
    const gate = new PaymentGate({ facilitators: [facilitator], payTo: () => "0.0.9000", now: () => clock, settlementLookup: mirrorSettlementLookup({ mirror, now: () => clock, sleep: async (ms) => void (clock += ms) }) });
    expect(await buy(gate, await signed(start))).toBe("settled");
    clock = T + 4_500;
    expect(await buy(gate, await signed(start, { nonce: 1 }))).toBe("402-at-check");
    clock = T + 8_000;
    expect(await buy(gate, await signed(start, { nonce: 2 }))).toBe("402-at-check");
    expect(facilitator.moved).toBe(1);
  });

  it("a paid route in the clear (credit pack): one transfer, one pack; its /1 and ?scheduled twins get 402", async () => {
    const start = Date.now() - 5_000;
    const facilitator = hederaLikeFacilitator();
    let payTo = "";
    const { mirror } = mirrorOf(start, () => Date.now(), () => payTo);
    const t = await createTestMachine({ role: "skill:demo", config: { skillVersion: "1.0.0" }, facilitators: [facilitator], settlementLookup: mirrorSettlementLookup({ mirror, sleep: async () => {} }) });
    machines.push(t.machine);
    const issued: string[] = [];
    t.machine.app.post("/v1/credits", (c) =>
      t.machine.paidClear(c, PRICE, {
        run: async () => ({ ok: true, value: "pack" }),
        finish: async (value, paid) => (issued.push(`${value}:${paid.txId}`), new Response(JSON.stringify({ token: issued.length }), { status: 200 })),
      }),
    );
    await t.boot();
    payTo = t.machine.payTo!;
    const pay = async (transaction: string) => {
      const required = await t.machine.app.request("/v1/credits", { method: "POST" });
      expect(required.status).toBe(402);
      return t.machine.app.request("/v1/credits", { method: "POST", headers: { "payment-signature": payFor(required, { transaction }).header } });
    };
    const a = await pay(await signed(start, { payTo }));
    const b = await pay(await signed(start, { payTo, nonce: 1 }));
    const c = await pay(await signed(start, { payTo, scheduled: true }));
    expect([a.status, b.status, c.status]).toEqual([200, 402, 402]);
    expect(issued).toHaveLength(1);
    expect(facilitator.moved).toBe(1);
  });

  it("a sealed call: one transfer, one answered call, one revenue line; the twin gets 402", async () => {
    const start = Date.now() - 5_000;
    const facilitator = hederaLikeFacilitator();
    let payTo = "";
    const { mirror } = mirrorOf(start, () => Date.now(), () => payTo);
    const t = await createTestMachine({ role: "skill:demo", config: { skillVersion: "1.0.0" }, facilitators: [facilitator], settlementLookup: mirrorSettlementLookup({ mirror, sleep: async () => {} }) });
    machines.push(t.machine);
    t.machine.sealedRoute("/run", { price: () => ({ ...PRICE, resource: "https://machine.example/sealed/v1" }), handle: async () => ({ status: 200, body: { words: 3 } }) });
    await t.boot();
    payTo = t.machine.payTo!;
    const call = async (transaction: string) => {
      const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { n: 1 } });
      const post = (h: Record<string, string> = {}) => t.machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...h } });
      const required = await post();
      return (await post({ "payment-signature": payFor(required, { transaction }).header })).status;
    };
    expect(await call(await signed(start, { payTo }))).toBe(200);
    expect(await call(await signed(start, { payTo, nonce: 1 }))).toBe(402);
    expect(await call(await signed(start, { payTo, scheduled: true }))).toBe(402);
    expect(await revenueLines(t)).toBe(1);
    expect(facilitator.moved).toBe(1);
  });

  it("the gate's memory of settled transactions keys on the canonical id: the same id written twice is one settlement", async () => {
    const facilitator = createMockFacilitator();
    const forms = ["0.0.7000@1796900000.42", "0.0.7000-1796900000-000000042"];
    facilitator.settle = async (_payload, requirements) => ({ success: true, transaction: forms.shift()!, network: requirements.network, payer: "0.0.8001" });
    const gate = new PaymentGate({ facilitators: [facilitator], payTo: () => "0.0.9000" });
    expect(await buy(gate, "mock-ok")).toBe("settled");
    expect(await buy(gate, "mock-ok")).toBe("refused:this transaction was already settled");
  });

  it("judgeSettlement: a mirror record with a nonce, the scheduled flag, or neither field is not this payment", () => {
    const input = { transactionId: "0.0.7000@1796900000.000000042", payTo: "0.0.9000", payer: "0.0.8001", asset: "0.0.429274", amount: 10_000n, notBefore: 0 };
    const record = (extra: Record<string, unknown>) => ({
      transactions: [{ transaction_id: "0.0.7000-1796900000-000000042", result: "SUCCESS", consensus_timestamp: "1796900002.000000000", token_transfers: [{ token_id: "0.0.429274", account: "0.0.8001", amount: -10_000 }, { token_id: "0.0.429274", account: "0.0.9000", amount: 10_000 }], ...extra }],
    });
    expect(judgeSettlement(record({ nonce: 0, scheduled: false }), input)).toBe("landed");
    expect(judgeSettlement(record({ nonce: 1, scheduled: false }), input)).toBe("failed");
    expect(judgeSettlement(record({ nonce: 0, scheduled: true }), input)).toBe("failed");
    expect(judgeSettlement(record({}), input)).toBe("failed");
  });
});

describe("a payer named by its EVM address: its own account must have paid", () => {
  const EVM = "0x5b38da6a701c568545dcfcb03fcb875f56beddc4"; // 0.0.8001 in the mock directory
  const input = { transactionId: "0.0.7000@1796900000.000000042", payTo: "0.0.9000", payer: EVM, asset: "0.0.429274", amount: 10_000n, notBefore: 0 };
  const paidBy = (account: string) => ({
    transactions: [{ transaction_id: "0.0.7000-1796900000-000000042", nonce: 0, scheduled: false, result: "SUCCESS", consensus_timestamp: "1796900002.000000000", token_transfers: [{ token_id: "0.0.429274", account, amount: -10_000 }, { token_id: "0.0.429274", account: "0.0.9000", amount: 10_000 }] }],
  });

  it("judgeSettlement: another account's transfer is failed; the payer's resolved account is landed; unresolved is failed", () => {
    expect(judgeSettlement(paidBy("0.0.7777"), { ...input, payerAccount: "0.0.8001" })).toBe("failed");
    expect(judgeSettlement(paidBy("0.0.8001"), { ...input, payerAccount: "0.0.8001" })).toBe("landed");
    expect(judgeSettlement(paidBy("0.0.7777"), input)).toBe("failed");
  });

  it("mirrorSettlementLookup resolves a 0x payer on the mirror node when no account is given", async () => {
    const paths: string[] = [];
    const getJson = async (path: string) => {
      paths.push(path);
      if (path === `/api/v1/accounts/${EVM}`) return { account: "0.0.8001" };
      return paidBy("0.0.7777");
    };
    const lookup = mirrorSettlementLookup({ mirror: { getJson }, sleep: async () => {} });
    expect((await lookup({ ...input, deadline: 0 })).verdict).toBe("failed");
    expect(paths).toContain(`/api/v1/accounts/${EVM}`);
  });

  it("through the machine: a lost answer and another account's transfer to this machine is not credited to the 0x payer", async () => {
    const start = Date.now() - 5_000;
    const facilitator = createMockFacilitator();
    facilitator.settle = async (_payload, requirements) => ({ success: false, errorReason: "transaction_failed", transaction: "", network: requirements.network, payer: EVM });
    let payTo = "";
    const { mirror } = mirrorOf(start, () => Date.now(), () => payTo, () => "0.0.7777");
    const t = await createTestMachine({ role: "skill:demo", config: { skillVersion: "1.0.0" }, facilitators: [facilitator], settlementLookup: mirrorSettlementLookup({ mirror, sleep: async () => {}, everyMs: 1 }) });
    machines.push(t.machine);
    const issued: string[] = [];
    t.machine.app.post("/v1/credits", (c) =>
      t.machine.paidClear(c, PRICE, {
        run: async () => ({ ok: true, value: "pack" }),
        finish: async (value) => (issued.push(value), new Response("{}", { status: 200 })),
      }),
    );
    await t.boot();
    payTo = t.machine.payTo!;
    const required = await t.machine.app.request("/v1/credits", { method: "POST" });
    const paid = await t.machine.app.request("/v1/credits", { method: "POST", headers: { "payment-signature": payFor(required, { transaction: await signed(start, { payTo }), payer: EVM }).header } });
    expect(paid.status).toBe(402);
    expect(issued).toEqual([]);
  });
});

describe("the look-up's verdict comes from its last ask", () => {
  it("a 404, then no answer until the deadline: unknown (the payer is told which transaction to check), not absent", async () => {
    let clock = 0;
    let n = 0;
    const lookup = mirrorSettlementLookup({
      mirror: {
        getJson: async () => {
          n++;
          if (n === 1) return null;
          throw new Error("mirror timeout");
        },
      },
      everyMs: 1000,
      now: () => clock,
      sleep: async (ms) => void (clock += ms),
    });
    const input = { transactionId: "0.0.7000@1796900000.000000042", payTo: "0.0.9000", payer: "0.0.8001", asset: "0.0.429274", amount: 10_000n, notBefore: 0 };
    expect((await lookup({ ...input, deadline: 5_000 })).verdict).toBe("unknown");
    expect(n).toBeGreaterThan(1);
  });
});

describe("an 'earlier' verdict is not unpaid work unless this gate saw that transaction settle", () => {
  it("the machine's clock 6 s ahead of Hedera: an honest lost-answer settlement judged earlier is not counted against the payer, and the log carries both clocks", async () => {
    const start = Date.now() - 5_000;
    const facilitator = createMockFacilitator();
    facilitator.settle = async (_payload, requirements) => ({ success: false, errorReason: "transaction_failed", transaction: "", network: requirements.network, payer: "0.0.8001" });
    let payTo = "";
    const { mirror } = mirrorOf(start, () => Date.now() - 6_000, () => payTo);
    const lines: string[] = [];
    const t = await createTestMachine({ role: "skill:demo", config: { skillVersion: "1.0.0" }, facilitators: [facilitator], settlementLookup: mirrorSettlementLookup({ mirror, sleep: async () => {} }), logSink: (line) => lines.push(line) });
    machines.push(t.machine);
    t.machine.app.post("/v1/credits", (c) =>
      t.machine.paidClear(c, PRICE, {
        run: async () => ({ ok: true, value: "pack" }),
        finish: async () => new Response("{}", { status: 200 }),
      }),
    );
    await t.boot();
    payTo = t.machine.payTo!;
    const required = await t.machine.app.request("/v1/credits", { method: "POST" });
    const paid = await t.machine.app.request("/v1/credits", { method: "POST", headers: { "payment-signature": payFor(required, { transaction: await signed(start, { payTo }) }).header } });
    expect(paid.status).toBe(402);
    // the gate never saw it settle: the answer names the transaction, which may have paid for this unanswered call
    const body = JSON.stringify(await paid.json());
    expect(body).toMatch(/already settled earlier \(transaction 0\.0\.\d+@\d+\.\d+\)/);
    expect(body).toContain("paid for a call that was not answered");
    expect(t.machine.unpaidCount({ accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" })).toBe(0);
    const replay = lines.find((l) => l.includes("x402.settle.replay"));
    expect(replay).toBeDefined();
    expect(replay).toContain("consensusAt");
    expect(replay).toContain("attemptStartedAt");
  });

  it("a payment this gate settled itself, presented again once its replay memory is gone: earlier, and refused as the payer's doing", async () => {
    const T = Date.now();
    let clock = T;
    const start = T - 5_000;
    const facilitator = hederaLikeFacilitator(() => (clock += 3_000));
    const { mirror } = mirrorOf(start, () => T + 1_000);
    const gate = new PaymentGate({ facilitators: [facilitator], payTo: () => "0.0.9000", now: () => clock, replayMemoryMs: 60_000, settlementLookup: mirrorSettlementLookup({ mirror, sleep: async () => {} }) });
    const transfer = await signed(start);
    expect(await buy(gate, transfer)).toBe("settled");
    // the burnt payment is forgotten (burnt at T, kept 60 s), the settled transaction is still known (settled at T + 3 s)
    clock = T + 61_000;
    const { header } = payFor(await gate.paymentRequired(PRICE), { transaction: transfer });
    const decision = await gate.check(new Headers({ "payment-signature": header }), PRICE);
    expect(decision.kind).toBe("verified");
    if (decision.kind !== "verified") return;
    const settled = await gate.settle(decision.payment, PRICE);
    expect(settled.ok).toBe(false);
    if (settled.ok) return;
    expect(settled.refused).toBe(true);
    expect(facilitator.moved).toBe(1);
  });
});
