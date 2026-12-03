import { describe, expect, it } from "vitest";
import {
  FLEET_PANEL_TOOLS,
  FLEET_SPEND_TOOLS,
  FLEET_TOOLS,
  FLEET_TOOL_NAMES,
  FleetListOutputSchema,
  FleetPlanOutputSchema,
  FleetStopOutputSchema,
  FleetTestVaultOutputSchema,
  FleetTopupInputSchema,
  isFleetSpendTool,
} from "../../src/contracts/fleetTools.ts";
import { RULES_HASH, agentsJsonAgent, fleetAgent, hcsRef, journalRows, ruleset, txRef } from "../fixtures.ts";

describe("the fleet_* tools", () => {
  it("covers every tool of spec S3 § 3", () => {
    expect(Object.keys(FLEET_TOOLS).sort()).toEqual([...FLEET_TOOL_NAMES].sort());
  });

  it("marks exactly the four fleet spends for the confirmation dialog (I15)", () => {
    expect([...FLEET_SPEND_TOOLS].sort()).toEqual(["fleet_approve", "fleet_launch", "fleet_test_vault", "fleet_topup"]);
    for (const name of FLEET_TOOL_NAMES) expect(FLEET_TOOLS[name].spends, name).toBe(isFleetSpendTool(name));
    // Stopping and pausing protect: no confirmation rule I15 for them.
    expect(isFleetSpendTool("fleet_stop")).toBe(false);
    expect(isFleetSpendTool("fleet_pause")).toBe(false);
  });

  it("lists the tools the panel may call", () => {
    for (const name of FLEET_PANEL_TOOLS) expect(FLEET_TOOLS[name].panel, name).toBe(true);
    expect(FLEET_TOOLS.fleet_plan.panel).toBe(false);
    expect(FLEET_TOOLS.fleet_launch.panel).toBe(false);
  });
});

describe("inputs", () => {
  it("validates every input example", () => {
    const examples: Record<string, unknown> = {
      fleet_list: {},
      fleet_plan: { instruction: "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week" },
      fleet_launch: { draftId: "draft-7f3a9c" },
      fleet_status: { agent: "dca-1" },
      fleet_logs: { agent: "dca-1", limit: 20 },
      fleet_pause: { agent: "dca-1" },
      fleet_resume: { agent: "dca-1" },
      fleet_stop: { agent: "dca-1" },
      fleet_topup: { agent: "dca-1", saucerUsdc: "2", hbar: "5" },
      fleet_test_vault: { agent: "dca-1", amount: "200" },
      fleet_test_sentinel: { agent: "sentinel-1" },
      fleet_approve: { agent: "dca-1", requestId: "3" },
    };
    for (const name of FLEET_TOOL_NAMES) {
      expect(FLEET_TOOLS[name].input.safeParse(examples[name]).success, name).toBe(true);
    }
  });

  it("refuses unknown parameters and amounts in base units or floats", () => {
    expect(FLEET_TOOLS.fleet_pause.input.safeParse({ agent: "dca-1", force: true }).success).toBe(false);
    expect(FleetTopupInputSchema.safeParse({ agent: "dca-1" }).success).toBe(false);
    expect(FleetTopupInputSchema.safeParse({ agent: "dca-1", saucerUsdc: "0.00" }).success).toBe(false);
    expect(FleetTopupInputSchema.safeParse({ agent: "dca-1", saucerUsdc: 2 }).success).toBe(false);
    expect(FleetTopupInputSchema.safeParse({ agent: "dca-1", circleUsdc: "0.0000001" }).success).toBe(false);
  });
});

describe("outputs", () => {
  it("fleet_list: the agents of agents.json, the public owner account, the launches", () => {
    const output = {
      ok: true,
      owner: "0.0.7019100",
      agents: [agentsJsonAgent],
      launches: [
        {
          draftId: "draft-9b2e41",
          step: 3,
          stepLabel: "allowances set",
          steps: [
            { step: 1, label: "confirmed", url: null },
            { step: 2, label: "vault created", url: txRef.url },
          ],
        },
      ],
    };
    expect(FleetListOutputSchema.safeParse(output).success).toBe(true);
  });

  it("fleet_plan: a draft, nothing signed", () => {
    const output = {
      ok: true,
      draft: {
        draftId: "draft-7f3a9c",
        template: "smart-dca-plus",
        aiModel: "deepseek/deepseek-v4.1-flash-1017",
        rules: ruleset,
        rulesHash: RULES_HASH,
        durationDays: 7,
        totalBudget: { saucerUsdc: "14000000", circleUsdc: "2800000", hbar: "2500000000" },
        card: "Draft: Smart DCA+ · 0.50/trade · 2.00/day · 7 days · total budget 14 USDC + 2.80 USDC AI + 25 HBAR",
        expiresAt: "2026-12-05T09:00:00Z",
      },
    };
    expect(FleetPlanOutputSchema.safeParse(output).success).toBe(true);
  });

  it("an error: a code and a message", () => {
    const refused = { ok: false, error: { code: "confirmation-invalid", message: "The total budget typed does not match." } };
    for (const name of FLEET_TOOL_NAMES) expect(FLEET_TOOLS[name].output.safeParse(refused).success, name).toBe(true);
    expect(FleetListOutputSchema.safeParse({ ok: false, error: { code: "oops", message: "x" } }).success).toBe(false);
    const noRecommendation = { ok: false, error: { code: "no-recommendation", message: "We do not recommend anything; we transcribe your rule." } };
    expect(FleetPlanOutputSchema.safeParse(noRecommendation).success).toBe(true);
  });

  it("fleet_stop: the order, the vault call and the allowances", () => {
    const output = { ok: true, agent: "dca-1", state: "stopped", order: hcsRef, vaultTx: txRef, allowancesZeroed: true, allowanceTxs: [txRef, txRef] };
    expect(FleetStopOutputSchema.safeParse(output).success).toBe(true);
  });

  it("fleet_test_vault: the refusal and its link", () => {
    const output = {
      ok: true,
      agent: "dca-1",
      order: hcsRef,
      outcome: "refused",
      refusedBy: "vault",
      tx: txRef,
      reason: "refused by vault: over daily cap",
    };
    expect(FleetTestVaultOutputSchema.safeParse(output).success).toBe(true);
  });

  it("fleet_status and fleet_logs reuse the API shapes", () => {
    expect(FLEET_TOOLS.fleet_status.output.safeParse({ ok: true, agent: fleetAgent }).success).toBe(true);
    expect(FLEET_TOOLS.fleet_logs.output.safeParse({ ok: true, agent: "dca-1", lines: journalRows }).success).toBe(true);
  });
});
