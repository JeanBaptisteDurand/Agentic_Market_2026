import { isHashscanUrl, hashscanTransactionUrl, type LedgerLine } from "@am/sdk";
import { silentLogger } from "@am/enclave-kit";
import { describe, expect, it } from "vitest";
import { RecipientBook, splitAmounts, splitBase, splitLedgerLine, splitLegs, Splitter, SplitError } from "../src/split.ts";
import { CREATOR, fakeReads, fakeTransfers, MACHINE_ACCOUNT, OPERATOR, PLATFORM } from "./helpers.ts";

const BPS = { creator: 8500, operator: 1000, platform: 500 };

function splitter(options: { transfers?: ReturnType<typeof fakeTransfers>; reads?: ReturnType<typeof fakeReads>; base?: "net" | "gross"; unknownMaxMs?: number } = {}) {
  const lines: LedgerLine[] = [];
  const transfers = options.transfers ?? fakeTransfers();
  const reads = options.reads ?? fakeReads();
  const s = new Splitter({
    transfers,
    recipients: new RecipientBook({ reads, machineAddress: "0x00000000000000000000000000000000000000aa" }),
    ledger: { append: (line) => lines.push(line) },
    account: () => MACHINE_ACCOUNT,
    base: options.base ?? "net",
    log: silentLogger,
    retryMs: 1,
    ...(options.unknownMaxMs === undefined ? {} : { unknownMaxMs: options.unknownMaxMs }),
  });
  return { s, lines, transfers };
}

describe("the split's amounts", () => {
  it("sums exactly, whatever the amount", () => {
    for (const total of [0n, 1n, 7n, 35_000n, 50_000n, 99_999n, 1_000_001n]) {
      const parts = splitAmounts(total, BPS);
      expect(parts.creator + parts.operator + parts.platform).toBe(total);
      expect(parts.creator).toBe((total * 8500n) / 10_000n);
    }
    expect(splitAmounts(50_000n, BPS)).toEqual({ creator: 42_500n, operator: 5_000n, platform: 2_500n });
  });

  it("shares the net (price less the plan) by default, the whole price in gross", () => {
    expect(splitBase(50_000n, 15_000n, "net")).toBe(35_000n);
    expect(splitBase(50_000n, 15_000n, "gross")).toBe(50_000n);
    expect(splitBase(10_000n, 15_000n, "net")).toBe(0n);
    expect(splitAmounts(35_000n, BPS)).toEqual({ creator: 29_750n, operator: 3_500n, platform: 1_750n });
  });

  it("refuses a split that does not add up to 10000", () => {
    expect(() => splitAmounts(100n, { creator: 9000, operator: 1000, platform: 1 })).toThrow(SplitError);
  });

  it("drops zero parts and merges parts to the same account (one transfer list)", () => {
    expect(splitLegs(100n, { creator: 10_000, operator: 0, platform: 0 }, { creator: "0.0.1", operator: "0.0.2", platform: "0.0.3" })).toEqual([{ role: "creator", account: "0.0.1", amount: 100n }]);
    expect(splitLegs(100n, BPS, { creator: "0.0.1", operator: "0.0.3", platform: "0.0.3" })).toEqual([
      { role: "creator", account: "0.0.1", amount: 85n },
      { role: "operator", account: "0.0.3", amount: 15n },
    ]);
  });
});

describe("the splitter", () => {
  it("makes ONE transfer with three recipients from the chain, and writes one ledger line", async () => {
    const { s, lines, transfers } = splitter();
    s.enqueue({ paymentTx: "0.0.7000-1796900001-000000042", gross: 50_000n, costs: 15_000n, creatorAddress: CREATOR.address, bps: BPS });
    await s.flush();
    expect(transfers.sent).toHaveLength(1);
    const [sent] = transfers.sent;
    expect(sent!.from).toBe(MACHINE_ACCOUNT);
    expect(sent!.legs).toEqual([
      { role: "creator", account: CREATOR.account, amount: 29_750n },
      { role: "operator", account: OPERATOR.account, amount: 3_500n },
      { role: "platform", account: PLATFORM.account, amount: 1_750n },
    ]);
    expect(sent!.legs.reduce((a, l) => a + l.amount, 0n)).toBe(35_000n);
    expect(lines).toEqual([{ kind: "usdc-cost", amount: "35000", asset: "USDC", counterparty: CREATOR.account, txId: sent!.txId, receiptHash: null, at: expect.any(Number) }]);
    const link = hashscanTransactionUrl(lines[0]!.txId!);
    expect(isHashscanUrl(link)).toBe(true);
    expect(link).not.toContain("@");
    expect(s.history[0]!.link).toBe(link);
  });

  it("says the kept plan price on the split line with the fixed code plan-reserve, on a net split only", async () => {
    const { s, lines, transfers } = splitter();
    s.enqueue({ paymentTx: "0.0.7000-1796900001-000000050", gross: 50_000n, costs: 0n, kept: 15_000n, creatorAddress: CREATOR.address, bps: BPS });
    await s.flush();
    expect(transfers.sent[0]!.legs.reduce((a, l) => a + l.amount, 0n)).toBe(35_000n);
    // amount = what was paid out; kept is said beside it, never added to it
    expect(lines).toEqual([
      { kind: "usdc-cost", amount: "35000", asset: "USDC", counterparty: CREATOR.account, txId: transfers.sent[0]!.txId, receiptHash: null, at: expect.any(Number), reason: "plan-reserve", kept: "15000" },
    ]);
    // a gross split ignores kept: its line has no code
    const gross = splitter({ base: "gross" });
    gross.s.enqueue({ paymentTx: "0.0.7000-1796900001-000000051", gross: 50_000n, costs: 0n, kept: 15_000n, creatorAddress: CREATOR.address, bps: BPS });
    await gross.s.flush();
    expect(gross.lines).toEqual([expect.not.objectContaining({ reason: expect.anything() })]);
    expect(gross.lines[0]!.kept).toBeUndefined();
    // nothing kept: no code
    expect(splitLedgerLine({ txId: transfers.sent[0]!.txId, total: 1n, counterparty: CREATOR.account, at: 1796900000, kept: 0n })).not.toHaveProperty("reason");
  });

  it("splits a payment once, even when it is queued twice", async () => {
    const { s, transfers } = splitter();
    const job = { paymentTx: "0.0.7000-1796900001-000000042", gross: 50_000n, costs: 0n, creatorAddress: CREATOR.address, bps: BPS };
    s.enqueue(job);
    s.enqueue(job);
    await s.flush();
    s.enqueue(job);
    await s.flush();
    expect(transfers.sent).toHaveLength(1);
  });

  it("gives the operator's part to the platform when the machine named no operator", async () => {
    const { s, transfers } = splitter({ reads: fakeReads({ operator: null }) });
    s.enqueue({ paymentTx: "0.0.7000-1796900001-000000043", gross: 50_000n, costs: 0n, creatorAddress: CREATOR.address, bps: BPS });
    await s.flush();
    expect(transfers.sent[0]!.legs).toEqual([
      { role: "creator", account: CREATOR.account, amount: 42_500n },
      { role: "operator", account: PLATFORM.account, amount: 7_500n },
    ]);
  });

  it("never sends a second transfer while the first one's outcome is unknown, and keeps it in failed (not dropped)", async () => {
    const transfers = fakeTransfers({ outcome: ["throw"], status: "unknown" });
    const { s, lines } = splitter({ transfers, unknownMaxMs: 50 });
    s.enqueue({ paymentTx: "0.0.7000-1796900001-000000044", gross: 50_000n, costs: 0n, creatorAddress: CREATOR.address, bps: BPS });
    await s.flush();
    expect(transfers.prepared).toBe(1);
    expect(transfers.statusAsked.length).toBeGreaterThan(0);
    expect(lines).toEqual([]);
    expect(s.failed).toMatchObject([{ reason: "outcome-unknown", txId: transfers.statusAsked[0], job: { paymentTx: "0.0.7000-1796900001-000000044" } }]);
    // queued again later, it looks the old transfer up first: nothing new is sent while it is unknown
    const before = transfers.statusAsked.length;
    expect(s.retryFailed()).toBe(1);
    await s.flush();
    expect(transfers.statusAsked.length).toBeGreaterThan(before);
    expect(transfers.prepared).toBe(1);
  });

  it("keeps looking an unknown outcome up past the attempt count, until the mirror node answers", async () => {
    const transfers = fakeTransfers({ outcome: ["throw"], status: [...Array<"unknown">(20).fill("unknown"), "success"] });
    const { s, lines } = splitter({ transfers });
    s.enqueue({ paymentTx: "0.0.7000-1796900001-000000049", gross: 50_000n, costs: 0n, creatorAddress: CREATOR.address, bps: BPS });
    await s.flush();
    expect(transfers.statusAsked).toHaveLength(21);
    expect(transfers.prepared).toBe(1);
    expect(lines).toHaveLength(1);
    expect(s.failed).toEqual([]);
  });

  it("stops after a few refusals (each pays a fee), keeps the split in failed, and can queue it again", async () => {
    const transfers = fakeTransfers({ outcome: ["refused", "refused", "refused", "ok"] });
    const { s, lines } = splitter({ transfers });
    const job = { paymentTx: "0.0.7000-1796900001-000000050", gross: 50_000n, costs: 0n, creatorAddress: CREATOR.address, bps: BPS };
    s.enqueue(job);
    await s.flush();
    expect(transfers.prepared).toBe(3);
    expect(lines).toEqual([]);
    expect(s.failed).toMatchObject([{ reason: "refused", job: { paymentTx: job.paymentTx } }]);
    // queued again by the payment hook: still one split only
    s.enqueue(job);
    await s.flush();
    expect(transfers.prepared).toBe(3);
    // the operator fixed the cause (association): retried, done once
    s.retryFailed();
    await s.flush();
    expect(transfers.prepared).toBe(4);
    expect(lines).toHaveLength(1);
    expect(s.failed).toEqual([]);
  });

  it("records a transfer found successful after an unknown outcome, without sending it again", async () => {
    const transfers = fakeTransfers({ outcome: ["throw"], status: "success" });
    const { s, lines } = splitter({ transfers });
    s.enqueue({ paymentTx: "0.0.7000-1796900001-000000045", gross: 50_000n, costs: 0n, creatorAddress: CREATOR.address, bps: BPS });
    await s.flush();
    expect(transfers.prepared).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.counterparty).toBe(CREATOR.account);
  });

  it("tries a new transfer after a refused one", async () => {
    const transfers = fakeTransfers({ outcome: ["refused", "ok"] });
    const { s, lines } = splitter({ transfers });
    s.enqueue({ paymentTx: "0.0.7000-1796900001-000000046", gross: 50_000n, costs: 0n, creatorAddress: CREATOR.address, bps: BPS });
    await s.flush();
    expect(transfers.prepared).toBe(2);
    expect(lines).toHaveLength(1);
  });

  it("waits (no transfer) when the creator's account cannot be found", async () => {
    const transfers = fakeTransfers();
    const { s, lines } = splitter({ transfers });
    s.enqueue({ paymentTx: "0.0.7000-1796900001-000000047", gross: 50_000n, costs: 0n, creatorAddress: "0x9999999999999999999999999999999999999999", bps: BPS });
    await s.flush();
    expect(transfers.prepared).toBe(0);
    expect(lines).toEqual([]);
    expect(s.failed).toMatchObject([{ reason: "error" }]);
  });

  it("shares nothing when the plan cost the whole price", async () => {
    const { s, transfers, lines } = splitter();
    s.enqueue({ paymentTx: "0.0.7000-1796900001-000000048", gross: 15_000n, costs: 15_000n, creatorAddress: CREATOR.address, bps: BPS });
    await s.flush();
    expect(transfers.prepared).toBe(0);
    expect(lines).toEqual([]);
  });
});
