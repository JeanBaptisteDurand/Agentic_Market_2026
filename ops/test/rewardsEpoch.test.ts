import { describe, expect, it } from "vitest";
import { parseShareBps, planEpoch, poolAmount, RewardsRuleError, type EpochInput, type SkillFacts } from "../src/rewards/epoch.ts";

const USDC = 1_000_000n;
const settings = { reserve: 0n, shareBps: 5000, cap: 5n * USDC };

function skill(over: Partial<SkillFacts> & { id: string }): SkillFacts {
  return {
    version: "1.0.0",
    status: "verified",
    creator: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
    creatorAccount: "0.0.9000001",
    creatorCanReceive: true,
    votes: 2n,
    averageRatingX100: 450n,
    paidCalls: 3,
    ...over,
  };
}

const input = (skills: SkillFacts[], over: Partial<EpochInput> = {}): EpochInput => ({ platformBalance: 4n * USDC, settings, skills, ours: new Map([["0.0.11735545", "team"]]), ...over });

describe("rule v1: the pool", () => {
  it("is (balance - reserve) x share, capped", () => {
    expect(poolAmount(4n * USDC, settings)).toBe(2n * USDC);
    expect(poolAmount(4n * USDC, { ...settings, reserve: 1n * USDC })).toBe(1_500_000n);
    expect(poolAmount(40n * USDC, settings)).toBe(5n * USDC);
    expect(poolAmount(1n * USDC, { ...settings, reserve: 2n * USDC })).toBe(0n);
    expect(poolAmount(3n, settings)).toBe(1n); // rounded down
    expect(poolAmount(4n * USDC, { ...settings, shareBps: 10_000, cap: 100n * USDC })).toBe(4n * USDC);
  });

  it("reads the share as basis points", () => {
    expect(parseShareBps("0.5")).toBe(5000);
    expect(parseShareBps("1")).toBe(10_000);
    expect(parseShareBps("0")).toBe(0);
    expect(parseShareBps(".25")).toBe(2500);
    expect(parseShareBps("0.0001")).toBe(1);
    for (const bad of ["1.5", "2", "-0.1", "0.12345", "half", ""]) expect(() => parseShareBps(bad)).toThrow(RewardsRuleError);
  });
});

describe("rule v1: eligibility", () => {
  it("excludes flagged, unverified, unused and unvoted skills, in that order", () => {
    const plan = planEpoch(
      input([
        skill({ id: "flagged-one", status: "flagged", votes: 9n }),
        skill({ id: "pending-one", status: "pending" }),
        skill({ id: "revoked-one", status: "revoked" }),
        skill({ id: "unused", paidCalls: 0 }),
        skill({ id: "unvoted", votes: 0n, averageRatingX100: 0n }),
        skill({ id: "flagged-unused", status: "flagged", paidCalls: 0, votes: 0n }),
      ]),
    );
    const reasons = Object.fromEntries(plan.skills.map((s) => [s.id, s.excluded]));
    expect(reasons).toEqual({ "flagged-one": "flagged", "pending-one": "not-verified", "revoked-one": "not-verified", unused: "no-paid-call", unvoted: "no-vote", "flagged-unused": "flagged" });
    expect(plan.skills.every((s) => s.weight === 0n && s.share === 0n && s.recipient === null)).toBe(true);
    expect(plan.payouts).toEqual([]);
    expect(plan.pool.remainder).toBe(plan.pool.amount);
  });

  it("weights votes x average rating x paid calls and pays the creator", () => {
    const plan = planEpoch(input([skill({ id: "a", votes: 2n, averageRatingX100: 450n, paidCalls: 3 }), skill({ id: "b", votes: 1n, averageRatingX100: 300n, paidCalls: 1, creatorAccount: "0.0.9000002" })]));
    const [a, b] = plan.skills;
    expect(a?.weight).toBe(2700n);
    expect(b?.weight).toBe(300n);
    // pool 2 USDC: 2 x 2700/3000 = 1.8, 2 x 300/3000 = 0.2
    expect(a?.share).toBe(1_800_000n);
    expect(b?.share).toBe(200_000n);
    expect(plan.payouts).toEqual([
      { account: "0.0.9000001", amount: 1_800_000n },
      { account: "0.0.9000002", amount: 200_000n },
    ]);
    expect(plan.pool.paid).toBe(2n * USDC);
    expect(plan.pool.remainder).toBe(0n);
  });

  it("never pays our own accounts: their share stays in the pool", () => {
    const plan = planEpoch(input([skill({ id: "ours", creatorAccount: "0.0.11735545" }), skill({ id: "theirs", creatorAccount: "0.0.9000002" })]));
    const ours = plan.skills.find((s) => s.id === "ours");
    expect(ours?.excluded).toBe("ours");
    expect(ours?.note).toBe("team");
    expect(ours?.share).toBe(1n * USDC); // computed, shown, kept
    expect(ours?.recipient).toBeNull();
    expect(plan.payouts).toEqual([{ account: "0.0.9000002", amount: 1n * USDC }]);
    expect(plan.pool.remainder).toBe(1n * USDC);
  });

  it("keeps the share of a creator without an account or who cannot receive Circle USDC", () => {
    const plan = planEpoch(input([skill({ id: "no-account", creatorAccount: null }), skill({ id: "not-associated", creatorAccount: "0.0.9000003", creatorCanReceive: false })]));
    expect(plan.skills.map((s) => s.excluded)).toEqual(["no-creator-account", "usdc-not-receivable"]);
    expect(plan.payouts).toEqual([]);
    expect(plan.pool.remainder).toBe(plan.pool.amount);
  });

  it("rounds each share down; the remainder stays in the pool", () => {
    const plan = planEpoch(input([skill({ id: "a", creatorAccount: "0.0.9000001" }), skill({ id: "b", creatorAccount: "0.0.9000002" }), skill({ id: "c", creatorAccount: "0.0.9000003" })], { platformBalance: 200n }));
    expect(plan.pool.amount).toBe(100n);
    expect(plan.skills.map((s) => s.share)).toEqual([33n, 33n, 33n]);
    expect(plan.pool.paid).toBe(99n);
    expect(plan.pool.remainder).toBe(1n);
  });

  it("sums one creator's skills into one payout, accounts in order", () => {
    const plan = planEpoch(input([skill({ id: "z", creatorAccount: "0.0.10" }), skill({ id: "y", creatorAccount: "0.0.9" }), skill({ id: "x", creatorAccount: "0.0.10" })]));
    expect(plan.payouts.map((p) => p.account)).toEqual(["0.0.9", "0.0.10"]);
    expect(plan.payouts[1]?.amount).toBe(plan.skills.filter((s) => s.creatorAccount === "0.0.10").reduce((s, l) => s + l.share, 0n));
  });

  it("pays nothing from an empty pool and lists skills by id whatever the read order", () => {
    const plan = planEpoch(input([skill({ id: "b" }), skill({ id: "a", creatorAccount: "0.0.9000002" })], { platformBalance: 0n }));
    expect(plan.skills.map((s) => s.id)).toEqual(["a", "b"]);
    expect(plan.payouts).toEqual([]);
    expect(plan.pool).toMatchObject({ amount: 0n, paid: 0n, remainder: 0n });
  });

  it("refuses bad inputs", () => {
    expect(() => planEpoch(input([skill({ id: "a" }), skill({ id: "a" })]))).toThrow(/twice/);
    expect(() => planEpoch(input([skill({ id: "a", paidCalls: -1 })]))).toThrow(RewardsRuleError);
    expect(() => planEpoch(input([skill({ id: "a", creatorAccount: "alice" })]))).toThrow(RewardsRuleError);
    expect(() => planEpoch(input([], { settings: { ...settings, shareBps: 10_001 } }))).toThrow(RewardsRuleError);
  });
});
