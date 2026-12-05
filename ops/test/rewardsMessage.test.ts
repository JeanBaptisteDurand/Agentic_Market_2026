import { LedgerLineMessageSchema, encodeHcsMessage } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { countPaidCalls, revenueLines, type Settlement } from "../src/rewards/calls.ts";
import { planEpoch, type SkillFacts } from "../src/rewards/epoch.ts";
import { EpochWindowError, RewardsEpochMessageSchema, encodeRewardsEpoch, nextWindow, payoutMemo, previousEpochs, rewardsEpochMessage, type TopicMessage } from "../src/rewards/message.ts";

const PLATFORM = "0.0.11735479";
const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

const facts: SkillFacts = {
  id: "video-cut",
  version: "1.0.0",
  status: "verified",
  creator: "0x5B38Da6a701c568545dCfcB03FcB875f56beddC4",
  creatorAccount: "0.0.9000001",
  creatorCanReceive: true,
  votes: 2n,
  averageRatingX100: 450n,
  paidCalls: 3,
};
const window = { epoch: 2, from: "1796400000.000000000", to: "1796486400.000000000" };

describe("the rewards-epoch message", () => {
  it("has the exact documented format (canonical JSON)", () => {
    const plan = planEpoch({ platformBalance: 4_000_000n, settings: { reserve: 0n, shareBps: 5000, cap: 5_000_000n }, skills: [facts], ours: new Map() });
    const m = rewardsEpochMessage({ window, plan, token: "0.0.429274", platform: PLATFORM, transferTxId: "0.0.11735479-1796486401-000000000" });
    expect(new TextDecoder().decode(encodeRewardsEpoch(m))).toBe(
      '{"epoch":2,"from":"1796400000.000000000","payouts":[{"account":"0.0.9000001","amount":"2000000"}],"platform":"0.0.11735479",' +
        '"pool":{"amount":"2000000","balance":"4000000","cap":"5000000","paid":"2000000","remainder":"0","reserve":"0","shareBps":5000},"rule":"v1",' +
        '"skills":[{"averageRatingX100":"450","creator":"0x5b38da6a701c568545dcfcb03fcb875f56beddc4","creatorAccount":"0.0.9000001","excluded":null,"id":"video-cut","paidCalls":3,"recipient":"0.0.9000001","share":"2000000","status":"verified","version":"1.0.0","votes":"2","weight":"2700"}],' +
        '"to":"1796486400.000000000","token":"0.0.429274","transferTxId":"0.0.11735479-1796486401-000000000","type":"rewards-epoch","v":1}',
    );
  });

  it("needs a transfer id exactly when something is paid, and sums that add up", () => {
    const paying = planEpoch({ platformBalance: 4_000_000n, settings: { reserve: 0n, shareBps: 5000, cap: 5_000_000n }, skills: [facts], ours: new Map() });
    expect(() => rewardsEpochMessage({ window, plan: paying, token: "0.0.429274", platform: PLATFORM, transferTxId: null })).toThrow();
    const empty = planEpoch({ platformBalance: 4_000_000n, settings: { reserve: 0n, shareBps: 5000, cap: 5_000_000n }, skills: [{ ...facts, votes: 0n }], ours: new Map() });
    const m = rewardsEpochMessage({ window, plan: empty, token: "0.0.429274", platform: PLATFORM, transferTxId: null });
    expect(m.payouts).toEqual([]);
    expect(() => rewardsEpochMessage({ window, plan: empty, token: "0.0.429274", platform: PLATFORM, transferTxId: "0.0.1-1-000000000" })).toThrow();
    const bad = { ...m, pool: { ...m.pool, remainder: "1" } };
    expect(RewardsEpochMessageSchema.safeParse(bad).success).toBe(false);
    expect(RewardsEpochMessageSchema.safeParse({ ...m, from: m.to }).success).toBe(false);
  });

  it("names the epoch and its window start in the transfer memo (within 100 bytes)", () => {
    const memo = payoutMemo(window);
    expect(memo).toBe("sealcell rewards-epoch 2 from 1796400000.000000000");
    expect(new TextEncoder().encode(memo).length).toBeLessThanOrEqual(100);
  });
});

function epochMessage(epoch: number, from: string, to: string): Uint8Array {
  const plan = planEpoch({ platformBalance: 0n, settings: { reserve: 0n, shareBps: 5000, cap: 0n }, skills: [], ours: new Map() });
  return encodeRewardsEpoch(rewardsEpochMessage({ window: { epoch, from, to }, plan, token: "0.0.429274", platform: PLATFORM, transferTxId: null }));
}

const register: TopicMessage = { sequenceNumber: 1, consensusTimestamp: "1796427302.948771104", payerAccountId: PLATFORM, bytes: enc({ p: "hcs-2", op: "register" }) };

describe("the epoch number and window", () => {
  it("starts epoch 1 at the topic's first message (the market's opening)", () => {
    const w = nextWindow({ messages: [register], platform: PLATFORM, now: "1796489000.000000000" });
    expect(w).toMatchObject({ epoch: 1, from: "1796427302.948771104", to: "1796489000.000000000", previous: null });
  });

  it("continues from the latest epoch's end, numbered one more than the highest", () => {
    const messages: TopicMessage[] = [
      register,
      { sequenceNumber: 2, consensusTimestamp: "1796440000.000000001", payerAccountId: PLATFORM, bytes: epochMessage(1, "1796427302.948771104", "1796440000.000000000") },
      { sequenceNumber: 3, consensusTimestamp: "1796450000.000000001", payerAccountId: PLATFORM, bytes: epochMessage(2, "1796440000.000000000", "1796450000.000000000") },
    ];
    expect(previousEpochs(messages, PLATFORM).map((e) => e.message.epoch)).toEqual([1, 2]);
    const w = nextWindow({ messages, platform: PLATFORM, now: "1796489000.000000000" });
    expect(w).toMatchObject({ epoch: 3, from: "1796450000.000000000", to: "1796489000.000000000" });
  });

  it("ignores an epoch message written by anyone but the platform account", () => {
    const forged: TopicMessage = { sequenceNumber: 2, consensusTimestamp: "1796440000.000000001", payerAccountId: "0.0.666", bytes: epochMessage(7, "1796427302.948771104", "1796480000.000000000") };
    expect(nextWindow({ messages: [register, forged], platform: PLATFORM, now: "1796489000.000000000" }).epoch).toBe(1);
  });

  it("refuses to pay the same window twice", () => {
    const messages: TopicMessage[] = [register, { sequenceNumber: 2, consensusTimestamp: "1796489000.000000001", payerAccountId: PLATFORM, bytes: epochMessage(1, "1796427302.948771104", "1796489000.000000000") }];
    expect(() => nextWindow({ messages, platform: PLATFORM, now: "1796489000.000000000" })).toThrow(EpochWindowError);
    expect(() => nextWindow({ messages, platform: PLATFORM, now: "1796488000.000000000" })).toThrow(/already covers/);
    expect(() => nextWindow({ messages: [], platform: PLATFORM, now: "1796488000.000000000" })).toThrow(/no message yet/);
  });
});

const MACHINE = "0.0.11737297";
const ledger = (seq: number, ts: string, line: Record<string, unknown>, payer = MACHINE): TopicMessage => ({
  sequenceNumber: seq,
  consensusTimestamp: ts,
  payerAccountId: payer,
  bytes: encodeHcsMessage(LedgerLineMessageSchema, { v: 1, type: "ledger-line", line: { asset: "USDC", receiptHash: null, at: 1796450000, ...line } as never }),
});
const revenue = (txId: string, payer: string, amount = "50000") => ({ kind: "revenue", amount, counterparty: payer, txId });
const settled = (machine: bigint, payers: Record<string, bigint>): Settlement => ({ success: true, credited: new Map([[MACHINE, machine]]), debited: new Map(Object.entries(payers)) });

describe("paid calls", () => {
  const w = { from: "1796440000.000000000", to: "1796460000.000000000" };

  it("reads the revenue lines of the window that the machine wrote", () => {
    const lines = revenueLines(
      [
        ledger(1, "1796439999.999999999", revenue("0.0.700-1796439990-000000000", "0.0.700")), // before the window
        ledger(2, "1796440000.000000000", revenue("0.0.700-1796439999-000000000", "0.0.700")), // its first instant
        ledger(3, "1796450000.000000000", { kind: "usdc-cost", amount: "35000", counterparty: "0.0.701", txId: "0.0.11737297-1796450000-000000000" }),
        ledger(4, "1796450001.000000000", revenue("0.0.702-1796450000-000000000", "0.0.702"), "0.0.666"), // not the machine
        ledger(5, "1796460000.000000000", revenue("0.0.703-1796459999-000000000", "0.0.703")), // the next epoch's
        { sequenceNumber: 6, consensusTimestamp: "1796450002.000000000", payerAccountId: MACHINE, bytes: enc({ not: "a line" }) },
      ],
      MACHINE,
      w,
    );
    expect(lines.map((l) => l.sequenceNumber)).toEqual([2]);
  });

  it("counts a line only when its settlement moved the price from its payer to the machine", () => {
    const lines = revenueLines(
      [
        ledger(1, "1796440001.000000000", revenue("0.0.700-1796440000-000000000", "0.0.700")),
        ledger(2, "1796440002.000000000", revenue("0.0.701-1796440000-000000000", "0.0.701")),
        ledger(3, "1796440003.000000000", revenue("0.0.702-1796440000-000000000", "0.0.702")),
        ledger(4, "1796440004.000000000", revenue("0.0.703-1796440000-000000000", "0.0.703")),
      ],
      MACHINE,
      w,
    );
    const settlements = new Map<string, Settlement | null>([
      ["0.0.700-1796440000-000000000", settled(50000n, { "0.0.700": 50000n })], // good
      ["0.0.701-1796440000-000000000", null], // not on the mirror node
      ["0.0.702-1796440000-000000000", { ...settled(50000n, { "0.0.702": 50000n }), success: false }], // failed
      ["0.0.703-1796440000-000000000", settled(50000n, { "0.0.999": 50000n })], // someone else paid
    ]);
    expect(countPaidCalls(lines, settlements, "0.0.9000001")).toEqual({ paidCalls: 1, unsettled: 3, selfPaid: 0 });
  });

  it("counts the calls of one credit pack within what it paid, and never the creator's own", () => {
    const pack = "0.0.700-1796440000-000000000";
    const lines = revenueLines([1, 2, 3].map((i) => ledger(i, `179644000${i}.000000000`, revenue(pack, "0.0.700", "10000"))), MACHINE, w);
    expect(countPaidCalls(lines, new Map([[pack, settled(20000n, { "0.0.700": 20000n })]]), null)).toEqual({ paidCalls: 2, unsettled: 1, selfPaid: 0 });
    expect(countPaidCalls(lines, new Map([[pack, settled(30000n, { "0.0.700": 30000n })]]), "0.0.700")).toEqual({ paidCalls: 0, unsettled: 0, selfPaid: 3 });
  });
});

describe("docs/contracts/hcs-messages.md", () => {
  it("documents a rewards-epoch example that parses and is the canonical bytes of the plan it shows", async () => {
    const { readFileSync } = await import("node:fs");
    const { REPO_ROOT } = await import("./helpers.ts");
    const page = readFileSync(`${REPO_ROOT}docs/contracts/hcs-messages.md`, "utf8");
    const examples = [...page.matchAll(/<!-- ops schema: RewardsEpochMessageSchema -->\s*```json\n([\s\S]*?)```/g)];
    expect(examples.length).toBe(1);
    const parsed = RewardsEpochMessageSchema.parse(JSON.parse(examples[0]![1]!));
    // the shares are rule v1's: recompute them from the inputs the message carries
    const plan = planEpoch({
      platformBalance: BigInt(parsed.pool.balance),
      settings: { reserve: BigInt(parsed.pool.reserve), shareBps: parsed.pool.shareBps, cap: BigInt(parsed.pool.cap) },
      ours: new Map(parsed.skills.filter((s) => s.excluded === "ours").map((s) => [s.creatorAccount!, "team"])),
      skills: parsed.skills.map((s) => ({ id: s.id, version: s.version, status: s.status, creator: s.creator, creatorAccount: s.creatorAccount, creatorCanReceive: true, votes: BigInt(s.votes), averageRatingX100: BigInt(s.averageRatingX100), paidCalls: s.paidCalls })),
    });
    const again = rewardsEpochMessage({ window: { epoch: parsed.epoch, from: parsed.from, to: parsed.to }, plan, token: parsed.token, platform: parsed.platform, transferTxId: parsed.transferTxId });
    expect(again).toEqual(parsed);
  });
});
