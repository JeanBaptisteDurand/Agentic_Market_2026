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
  FleetTopupOutputSchema,
  isFleetSpendTool,
} from "../../src/contracts/fleetTools.ts";
import { HCS_LINK, VAULT_LINK, agentsJsonAgent, fleetAgent, journalRows, ruleset } from "../fixtures.ts";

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
      fleet_stop: { agent: "dca-1", zeroAllowances: false },
      fleet_topup: { agent: "dca-1", saucerUsdc: "2", hbar: "5" },
      fleet_test_vault: { agent: "dca-1", amount: "200" },
      fleet_test_sentinel: { agent: "sentinel-1" },
      fleet_approve: { agent: "dca-1", id: "3" },
    };
    for (const name of FLEET_TOOL_NAMES) {
      expect(FLEET_TOOLS[name].input.safeParse(examples[name]).success, name).toBe(true);
    }
  });

  it("accepts exactly what the panel sends (spec S7 § 6; packages/claude-plugin)", () => {
    expect(FLEET_TOOLS.fleet_stop.input.safeParse({ agent: "dca-1" }).success).toBe(true);
    // The panel sends no amount: the MCP's confirmation dialog asks for it.
    expect(FleetTopupInputSchema.safeParse({ agent: "dca-1" }).success).toBe(true);
    expect(FLEET_TOOLS.fleet_test_vault.input.safeParse({ agent: "dca-1" }).success).toBe(true);
  });

  it("refuses unknown parameters and amounts as numbers or with too many decimals", () => {
    expect(FLEET_TOOLS.fleet_pause.input.safeParse({ agent: "dca-1", force: true }).success).toBe(false);
    expect(FLEET_TOOLS.fleet_approve.input.safeParse({ agent: "dca-1", requestId: "3" }).success).toBe(false);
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
      launches: [{ draftId: "draft-9b2e41", step: 3, stepLabel: "allowances set", stepLinks: [VAULT_LINK] }],
    };
    expect(FleetListOutputSchema.safeParse(output).success).toBe(true);
  });

  it("fleet_plan: a draft, nothing signed", () => {
    const output = {
      ok: true,
      draft: {
        draftId: "draft-7f3a9c",
        summary: "Draft: Smart DCA+ · 0.50/trade · 2.00/day · 7 days · total budget 14 USDC + 2.80 USDC AI + 25 HBAR",
        template: "Smart DCA+",
        aiModel: "DeepSeek V4.1 Flash",
        maxPerOperation: "0.50",
        dailyCap: "2.00",
        days: 7,
        budgetUsdc: "14",
        budgetAiUsdc: "2.80",
        budgetHbar: "25",
        rules: ruleset,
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

  it("an order: its two proofs, as the panel reads them (hcs, vault, message)", () => {
    const paused = { ok: true, agent: "dca-1", state: "paused", hcs: HCS_LINK, vault: VAULT_LINK, message: "Paused · HCS ✓ · vault ✓" };
    expect(FLEET_TOOLS.fleet_pause.output.safeParse(paused).success).toBe(true);
    const stopped = { ...paused, state: "stopped", message: "Stopped · allowances set to 0", allowancesZeroed: true, allowanceLinks: [VAULT_LINK] };
    expect(FleetStopOutputSchema.safeParse(stopped).success).toBe(true);
  });

  it("fleet_test_vault: the refusal and its link", () => {
    const output = {
      ok: true,
      agent: "dca-1",
      hcs: HCS_LINK,
      vault: "https://hashscan.io/testnet/transaction/0.0.7019501-1796458800-000000000",
      outcome: "refused",
      refusedBy: "vault",
      reason: "refused by vault: over daily cap",
      message: "Refused by vault: 200 > daily cap",
    };
    expect(FleetTestVaultOutputSchema.safeParse(output).success).toBe(true);
  });

  it("fleet_status and fleet_logs reuse the API shapes", () => {
    expect(FLEET_TOOLS.fleet_status.output.safeParse({ ok: true, agent: fleetAgent }).success).toBe(true);
    expect(FLEET_TOOLS.fleet_logs.output.safeParse({ ok: true, agent: "dca-1", lines: journalRows }).success).toBe(true);
  });
});

describe("fleet_topup's output", () => {
  const base = {
    ok: true,
    agent: "dca-1",
    allowances: [{ tokenId: "0.0.5449", previous: "1.00", current: "3.00", link: VAULT_LINK }],
    hbarSent: "10",
    hbarLink: HCS_LINK,
    message: "Topped up dca-1: 2 changes signed · allowances ✓ · HBAR ✓",
  };

  it("still accepts an output without vault and links (older MCPs)", () => {
    expect(FleetTopupOutputSchema.safeParse(base).success).toBe(true);
  });

  it("keeps vault and links: HashScan testnet links without @, 4 at most", () => {
    const parsed = FleetTopupOutputSchema.parse({ ...base, vault: VAULT_LINK, links: [VAULT_LINK, HCS_LINK] });
    expect(parsed.ok && parsed.vault).toBe(VAULT_LINK);
    expect(parsed.ok && parsed.links).toEqual([VAULT_LINK, HCS_LINK]);
    expect(FleetTopupOutputSchema.safeParse({ ...base, vault: null, links: [] }).success).toBe(true);
    expect(FleetTopupOutputSchema.safeParse({ ...base, vault: "https://hashscan.io/mainnet/transaction/1640084590.665216882" }).success).toBe(false);
    expect(FleetTopupOutputSchema.safeParse({ ...base, links: ["https://hashscan.io/testnet/transaction/0.0.88@1640084590.665216882"] }).success).toBe(false);
    expect(FleetTopupOutputSchema.safeParse({ ...base, links: Array.from({ length: 5 }, () => VAULT_LINK) }).success).toBe(false);
  });
});
