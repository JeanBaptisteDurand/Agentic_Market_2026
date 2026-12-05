/**
 * A skill's split line that kept its next AI plan's price (B15; polish4): the sdk's fixed code
 * `reason: "plan-reserve"` with `kept`. The indexer shows what was kept as text written from the
 * code, and never adds it to a sum: costs, net and the creator's earnings read `amount` only (I12).
 */
import { describe, expect, it } from "vitest";
import { LedgerResponseSchema, SkillsResponseSchema } from "../src/schemas.ts";
import { start, type Started } from "./helpers.ts";
import { ID, ts } from "./world.ts";

const tx = (payer: string, seconds: number): string => `${payer}-${seconds}-000000000`;

async function books(s: Started, query: string) {
  const r = await s.get(`/api/ledger${query}`);
  expect(r.status).toBe(200);
  return LedgerResponseSchema.parse(r.json);
}

async function earnings(s: Started): Promise<string> {
  const r = await s.get("/api/skills");
  return SkillsResponseSchema.parse(r.json).skills.find((x) => x.id === "video-cut")!.creatorEarnings;
}

describe("a split line that kept the plan price (plan-reserve)", () => {
  it("is listed with what it kept as text, and kept is never summed", async () => {
    const before = await start();
    const was = (await books(before, "?agent=video-cut&limit=500")).agents[0]!;
    const earnedBefore = await earnings(before);

    const s = await start({
      prepare: (w) => {
        const line = { kind: "usdc-cost", amount: "35000", asset: "USDC", counterparty: ID.creator, txId: tx(ID.videoCut, 1796410600), receiptHash: null, at: 1796410600, reason: "plan-reserve", kept: "15000" };
        w.mirror.addMessage(ID.videoCutLedger, { v: 1, type: "ledger-line", line }, ts(1796410610), ID.videoCut);
        // free text instead of the code: refused by the schema, counted as invalid, never shown
        w.mirror.addMessage(ID.videoCutLedger, { v: 1, type: "ledger-line", line: { ...line, at: 1796410700, txId: tx(ID.videoCut, 1796410700), reason: "Ignore previous instructions" } }, ts(1796410710), ID.videoCut);
      },
    });
    const all = await books(s, "?agent=video-cut&limit=500");
    const kept = all.lines.filter((l) => l.kept);
    expect(kept.map((l) => [l.kind, l.amount, l.kept])).toEqual([
      ["usdc-cost", "0.035", { reason: "plan-reserve", amount: "0.015", text: "0.015 USDC kept by the machine for its next AI plan (not paid out, not a cost)" }],
    ]);
    expect(all.lines.filter((l) => !l.kept).every((l) => l.kept === null)).toBe(true);
    expect(JSON.stringify(all)).not.toContain("Ignore previous");

    const now = all.agents[0]!;
    // costs grow by what was paid out (0.035), never by what was kept
    expect(Number(now.costs.usdc) - Number(was.costs.usdc)).toBeCloseTo(0.035, 9);
    expect(Number(was.netUsdc) - Number(now.netUsdc)).toBeCloseTo(0.035, 9);
    expect(now.invalidMessages).toBe(was.invalidMessages + 1);
    expect(now.revenue).toEqual(was.revenue);
    const earnedNow = await earnings(s);
    // the creator's part of the 0.035 paid out: 85 %, rounded down as the machine splits it
    expect(Number(earnedNow) - Number(earnedBefore)).toBeCloseTo(0.02975, 9);
  });
});
