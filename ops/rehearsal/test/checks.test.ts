/** The verdicts of B15 (first video-cut call) and B13 (the AI agent's name): each branch, and what must fail. */
import { describe, expect, it } from "vitest";
import { b13Verdict, firstPlanVerdict } from "../src/checks.ts";

const fallback = ["plan.not.bought insufficient-funds signed=false", "plan.price.kept 0.015"];

describe("firstPlanVerdict (B15 with the prepaid credit)", () => {
  it("passes the fallback: not bought for lack of funds, nothing signed, the price kept, no provider plan, no cost line", () => {
    const v = firstPlanVerdict({ events: fallback, providerPlans: 0, ledger: ["hbar-fee:1", "revenue:50000"] });
    expect(v.ok).toBe(true);
  });

  it("passes a plan bought once with its one cost line and one provider completion", () => {
    expect(firstPlanVerdict({ events: ["plan.bought 0.015"], providerPlans: 1, ledger: ["usdc-cost:15000", "revenue:50000"] }).ok).toBe(true);
  });

  it("fails a plan.not.bought with another code, or signed", () => {
    expect(firstPlanVerdict({ events: ["plan.not.bought over-payer-cap signed=false"], providerPlans: 0, ledger: [] }).ok).toBe(false);
    expect(firstPlanVerdict({ events: ["plan.not.bought timeout signed=true", "plan.price.kept 0.015"], providerPlans: 0, ledger: [] }).ok).toBe(false);
  });

  it("fails a fallback whose price was not kept, or kept at another amount", () => {
    expect(firstPlanVerdict({ events: [fallback[0]!], providerPlans: 0, ledger: [] }).ok).toBe(false);
    expect(firstPlanVerdict({ events: [fallback[0]!, "plan.price.not.kept"], providerPlans: 0, ledger: [] }).ok).toBe(false);
    expect(firstPlanVerdict({ events: [fallback[0]!, "plan.price.kept 0.005"], providerPlans: 0, ledger: [] }).ok).toBe(false);
  });

  it("fails a fallback that still reached the provider or wrote a cost line", () => {
    expect(firstPlanVerdict({ events: fallback, providerPlans: 1, ledger: [] }).ok).toBe(false);
    expect(firstPlanVerdict({ events: fallback, providerPlans: 0, ledger: ["usdc-cost:15000"] }).ok).toBe(false);
  });

  it("fails a plan bought with no cost line, twice, at another price, or with other events", () => {
    expect(firstPlanVerdict({ events: ["plan.bought 0.015"], providerPlans: 1, ledger: [] }).ok).toBe(false);
    expect(firstPlanVerdict({ events: ["plan.bought 0.015", "plan.bought 0.015"], providerPlans: 2, ledger: ["usdc-cost:15000", "usdc-cost:15000"] }).ok).toBe(false);
    expect(firstPlanVerdict({ events: ["plan.bought 0.02"], providerPlans: 1, ledger: ["usdc-cost:15000"] }).ok).toBe(false);
    expect(firstPlanVerdict({ events: ["plan.bought 0.015", "plan.price.kept 0.015"], providerPlans: 1, ledger: ["usdc-cost:15000"] }).ok).toBe(false);
    expect(firstPlanVerdict({ events: ["plan.bought 0.015"], providerPlans: 0, ledger: ["usdc-cost:15000"] }).ok).toBe(false);
  });

  it("fails no plan event at all (nothing tried, nothing kept)", () => {
    expect(firstPlanVerdict({ events: [], providerPlans: 0, ledger: [] }).ok).toBe(false);
  });
});

describe("b13Verdict (the AI agent's name)", () => {
  it("passes a new name when the indexer lists the agent launched earlier in this run", () => {
    expect(b13Verdict(["dca-1"], "dca-2", "dca-1").ok).toBe(true);
  });

  it("fails a name the indexer already lists for the owner", () => {
    expect(b13Verdict(["dca-1", "dca-2"], "dca-2", "dca-1").ok).toBe(false);
    expect(b13Verdict(["dca-1"], "dca-1", null).ok).toBe(false);
  });

  it("fails when the agent launched earlier in this run is not listed (an empty or stale list proves nothing)", () => {
    expect(b13Verdict([], "dca-1", "dca-1").ok).toBe(false);
    expect(b13Verdict(["dca-7"], "dca-8", "dca-1").ok).toBe(false);
  });

  it("with no earlier launch in this run, passes any name the indexer does not list", () => {
    expect(b13Verdict([], "dca-1", null).ok).toBe(true);
  });
});
