/**
 * A facilitator that loses its answer after submitting the payer's transfer (docs/chaos.md § 3, C1).
 *
 * The chaos rehearsal showed it on the local network: the facilitator settled (the client's USDC went to the
 * skill machine on Hedera), its answer never came back, and the machine answered 402 "settlement failed,
 * nothing was charged": the payer paid for a call it never got, and the machine's revenue had no line. A
 * hosted facilitator that times out after submitting (Blocky402 under load, a cut connection) does the same.
 *
 * Now the machine looks up the payer's own transaction id on the mirror node before answering: if it paid the
 * price to the machine, the call is answered, charged once (receipt, revenue line); if it is not there, the
 * payer is told nothing was charged, as before. On the code before the fix, the first test got a 402.
 */
import { AccountId, PrivateKey, Timestamp, TokenId, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { decodeHcsMessage, LedgerLineMessageSchema } from "@am/sdk";
import { afterEach, describe, expect, it } from "vitest";
import type { Machine } from "../src/machine.ts";
import { sealInnerRequest } from "../src/sealed.ts";
import { judgeSettlement, mirrorSettlementLookup, type SettlementLookupInput, type SettlementLookupVerdict } from "../src/settlementLookup.ts";
import { createMockFacilitator, createTestMachine, payFor, type MockFacilitator, type TestMachine } from "../src/testing.ts";
import { PaymentGate, type Price } from "../src/x402.ts";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

const PRICE: Price = {
  amount: 10_000n,
  resource: "https://machine.example/sealed/v1",
  description: "one run",
  discovery: { input: { v: 1, method: "POST", path: "/run", body: {} }, inputSchema: { type: "object" } },
};

/** The payer's partially signed USDC transfer, as `@x402/hedera`'s client builds it (fee payer 0.0.7000). */
async function signedTransfer(validStartMs: number): Promise<{ base64: string; id: string }> {
  const usdc = TokenId.fromString("0.0.429274");
  const id = TransactionId.withValidStart(AccountId.fromString("0.0.7000"), Timestamp.fromDate(new Date(validStartMs)));
  const tx = new TransferTransaction()
    .addTokenTransfer(usdc, AccountId.fromString("0.0.8001"), -10_000)
    .addTokenTransfer(usdc, AccountId.fromString("0.0.9000"), 10_000)
    .setTransactionId(id)
    .setTransactionValidDuration(120)
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .freeze();
  const signed = await tx.sign(PrivateKey.generateECDSA());
  return { base64: Buffer.from(signed.toBytes()).toString("base64"), id: id.toString() };
}

/** A facilitator that settles (the transfer lands), then its answer is lost: the machine sees a network error. */
function losingFacilitator(): MockFacilitator & { landed: number } {
  const inner = createMockFacilitator();
  const self = Object.assign(inner, { landed: 0 });
  const settle = inner.settle.bind(inner);
  self.settle = async (payload, requirements) => {
    await settle(payload, requirements);
    self.landed++;
    throw new Error("socket hang up");
  };
  return self;
}

async function revenueLines(t: TestMachine): Promise<number> {
  await t.machine.ledger.flush();
  const messages = t.hedera.messages.get(t.machine.state.ledgerTopic!) ?? [];
  return messages.map((m) => decodeHcsMessage(LedgerLineMessageSchema, m)).filter((l) => l.ok && l.message.line.kind === "revenue").length;
}

async function paidCall(t: TestMachine, transaction: string) {
  const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: { n: 1 } });
  const post = (headers: Record<string, string> = {}) => t.machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers } });
  const required = await post();
  expect(required.status).toBe(402);
  const response = await post({ "payment-signature": payFor(required, { transaction }).header });
  return { sealed, response };
}

async function machineWith(options: { facilitator: MockFacilitator; lookup?: (input: SettlementLookupInput) => Promise<SettlementLookupVerdict> }): Promise<TestMachine> {
  const t = await createTestMachine({ role: "skill:demo", config: { skillVersion: "1.0.0" }, facilitators: [options.facilitator], ...(options.lookup ? { settlementLookup: options.lookup } : {}) });
  machines.push(t.machine);
  t.machine.sealedRoute("/run", { price: () => PRICE, handle: async () => ({ status: 200, body: { words: 3 } }) });
  await t.boot();
  return t;
}

describe("a lost facilitator answer: the payer's transaction looked up on the mirror node", () => {
  it("the transfer landed: the call is answered with its receipt, settled on the payer's own transaction, one revenue line (before the fix: 402 'nothing was charged' while the payer had paid)", async () => {
    const facilitator = losingFacilitator();
    const asked: SettlementLookupInput[] = [];
    const t = await machineWith({
      facilitator,
      lookup: async (input) => {
        asked.push(input);
        return "landed";
      },
    });
    const transfer = await signedTransfer(Date.now() - 5_000);
    const { sealed, response } = await paidCall(t, transfer.base64);
    expect(facilitator.landed).toBe(1);
    expect(response.status).toBe(200);
    const inner = await sealed.openResponse(new Uint8Array(await response.arrayBuffer()));
    expect(inner.status).toBe(200);
    expect(inner.receipt).not.toBeNull();
    expect(inner.receipt!.receipt.payment).toBe(transfer.id.replace("@", "-").replace(/\.(\d+)$/, (_m, n: string) => `-${n.padStart(9, "0")}`));
    expect(await revenueLines(t)).toBe(1);
    // the look-up asked for exactly this payment: the payer's transaction, to this machine, at the price
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ transactionId: transfer.id, payTo: t.machine.payTo, amount: 10_000n, payer: "0.0.8001" });
  });

  it("the transfer is not on the mirror node: 402, nothing charged, no receipt, no revenue line", async () => {
    const facilitator = losingFacilitator();
    const t = await machineWith({ facilitator, lookup: async () => "absent" });
    const { response } = await paidCall(t, (await signedTransfer(Date.now() - 5_000)).base64);
    expect(response.status).toBe(402);
    expect(JSON.stringify(await response.json())).toContain("nothing was charged");
    expect(await revenueLines(t)).toBe(0);
  });

  it("the mirror node does not answer: 402 that names the transaction instead of claiming nothing was charged", async () => {
    const t = await machineWith({ facilitator: losingFacilitator(), lookup: async () => "unknown" });
    const transfer = await signedTransfer(Date.now() - 5_000);
    const { response } = await paidCall(t, transfer.base64);
    expect(response.status).toBe(402);
    const text = JSON.stringify(await response.json());
    expect(text).toContain(transfer.id);
    expect(text).not.toContain("nothing was charged");
    expect(await revenueLines(t)).toBe(0);
  });

  it("a facilitator that refuses the payment (verification-side reason) is final: no look-up", async () => {
    const facilitator = createMockFacilitator();
    facilitator.settle = async (_payload, requirements) => ({ success: false, errorReason: "invalid_exact_hedera_payload_insufficient_balance", transaction: "", network: requirements.network, payer: "0.0.8001" });
    let asked = 0;
    const t = await machineWith({
      facilitator,
      lookup: async () => {
        asked++;
        return "landed";
      },
    });
    const { response } = await paidCall(t, (await signedTransfer(Date.now() - 5_000)).base64);
    expect(response.status).toBe(402);
    expect(asked).toBe(0);
    expect(await revenueLines(t)).toBe(0);
  });

  it("an unclear refusal (transaction_failed: submitted, no receipt) is looked up, and a landed transfer is charged once", async () => {
    const facilitator = createMockFacilitator();
    facilitator.settle = async (_payload, requirements) => ({ success: false, errorReason: "transaction_failed", transaction: "", network: requirements.network, payer: "0.0.8001" });
    const t = await machineWith({ facilitator, lookup: async () => "landed" });
    const { response } = await paidCall(t, (await signedTransfer(Date.now() - 5_000)).base64);
    expect(response.status).toBe(200);
    expect(await revenueLines(t)).toBe(1);
  });

  it("without a look-up (the option unset) the old answer stands: 402, nothing charged", async () => {
    const t = await machineWith({ facilitator: losingFacilitator() });
    const { response } = await paidCall(t, (await signedTransfer(Date.now() - 5_000)).base64);
    expect(response.status).toBe(402);
  });
});

/**
 * A payment settled once, presented again (review of the chaos lane, finding 1). Hedera refuses the second submission
 * (DUPLICATE_TRANSACTION, or TRANSACTION_EXPIRED once its window is over) and the facilitator answers
 * `transaction_failed`, an unclear reason: the mirror node then shows the ORIGINAL successful transfer under the same
 * transaction id. Before the fix it was judged "landed", and a gate that had forgotten the payment (15 minutes later,
 * or after a restart) answered and charged the call again: one payment bought a credit pack every 15 minutes.
 */
describe("a settled payment presented again is never a new settlement", () => {
  /** The facilitator: the first settlement succeeds, later ones are refused by Hedera as duplicates. */
  function onceFacilitator(id: string): MockFacilitator & { settles: number } {
    const inner = createMockFacilitator();
    const self = Object.assign(inner, { settles: 0 });
    self.settle = async (_payload, requirements) => {
      self.settles++;
      if (self.settles === 1) return { success: true, transaction: id, network: requirements.network, payer: "0.0.8001" };
      return { success: false, errorReason: "transaction_failed", transaction: "", network: requirements.network, payer: "0.0.8001" };
    };
    return self;
  }
  /** The mirror node: the original transfer, reached consensus at `consensusS` (seconds), forever. */
  function mirrorOf(id: string, consensusS: () => number, payTo: () => string = () => "0.0.9000") {
    const dashed = id.replace("@", "-").replace(/\.(\d+)$/, (_m, n: string) => `-${n.padStart(9, "0")}`);
    let asked = 0;
    const moves = () => [
      { token_id: "0.0.429274", account: "0.0.8001", amount: -10_000 },
      { token_id: "0.0.429274", account: payTo(), amount: 10_000 },
    ];
    const mirror = { getJson: async () => (asked++, { transactions: [{ transaction_id: dashed, nonce: 0, scheduled: false, result: "SUCCESS", consensus_timestamp: `${consensusS()}.000000000`, token_transfers: moves() }] }) };
    return { mirror, asked: () => asked };
  }

  async function buy(gate: PaymentGate, transaction: string) {
    const { header } = payFor(await gate.paymentRequired(PRICE), { transaction });
    const decision = await gate.check(new Headers({ "payment-signature": header }), PRICE);
    if (decision.kind !== "verified") return { checked: false as const, text: JSON.stringify(await decision.response.json()) };
    const settled = await gate.settle(decision.payment, PRICE);
    return { checked: true as const, settled, text: settled.ok ? "" : JSON.stringify(await settled.response.json()) };
  }

  it("after the replay memory (16 min) or on a restarted gate: refused, nothing accepted twice (before the fix: settled again, on the original transaction)", async () => {
    const t0 = Date.now();
    const transfer = await signedTransfer(t0 - 5_000);
    const facilitator = onceFacilitator(transfer.id);
    const { mirror, asked } = mirrorOf(transfer.id, () => Math.floor((t0 + 1_000) / 1000));
    let clock = t0;
    const gate = () => new PaymentGate({ facilitators: [facilitator], payTo: () => "0.0.9000", now: () => clock, settlementLookup: mirrorSettlementLookup({ mirror, sleep: async () => {} }) });
    const g1 = gate();
    const first = await buy(g1, transfer.base64);
    expect(first.checked && first.settled.ok).toBe(true);
    clock += 2_000;
    // at once: the gate's own memory refuses it before the facilitator
    expect((await buy(g1, transfer.base64)).checked).toBe(false);

    // a restarted gate, inside the payment's validity window: the mirror node's record predates this attempt
    clock = t0 + 30_000;
    const restarted = await buy(gate(), transfer.base64);
    expect(restarted.checked).toBe(true);
    if (!restarted.checked) return;
    expect(restarted.settled.ok).toBe(false);
    if (restarted.settled.ok) return;
    // a restarted gate never saw it settle: refused, but not counted as the payer's doing (the record could be
    // "earlier" only because the machine's clock runs ahead of Hedera's: review of the look-up, 4/12, finding 4)
    expect(restarted.settled.refused).toBe(false);
    expect(restarted.text).toContain("already settled earlier");
    expect(asked()).toBe(1);

    // 16 minutes later, on the first gate (its memory gone): the payment has expired, no look-up at all
    clock = t0 + 16 * 60_000;
    const late = await buy(g1, transfer.base64);
    expect(late.checked).toBe(true);
    if (!late.checked) return;
    if (late.settled.ok) throw new Error("expected a refused settlement");
    expect(late.settled.refused).toBe(true);
    expect(late.text).not.toContain(transfer.id);
    expect(asked()).toBe(1);
    expect(facilitator.settles).toBe(3); // only the first moved money, and only the first was accepted
  });

  it("through a paid route in the clear (the credit pack): a restarted machine refuses the replay, no pack is issued", async () => {
    const t0 = Date.now();
    const transfer = await signedTransfer(t0 - 40_000); // valid until t0 + 80 s
    const facilitator = onceFacilitator(transfer.id);
    facilitator.settles = 1; // its first settlement happened on the machine before the restart
    let payTo = "";
    const { mirror } = mirrorOf(transfer.id, () => Math.floor((t0 - 35_000) / 1000), () => payTo);
    const issued: string[] = [];
    const machineAt = async (now: () => number) => {
      const t = await createTestMachine({ role: "skill:demo", config: { skillVersion: "1.0.0" }, facilitators: [facilitator], settlementLookup: mirrorSettlementLookup({ mirror, sleep: async () => {} }), now });
      machines.push(t.machine);
      t.machine.app.post("/v1/pack", (c) =>
        t.machine.paidClear(c, PRICE, {
          run: async () => ({ ok: true, value: "pack" }),
          finish: async (value, paid) => (issued.push(`${value}:${paid.txId}`), new Response(JSON.stringify({ ok: true }), { status: 200 })),
        }),
      );
      await t.boot();
      payTo = t.machine.payTo!;
      return t;
    };
    const buyPack = async (t: TestMachine) => {
      const required = await t.machine.app.request("/v1/pack", { method: "POST" });
      expect(required.status).toBe(402);
      return t.machine.app.request("/v1/pack", { method: "POST", headers: { "payment-signature": payFor(required, { transaction: transfer.base64 }).header } });
    };

    const restarted = await buyPack(await machineAt(() => Date.now()));
    expect(restarted.status).toBe(402);
    expect(JSON.stringify(await restarted.json())).toContain("already settled earlier");
    expect(facilitator.settles).toBe(2);

    // 16 minutes later: the payment's window is over, refused before any work or settlement
    const later = await buyPack(await machineAt(() => t0 + 16 * 60_000));
    expect(later.status).toBe(402);
    expect(JSON.stringify(await later.json())).toContain("expires before the call could be settled");
    expect(facilitator.settles).toBe(2);
    expect(issued).toEqual([]);
  });

  it("an unclear refusal while the mirror node does not answer: the 402 names the transaction, and the payer is not counted as having left the call unpaid", async () => {
    const facilitator = createMockFacilitator();
    facilitator.settle = async (_payload, requirements) => ({ success: false, errorReason: "transaction_failed", transaction: "", network: requirements.network, payer: "0.0.8001" });
    const transfer = await signedTransfer(Date.now() - 5_000);
    const gate = new PaymentGate({ facilitators: [facilitator], payTo: () => "0.0.9000", settlementLookup: async () => "unknown" });
    const result = await buy(gate, transfer.base64);
    expect(result.checked).toBe(true);
    if (!result.checked || result.settled.ok) throw new Error("expected a refused settlement");
    expect(result.settled.refused).toBe(false);
    expect(result.text).toContain(transfer.id);
    expect(result.text).not.toContain("nothing was charged");
  });
});

describe("judgeSettlement: the mirror node's record of the payer's transaction", () => {
  const input = { transactionId: "0.0.7000@1796900000.000000042", payTo: "0.0.9000", payer: "0.0.8001", asset: "0.0.429274", amount: 10_000n, notBefore: 1_796_900_001_000 };
  const tx = (result: string, transfers: Array<[string, string, number]>, consensus = "1796900002.500000000") => ({ transactions: [{ transaction_id: "0.0.7000-1796900000-000000042", nonce: 0, scheduled: false, result, consensus_timestamp: consensus, token_transfers: transfers.map(([token_id, account, amount]) => ({ token_id, account, amount })) }] });

  it("landed: SUCCESS, the price to payTo, debited from the payer", () => {
    expect(judgeSettlement(tx("SUCCESS", [["0.0.429274", "0.0.8001", -10_000], ["0.0.429274", "0.0.9000", 10_000]]), input)).toBe("landed");
  });
  it("failed: a failed result, another amount, another payee, another token, or another payer", () => {
    expect(judgeSettlement(tx("INSUFFICIENT_TOKEN_BALANCE", [["0.0.429274", "0.0.8001", -10_000], ["0.0.429274", "0.0.9000", 10_000]]), input)).toBe("failed");
    expect(judgeSettlement(tx("SUCCESS", [["0.0.429274", "0.0.8001", -1], ["0.0.429274", "0.0.9000", 1]]), input)).toBe("failed");
    expect(judgeSettlement(tx("SUCCESS", [["0.0.429274", "0.0.8001", -10_000], ["0.0.429274", "0.0.9999", 10_000]]), input)).toBe("failed");
    expect(judgeSettlement(tx("SUCCESS", [["0.0.5449", "0.0.8001", -10_000], ["0.0.5449", "0.0.9000", 10_000]]), input)).toBe("failed");
    expect(judgeSettlement(tx("SUCCESS", [["0.0.429274", "0.0.7777", -10_000], ["0.0.429274", "0.0.9000", 10_000]]), input)).toBe("failed");
  });
  it("earlier: the same payment reached consensus before this attempt started (a settled payment presented again), never landed", () => {
    const paid: Array<[string, string, number]> = [["0.0.429274", "0.0.8001", -10_000], ["0.0.429274", "0.0.9000", 10_000]];
    expect(judgeSettlement(tx("SUCCESS", paid, "1796900000.999000000"), input)).toBe("earlier");
    expect(judgeSettlement(tx("SUCCESS", paid, "1796900001.000000000"), input)).toBe("landed"); // at notBefore: this attempt
    // a record without a readable consensus time cannot be shown to be this attempt
    expect(judgeSettlement(tx("SUCCESS", paid, "soon"), input)).toBe("failed");
    expect(judgeSettlement({ transactions: [{ transaction_id: "0.0.7000-1796900000-000000042", nonce: 0, scheduled: false, result: "SUCCESS", token_transfers: paid.map(([token_id, account, amount]) => ({ token_id, account, amount })) }] }, input)).toBe("failed");
  });
  it("absent: a 404 (null), another transaction id, or an unreadable answer", () => {
    expect(judgeSettlement(null, input)).toBe("absent");
    expect(judgeSettlement({ transactions: [{ transaction_id: "0.0.7000-1796900000-000000043", result: "SUCCESS" }] }, input)).toBe("absent");
    expect(judgeSettlement({ nope: true }, input)).toBe("absent");
  });
});

describe("mirrorSettlementLookup: asks until the deadline, at least once", () => {
  const base = { transactionId: "0.0.7000@1796900000.000000042", payTo: "0.0.9000", payer: "0.0.8001", asset: "0.0.429274", amount: 10_000n, notBefore: 0 };
  const landed = { transactions: [{ transaction_id: "0.0.7000-1796900000-000000042", nonce: 0, scheduled: false, result: "SUCCESS", consensus_timestamp: "1796900002.000000000", token_transfers: [{ token_id: "0.0.429274", account: "0.0.8001", amount: -10_000 }, { token_id: "0.0.429274", account: "0.0.9000", amount: 10_000 }] }] };

  it("finds a transaction that appears on the mirror node after a few look-ups (the mirror node's lag)", async () => {
    let clock = 0;
    const paths: string[] = [];
    const answers = [null, null, landed];
    const lookup = mirrorSettlementLookup({ mirror: { getJson: async (p) => (paths.push(p), answers.shift() ?? null) }, everyMs: 1000, now: () => clock, sleep: async (ms) => void (clock += ms) });
    expect(await lookup({ ...base, deadline: 10_000 })).toEqual({ verdict: "landed", consensusAt: 1_796_900_002_000 });
    expect(paths).toEqual(Array(3).fill("/api/v1/transactions/0.0.7000-1796900000-000000042"));
  });

  it("absent at the deadline; one look-up even with no time left; unknown when the mirror node never answered", async () => {
    let clock = 0;
    let calls = 0;
    const absent = mirrorSettlementLookup({ mirror: { getJson: async () => (calls++, null) }, everyMs: 1000, now: () => clock, sleep: async (ms) => void (clock += ms) });
    expect((await absent({ ...base, deadline: 3_000 })).verdict).toBe("absent");
    expect(calls).toBe(4); // at 0, 1, 2 and 3 s (the deadline itself)
    calls = 0;
    expect((await absent({ ...base, deadline: -1 })).verdict).toBe("absent");
    expect(calls).toBe(1);
    const down = mirrorSettlementLookup({ mirror: { getJson: async () => Promise.reject(new Error("503")) }, everyMs: 1000, now: () => clock, sleep: async (ms) => void (clock += ms) });
    expect((await down({ ...base, deadline: clock + 2_000 })).verdict).toBe("unknown");
  });
});
