/**
 * `fleet_plan` and the data seller's sentence (spec S6 § 2 ter; the template list gives it): the
 * data seller is a machine of its own, not a fleet host agent, so the plan answers `not-supported`
 * with a pointer to its page on our site, saves no draft and signs nothing.
 */
import { describe, expect, it } from "vitest";
import { readDrafts } from "../files.ts";
import { asksForDataSeller, transcribe } from "../plan.ts";
import { createFleetTools } from "../tools.ts";
import { fakeFleet } from "./fakes.ts";

const SENTENCE = "Launch an agent that sells a Hedera price snapshot to other agents for 0.02 USDC a call, and pays for its own AI";

const ctx = { nowMs: Date.parse("2026-12-04T10:00:00Z"), takenNames: [], vaultAgents: [], randomHex: "7f3a9c" };

describe("fleet_plan: the data seller's sentence", () => {
  it("answers not-supported with its page on our site, and saves no draft", async () => {
    const f = fakeFleet();
    const tools = createFleetTools({ ...f.deps, siteUrl: "https://sealcell.example.org" });
    const out = await tools.call("fleet_plan", { instruction: SENTENCE });
    expect(out).toEqual({
      ok: false,
      error: {
        code: "not-supported",
        message:
          "The data seller is a machine of its own, not an agent this tool launches. To buy its snapshot (x402, Circle USDC on Hedera testnet), see https://sealcell.example.org/data-seller.",
      },
    });
    expect(readDrafts(f.deps.configDir, f.deps.now())).toEqual([]);
    expect(f.confirmRequests).toEqual([]);
  });

  it("names the page by its path when no site is known (or the placeholder domain)", () => {
    for (const siteUrl of [undefined, null, "https://domain-not-chosen.invalid", "http://localhost:8788", "https://user@x.example.org"]) {
      const result = transcribe(SENTENCE, { ...ctx, siteUrl });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.code).toBe("not-supported");
      expect(result.error.message).toContain("see our site's /data-seller page.");
      expect(result.error.message).not.toContain("@");
    }
  });

  it("recognizes the sentence and its usual words, not other sentences", () => {
    for (const said of [SENTENCE, "Run an agent that sells a Hedera DeFi snapshot to other agents for USDC", "start a data seller", "sell price feeds to agents"]) {
      expect(asksForDataSeller(said), said).toBe(true);
    }
    for (const said of [
      "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week",
      "Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday",
      "Watch my agents and pause any of them if the oracles disagree",
      "sell HBAR if it rises 5 %",
    ]) {
      expect(asksForDataSeller(said), said).toBe(false);
    }
    // Selling HBAR is still refused as before (not the data seller's pointer).
    const sell = transcribe("sell HBAR if it rises 5 %", ctx);
    expect(!sell.ok && sell.error.message).toMatch(/selling is not/);
  });
});
