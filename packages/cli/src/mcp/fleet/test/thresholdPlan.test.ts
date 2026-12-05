/**
 * `fleet_plan` and `fleet_launch` for the threshold order (spec S6 § 2 quater) and the green light
 * (§ 2 quinquies): the sentence becomes the order's rules (its amount as both caps, its end date, no
 * AI) and the host's params (its threshold); a soft limit at or above the per-operation maximum is
 * refused, since it would never trigger.
 */
import { decodeHcsMessage, OrderMessageSchema, parseRulesJson } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { readUntil, readSoftLimit, saysNoAi, SMART_DCA_VENUE_GAP_BPS } from "../plan.ts";
import { createFleetTools } from "../tools.ts";
import { fakeFleet, START_MS, VAULT_ID } from "./fakes.ts";

const ORDER = "Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday.";
/** Monday 7/12/2026 00:00 UTC: the end of Sunday, from Thursday 3/12 17:40 UTC (the fakes' clock). */
const END_OF_SUNDAY = 1_796_601_600;

async function plan(instruction: string) {
  const f = fakeFleet();
  const tools = createFleetTools(f.deps);
  return { f, tools, out: await tools.call("fleet_plan", { instruction }) };
}

describe("fleet_plan: the threshold order", () => {
  it("transcribes the spec's sentence: one order of 1 USDC, 1 % below the reference, until the end of Sunday, no AI", async () => {
    const { f, out } = await plan(ORDER);
    expect(out).toMatchObject({
      ok: true,
      draft: { template: "Threshold order", aiModel: null, maxPerOperation: "1.00", dailyCap: "1.00", days: 4, budgetUsdc: "1", budgetAiUsdc: "0", budgetHbar: "25" },
    });
    if (!out.ok || !("draft" in out)) return;
    expect(out.draft.summary).toBe("Draft: Threshold order · buy 1.00 USDC of HBAR once at −1 % · until 2026-12-07 · total budget 1 USDC + 25 HBAR · floor ≥ 0.1973 HBAR/USDC");
    expect(out.draft.rules).toMatchObject({
      template: "threshold-order",
      tokens: [{ token: "0x0000000000000000000000000000000000001549", dailyCap: 1_000_000, maxPerOp: 1_000_000 }],
      topUpToken: "0x0000000000000000000000000000000000001549",
      topUpDailyCap: 0,
      recipients: [],
      endsAt: END_OF_SUNDAY,
      swapRoutes: [{ venue: "V2" }, { venue: "V1" }],
    });
    expect(out.draft.rules.tokens[0]!.softLimit).toBeUndefined();
    // Nothing signed, nothing asked.
    expect(f.ops).toEqual([]);
    expect(f.confirmRequests).toEqual([]);
  });

  it("reads the site's sentence too (no end date: 7 days), and other wordings", async () => {
    const site = await plan("Buy 1 USDC of HBAR once when HBAR drops 5% below today's price");
    expect(site.out).toMatchObject({ ok: true, draft: { template: "Threshold order", days: 7, maxPerOperation: "1.00" } });
    const other = await plan("threshold order: buy 2.5 USDC of HBAR if the price falls 0.5 percent, for 3 days");
    expect(other.out).toMatchObject({ ok: true, draft: { maxPerOperation: "2.50", days: 3, budgetUsdc: "2.5" } });
  });

  it("refuses selling, a fixed price, a missing amount, and an absurd threshold", async () => {
    expect((await plan("Sell 1 USDC of HBAR if it drops 1 %")).out).toMatchObject({ ok: false, error: { code: "not-supported" } });
    expect((await plan("set a stop-loss on my HBAR at 5 %")).out).toMatchObject({ ok: false, error: { code: "not-supported" } });
    expect((await plan("Buy 1 USDC of HBAR if it drops below 0.045")).out).toMatchObject({ ok: false, error: { code: "not-supported", message: expect.stringMatching(/share below the price now/) } });
    expect((await plan("Buy HBAR if it drops 1 %")).out).toMatchObject({ ok: false, error: { code: "invalid-input", message: expect.stringMatching(/how much to buy/) } });
    expect((await plan("Buy 1 USDC of HBAR if it drops 80 %")).out).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    expect((await plan("Buy 1 USDC of ETH if it drops 1 %")).out).toMatchObject({ ok: false, error: { code: "not-supported" } });
  });

  it("the green light on the order: a soft limit under the order's amount, refused at or above it", async () => {
    const ok = await plan("Buy 1.5 USDC of HBAR if it drops 1 % below now, until Sunday. Above 1 USDC, ask me first.");
    expect(ok.out).toMatchObject({ ok: true, draft: { maxPerOperation: "1.50" } });
    if (!ok.out.ok || !("draft" in ok.out)) return;
    expect(ok.out.draft.rules.tokens[0]).toMatchObject({ maxPerOp: 1_500_000, softLimit: 1_000_000 });
    expect(ok.out.draft.summary).toMatch(/asks you above 1\.00/);
    const never = await plan("Buy 1 USDC of HBAR if it drops 1 % below now. Above 1 USDC, ask me first.");
    expect(never.out).toMatchObject({ ok: false, error: { code: "invalid-input", message: expect.stringMatching(/would never trigger: the order is at most 1\.00 USDC/) } });
  });
});

describe("fleet_plan: the green light on Smart DCA+, and no AI", () => {
  it("refuses a soft limit at or above the per-trade maximum (the demo's 0.50): it would never trigger", async () => {
    const { out } = await plan("buy HBAR every hour when it's cheap, max 2 USDC a day, for a week. Above 1 USDC, ask me first.");
    expect(out).toMatchObject({ ok: false, error: { code: "invalid-input", message: expect.stringMatching(/"Ask me above 1\.00 USDC" would never trigger: a trade is at most 0\.50 USDC/) } });
    expect((await plan("buy HBAR every hour when it's cheap, 0.50 USDC per trade, max 2 USDC a day, ask me before anything over 0.50 USDC")).out).toMatchObject({ ok: false, error: { code: "invalid-input" } });
  });

  it("writes a soft limit under the per-trade maximum into the rules (softLimitOf)", async () => {
    const { out } = await plan("buy HBAR every hour when it's cheap, 1.5 USDC per trade, max 3 USDC a day, for 2 days. Above 1 USDC, ask me first.");
    expect(out).toMatchObject({ ok: true, draft: { template: "Smart DCA+", maxPerOperation: "1.50", dailyCap: "3.00" } });
    if (!out.ok || !("draft" in out)) return;
    expect(out.draft.rules.tokens[0]).toMatchObject({ maxPerOp: 1_500_000, softLimit: 1_000_000 });
    expect(out.draft.summary).toBe("Draft: Smart DCA+ · 1.50/trade · 3.00/day · 2 days · asks you above 1.00 · total budget 6 USDC + 0.80 USDC AI + 25 HBAR · floor ≥ 0.1973 HBAR/USDC");
  });

  it("sends the host a 50 % venue gap for Smart DCA+ (testnet's thin V1 and V2 pools differ by 27 %)", async () => {
    const { f, tools, out } = await plan("buy HBAR every hour when it's cheap, max 2 USDC a day, for a week");
    if (!out.ok || !("draft" in out)) throw new Error("plan failed");
    expect(await tools.call("fleet_launch", { draftId: out.draft.draftId })).toMatchObject({ ok: true, agent: { templateId: "smart-dca-plus" } });
    expect(f.launches[0]).toMatchObject({ template: "smart-dca-plus", params: { maxVenueGapBps: SMART_DCA_VENUE_GAP_BPS } });
    expect(SMART_DCA_VENUE_GAP_BPS).toBe(5000);
  });

  it("reads the demo's own sentence: \"an agent that buys HBAR\" is a buy (the planner wanted the bare word \"buy\", 5/12)", async () => {
    for (const sentence of [
      "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day, for a week",
      "Start buying HBAR every hour when it's cheap, max 2 USDC a day, for a week",
    ]) {
      const { out } = await plan(sentence);
      expect(out).toMatchObject({ ok: true, draft: { template: "Smart DCA+", dailyCap: "2.00", days: 7 } });
    }
    expect((await plan("Launch an agent that buys 1 USDC of HBAR if it drops 1 % below now, until Sunday")).out).toMatchObject({ ok: true, draft: { template: "Threshold order" } });
  });

  it("still refuses what is not a new buy: a question, a sale that buys back, an order for an agent that exists (review of 5/12)", async () => {
    for (const q of ["Should I be buying HBAR?", "Is HBAR worth buying?", "What do you think about buying HBAR?"]) {
      expect((await plan(q)).out).toMatchObject({ ok: false });
    }
    expect((await plan("Launch an agent that sells HBAR when it's high and buys it back when it's cheap, max 2 USDC a day")).out).toMatchObject({ ok: false, error: { code: "not-supported" } });
    for (const order of ["stop buying HBAR", "pause the agent that buys HBAR", "I'm done buying HBAR"]) {
      expect((await plan(order)).out).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    }
  });

  it("without AI: aiModel null, no Circle USDC in the rules, no AI budget", async () => {
    const { out } = await plan("buy HBAR every hour when it's cheap, max 2 USDC a day, for a week, without AI");
    expect(out).toMatchObject({ ok: true, draft: { aiModel: null, budgetAiUsdc: "0.00" } });
    if (!out.ok || !("draft" in out)) return;
    expect(out.draft.rules.tokens).toHaveLength(1);
    expect(out.draft.rules).toMatchObject({ topUpDailyCap: 0, topUpToken: "0x0000000000000000000000000000000000001549" });
    expect(out.draft.summary).toMatch(/total budget 14 USDC \(no AI\) \+ 25 HBAR/);
  });

  it("reads the words", () => {
    expect(readSoftLimit("Above 1 USDC, ask me first.")).toBe("1");
    expect(readSoftLimit("ask me before any trade over 0.40 USDC")).toBe("0.40");
    expect(readSoftLimit("over $2, check with me")).toBe("2");
    expect(readSoftLimit("buy HBAR every hour")).toBeNull();
    expect(saysNoAi("rules only, no AI")).toBe(true);
    expect(saysNoAi("buy HBAR when it's cheap")).toBe(false);
    const now = START_MS / 1000; // Thursday
    expect(readUntil("until Sunday", now)).toBe(END_OF_SUNDAY);
    expect(readUntil("until Thursday", now)).toBe(END_OF_SUNDAY - 3 * 86_400);
    expect(readUntil("until tomorrow", now)).toBe(END_OF_SUNDAY - 2 * 86_400);
    expect(readUntil("for a week", now)).toBeNull();
  });
});

describe("fleet_launch: the threshold order", () => {
  it("shows the order in the I15 dialog, gives one allowance of its amount, keeps its end date, and sends its threshold to the host", async () => {
    const { f, tools, out } = await plan("Buy 1.5 USDC of HBAR if it drops 1 % below now, until Sunday. Above 1 USDC, ask me first.");
    if (!out.ok || !("draft" in out)) throw new Error("plan failed");
    f.advance(3600 * 1000);
    const launched = await tools.call("fleet_launch", { draftId: out.draft.draftId });
    expect(launched).toMatchObject({ ok: true, agent: { id: "order-1", template: "Threshold order", templateId: "threshold-order", aiModel: null } });
    const dialog = f.confirmRequests[0]!;
    expect(dialog.requiredField).toEqual({ kind: "type-exact", name: "totalBudget", title: "Type the total budget to confirm (1.5)", mustEqual: "1.5" });
    expect(dialog.message).toMatch(/buys 1\.50 USDC of HBAR with SaucerSwap test USDC once, when HBAR drops 1\.00 % below the price at its start \(both oracles agreeing; without such a price within 1 h, it closes\), until 2026-12-07T00:00:00Z; then it stops\./);
    expect(dialog.message).toMatch(/Total budget: 1\.5 USDC \+ 25 HBAR/);
    expect(dialog.message).toMatch(/Above 1\.00 USDC it asks you first/);
    // One allowance: SaucerSwap USDC, the order's amount. No Circle USDC (no AI).
    expect(f.ops.find((o) => o.op === "approveAllowances")!.args).toEqual([VAULT_ID, [{ tokenId: "0.0.5449", amount: 1_500_000n }]]);
    const request = f.launches[0] as { template: string; params: Record<string, number>; aiModel: string | null; turnSeconds: number; rulesJson: string };
    expect(request).toMatchObject({ template: "threshold-order", params: { thresholdBps: 100 }, aiModel: null, turnSeconds: 1800 });
    // "Until Sunday" stays the end of Sunday, even an hour later; the soft limit is in the rules the vault gets.
    const rules = parseRulesJson(request.rulesJson);
    expect(rules.endsAt).toBe(END_OF_SUNDAY);
    expect(rules.tokens[0]).toMatchObject({ maxPerOp: 1_500_000, dailyCap: 1_500_000, softLimit: 1_000_000 });
    const created = f.ops.find((o) => o.op === "createVault")!.args[1] as { tokens: Array<{ softLimit: bigint }>; topUpDailyCap: bigint };
    expect(created.tokens[0]!.softLimit).toBe(1_000_000n);
    expect(created.topUpDailyCap).toBe(0n);
    const ordersTopic = f.ops.find((o) => o.op === "submitMessage")!.args[0] as string;
    const first = decodeHcsMessage(OrderMessageSchema, f.topics.get(ordersTopic)![0]!.bytes);
    expect(first.ok && first.message.type === "set-rules" && first.message.rulesJson).toBe(request.rulesJson);
  });

  it("refuses a draft whose fixed end has passed, before any dialog", async () => {
    const { f, tools, out } = await plan("Buy 1 USDC of HBAR if it drops 1 % below now, until tonight");
    if (!out.ok || !("draft" in out)) throw new Error("plan failed");
    f.advance((6 * 3600 + 15 * 60) * 1000); // 5 minutes before midnight UTC, within the draft's 24 hours
    expect(await tools.call("fleet_launch", { draftId: out.draft.draftId })).toMatchObject({ ok: false, error: { code: "draft-expired", message: expect.stringMatching(/ends too soon/) } });
    expect(f.confirmRequests).toEqual([]);
    expect(f.ops).toEqual([]);
  });
});
