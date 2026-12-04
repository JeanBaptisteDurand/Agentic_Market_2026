/**
 * Demo readiness (rehearsal 2): B13, the owner's agent names read from the indexer too; the AI
 * agent's cadence and budget (default every hour, a cap, a warning in the I15 dialog).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DRAFTS_FILE, readDrafts } from "../files.ts";
import { AI_BUDGET_MAX, cadenceText, DEFAULT_TURN_SECONDS, transcribe } from "../plan.ts";
import { agentNamesOf, createFleetTools } from "../tools.ts";
import { fakeFleet, OWNER_ACCOUNT, START_MS, type FakeFleet } from "./fakes.ts";

const SENTENCE = "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week";

const storedName = (f: FakeFleet, draftId: string) => readDrafts(f.configDir, START_MS).find((d) => d.draft.draftId === draftId)!.name;

async function plan(f: FakeFleet, sentence = SENTENCE) {
  const tools = createFleetTools(f.deps);
  const out = await tools.call("fleet_plan", { instruction: sentence });
  return { tools, out };
}

describe("B13: the owner's names on the indexer are never reused", () => {
  it("names the draft after the names the indexer knows for this owner (another workstation's dca-1 and dca-2)", async () => {
    const f = fakeFleet();
    const asked: string[] = [];
    f.deps.indexerFleet = async (owner) => {
      asked.push(owner);
      return { owner: OWNER_ACCOUNT, agents: [{ name: "dca-1" }, { name: "dca-2" }, { name: "sentinel-1" }] };
    };
    const { out } = await plan(f);
    expect(out.ok).toBe(true);
    if (!out.ok || !("draft" in out)) return;
    expect(asked).toEqual([OWNER_ACCOUNT]);
    expect(storedName(f, out.draft.draftId)).toBe("dca-3");
  });

  it("never fails the plan on the indexer: down, too slow, malformed, or answering for another owner", async () => {
    for (const answer of [
      async () => {
        throw new Error("indexer answered HTTP 502");
      },
      () => new Promise<unknown>(() => {}),
      async () => "<html>",
      async () => ({ owner: "0.0.999", agents: [{ name: "dca-1" }] }),
      async () => ({ owner: OWNER_ACCOUNT, agents: "dca-1" }),
    ]) {
      const f = fakeFleet();
      f.deps.indexerFleet = answer;
      f.deps.indexerNamesTimeoutMs = 20;
      const { out } = await plan(f);
      expect(out.ok).toBe(true);
      if (out.ok && "draft" in out) expect(storedName(f, out.draft.draftId)).toBe("dca-1");
    }
  });

  it("keeps only valid agent names from the indexer, 256 rows at most", () => {
    const rows = [{ name: "dca-1" }, { name: "DCA-9" }, { name: "x".repeat(40) }, { name: 7 }, null, "dca-4", { name: "order-2" }, { name: "dca-1" }];
    expect(agentNamesOf({ owner: OWNER_ACCOUNT, agents: rows }, OWNER_ACCOUNT)).toEqual(["dca-1", "order-2"]);
    expect(agentNamesOf({ agents: [{ name: "dca-5" }] }, OWNER_ACCOUNT)).toEqual(["dca-5"]);
    expect(agentNamesOf({ owner: "0.0.1", agents: [{ name: "dca-5" }] }, OWNER_ACCOUNT)).toEqual([]);
    const many = Array.from({ length: 300 }, (_, i) => ({ name: `dca-${i + 1}` }));
    expect(agentNamesOf({ agents: many }, OWNER_ACCOUNT)).toHaveLength(256);
    expect(agentNamesOf(null, OWNER_ACCOUNT)).toEqual([]);
  });

  it("checks again at launch: a dca-1 that appeared on the indexer since the plan makes this one dca-2", async () => {
    const f = fakeFleet();
    let live: string[] = [];
    f.deps.indexerFleet = async () => ({ owner: OWNER_ACCOUNT, agents: live.map((name) => ({ name })) });
    const { tools, out } = await plan(f);
    if (!out.ok || !("draft" in out)) throw new Error("plan failed");
    expect(storedName(f, out.draft.draftId)).toBe("dca-1");
    live = ["dca-1"];
    const launched = await tools.call("fleet_launch", { draftId: out.draft.draftId });
    expect(launched).toMatchObject({ ok: true });
    expect(launched.ok && "message" in launched && launched.message).toMatch(/^Launched dca-2:/);
  });
});

describe("the AI agent's cadence and budget", () => {
  const now = Date.parse("2026-12-04T08:00:00Z");
  const ctx = { nowMs: now, takenNames: [], vaultAgents: [], randomHex: "abcdef" };

  it("decides every hour when the sentence names no cadence, and says the AI's total cost with its count", () => {
    const out = transcribe("buy HBAR when it's cheap, max 2 USDC a day, for 3 days", ctx);
    if (!out.ok) throw new Error(out.error.message);
    expect(out.stored.turnSeconds).toBe(DEFAULT_TURN_SECONDS);
    expect(out.stored.draft.budgetAiUsdc).toBe("1.20");
    expect(out.stored.draft.summary).toBe("Draft: Smart DCA+ · 0.50/trade · 2.00/day · 3 days · total budget 6 USDC + 1.20 USDC AI (24/day × 0.015) + 25 HBAR");
    expect(cadenceText(3600)).toBe("every 1 h");
    expect(cadenceText(600)).toBe("every 10 min");
  });

  it("refuses an AI decision every minute for 3 days (71.28 USDC, rehearsal 2) and says what an hour would cost; without AI it is fine", () => {
    const out = transcribe("buy HBAR every minute when it's cheap, max 2 USDC a day, for 3 days", ctx);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.error.code).toBe("invalid-input");
    expect(out.error.message).toBe(
      'An AI decision every 1 min for 3 days could cost 71.28 USDC (1440 a day at 0.015 USDC, plus 10 %), over the 20 USDC an agent\'s AI may cost. Say "every hour" (about 1.20 USDC) or "without AI".',
    );
    const noAi = transcribe("buy HBAR every minute when it's cheap, max 2 USDC a day, for 3 days, without AI", ctx);
    expect(noAi.ok && noAi.stored.draft.budgetAiUsdc).toBe("0.00");
  });

  it("never advises a cadence that is refused too: with a dearer model, it says how many days fit every hour", () => {
    const glm = { ...ctx, hostAiModel: "z-ai/glm-5.3" };
    const hourly = transcribe("buy HBAR every hour when it's cheap, max 2 USDC a day, for 30 days", glm);
    expect(hourly.ok).toBe(false);
    if (hourly.ok) return;
    expect(hourly.error.message).toContain("could cost 39.60 USDC");
    expect(hourly.error.message).toContain('Say "every hour" for 15 days at most (about 19.80 USDC), or "without AI".');
    expect(hourly.error.message).not.toContain("about 39.60");
    // and that advice passes
    const fits = transcribe("buy HBAR every hour when it's cheap, max 2 USDC a day, for 15 days", glm);
    expect(fits.ok && fits.stored.draft.budgetAiUsdc).toBe("19.80");

    const minute = transcribe("buy HBAR every 10 minutes when it's cheap, max 2 USDC a day, for 30 days", glm);
    expect(!minute.ok && minute.error.message).toContain('Say "every hour" for 15 days at most');
  });

  it("refuses at launch a hand-edited draft with no AI model but a Circle USDC budget (the vault's allowance)", async () => {
    const f = fakeFleet();
    const { tools, out } = await plan(f, "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week, without AI");
    if (!out.ok || !("draft" in out)) throw new Error("plan failed");
    const path = join(f.configDir, DRAFTS_FILE);
    for (const circle of [(AI_BUDGET_MAX + 1n).toString(), "1000000"]) {
      const file = JSON.parse(readFileSync(path, "utf8")) as { drafts: Array<{ aiModelId: string | null; budget: { circleUsdc: string } }> };
      expect(file.drafts[0]!.aiModelId).toBeNull();
      file.drafts[0]!.budget.circleUsdc = circle;
      writeFileSync(path, JSON.stringify(file));
      expect(await tools.call("fleet_launch", { draftId: out.draft.draftId })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    }
    expect(f.confirmRequests).toEqual([]);
    expect(f.ops).toEqual([]);
  });

  it("shows the AI's cadence and total in the I15 dialog, and warns above 5 USDC", async () => {
    const hourly = fakeFleet();
    const a = await plan(hourly);
    if (!a.out.ok || !("draft" in a.out)) throw new Error("plan failed");
    expect(await a.tools.call("fleet_launch", { draftId: a.out.draft.draftId })).toMatchObject({ ok: true });
    const calm = hourly.confirmRequests[0]!.message;
    expect(calm).toContain("Its AI decisions: DeepSeek V4.1 Flash, one at most per turn every 1 h (24 a day), 2.80 USDC at most in all.");
    expect(calm).not.toContain("Warning");

    const fast = fakeFleet();
    const b = await plan(fast, "buy HBAR every 10 minutes, 0.25 USDC per trade, max 5 USDC a day, for 3 days");
    if (!b.out.ok || !("draft" in b.out)) throw new Error("plan failed");
    expect(b.out.draft.budgetAiUsdc).toBe("7.14");
    expect(await b.tools.call("fleet_launch", { draftId: b.out.draft.draftId })).toMatchObject({ ok: true });
    const loud = fast.confirmRequests[0]!.message;
    expect(loud).toContain("every 10 min (144 a day), 7.14 USDC at most in all.");
    expect(loud).toContain("Warning: a large AI budget (over 5 USDC), and the vault gets an allowance of all of it.");
    expect(loud).toContain('plan again with "every hour"');

    // already every hour (a dearer model, 10 days): the warning advises fewer days, not "every hour"
    const dear = fakeFleet();
    dear.setHostModel("z-ai/glm-5.3");
    const c = await plan(dear, "buy HBAR every hour when it's cheap, max 2 USDC a day, for 10 days");
    if (!c.out.ok || !("draft" in c.out)) throw new Error("plan failed");
    expect(c.out.draft.budgetAiUsdc).toBe("13.20");
    expect(await c.tools.call("fleet_launch", { draftId: c.out.draft.draftId })).toMatchObject({ ok: true });
    const hourlyWarn = dear.confirmRequests[0]!.message;
    expect(hourlyWarn).toContain("Fewer days cost less");
    expect(hourlyWarn).not.toContain('plan again with "every hour"');
  });

  it("refuses at launch an older draft whose AI budget is over the cap, before any dialog or signature", async () => {
    const f = fakeFleet();
    const { tools, out } = await plan(f);
    if (!out.ok || !("draft" in out)) throw new Error("plan failed");
    const path = join(f.configDir, DRAFTS_FILE);
    const file = JSON.parse(readFileSync(path, "utf8")) as { drafts: Array<{ budget: { circleUsdc: string } }> };
    file.drafts[0]!.budget.circleUsdc = (AI_BUDGET_MAX + 1n).toString();
    writeFileSync(path, JSON.stringify(file));
    expect(await tools.call("fleet_launch", { draftId: out.draft.draftId })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    expect(f.confirmRequests).toEqual([]);
    expect(f.ops).toEqual([]);
    expect(f.opened).toEqual([]);
  });
});
