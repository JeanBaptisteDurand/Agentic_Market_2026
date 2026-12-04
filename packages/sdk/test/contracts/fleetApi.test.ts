import { describe, expect, it } from "vitest";
import {
  AgentDetailSchema,
  ApprovalRowSchema,
  FleetAgentSchema,
  FleetResponseSchema,
  TemplatesResponseSchema,
} from "../../src/contracts/fleetApi.ts";
import { agentDetail, fleetAgent, fleetResponse, templatesResponse } from "../fixtures.ts";

describe("GET /api/fleet", () => {
  it("parses the example, with the field names of spec S4 § 2.1", () => {
    const parsed = FleetResponseSchema.parse(fleetResponse);
    expect(Object.keys(parsed)).toEqual(["updatedAt", "source", "owner", "agents"]);
    const agentKeys = Object.keys(parsed.agents[0]!);
    for (const key of [
      "name",
      "template",
      "aiModel",
      "state",
      "stateSince",
      "account",
      "vault",
      "journalTopic",
      "ordersTopic",
      "erc8004AgentId",
      "host",
      "budget",
      "policyHash",
      "isStopped",
      "lastAction",
      "nextTurn",
      "alerts",
    ]) {
      expect(agentKeys, key).toContain(key);
    }
  });

  it("uses the sub-field names the panel reads", () => {
    const agent = FleetAgentSchema.parse(fleetAgent);
    expect(Object.keys(agent.budget!.tokens[0]!)).toEqual(["tokenId", "symbol", "spentToday", "dailyCap", "maxPerOperation", "allowanceLeft"]);
    expect(Object.keys(agent.host!)).toEqual(["account", "admittedAt", "expiresAt", "admissionLink"]);
    expect(Object.keys(agent.lastAction!)).toEqual(["text", "at", "link"]);
  });

  it("accepts the panel's own fallback source, an empty fleet, a Sentinel row and a paused row", () => {
    expect(FleetResponseSchema.safeParse({ ...fleetResponse, source: "mirror node", agents: [] }).success).toBe(true);
    const sentinel = { ...fleetAgent, name: "sentinel-1", template: "Sentinel", aiModel: null, vault: null, budget: null, watching: ["dca-1"] };
    expect(FleetAgentSchema.safeParse(sentinel).success).toBe(true);
    const paused = { ...fleetAgent, state: "paused", pausedBy: "sentinel", alerts: [{ kind: "other", text: "Paused by the Sentinel: oracles differ by 18%" }] };
    expect(FleetAgentSchema.safeParse(paused).success).toBe(true);
  });

  it("strips unknown fields, so a newer indexer does not break an older panel", () => {
    const parsed = FleetResponseSchema.parse({ ...fleetResponse, extra: 1, agents: [{ ...fleetAgent, newField: "x" }] });
    expect("extra" in parsed).toBe(false);
    expect("newField" in parsed.agents[0]!).toBe(false);
  });

  it("refuses what the panel must never show", () => {
    const bad = [
      { ...fleetAgent, state: "no-agent" },
      { ...fleetAgent, lastAction: { ...fleetAgent.lastAction, text: "x".repeat(61) } },
      { ...fleetAgent, lastAction: { ...fleetAgent.lastAction, link: "https://hashscan.io/testnet/transaction/0.0.7019501@1796457605.000000000" } },
      { ...fleetAgent, budget: { ...fleetAgent.budget, hbarBalance: 24.12 } },
      { ...fleetAgent, budget: { ...fleetAgent.budget, hbarBalance: "2412000000n" } },
      { ...fleetAgent, account: "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4" },
      { ...fleetAgent, pausedBy: "guardian" },
    ];
    for (const agent of bad) expect(FleetAgentSchema.safeParse(agent).success).toBe(false);
  });
});

describe("GET /api/agents/<name>?owner=<0.0.x>", () => {
  it("parses the example: the fleet row plus rules, journal, refusals, approvals and links", () => {
    const parsed = AgentDetailSchema.parse(agentDetail);
    expect(parsed.rulesHash).toBe(parsed.policyHash);
    expect(parsed.journal).toHaveLength(2);
    expect(parsed.refusals[0]?.isTest).toBe(true);
  });

  it("keeps at most 20 journal lines, each with a decision", () => {
    const journal = Array.from({ length: 21 }, () => agentDetail.journal[0]!);
    expect(AgentDetailSchema.safeParse({ ...agentDetail, journal }).success).toBe(false);
    expect(AgentDetailSchema.safeParse({ ...agentDetail, journal: [{ ...agentDetail.journal[0]!, decision: "" }] }).success).toBe(false);
  });

  it("refuses rules that are not in the vault's format", () => {
    expect(AgentDetailSchema.safeParse({ ...agentDetail, rules: { ...agentDetail.rules, tokens: [] } }).success).toBe(false);
  });

  it("takes an optional threshold order reference with its source and link", () => {
    const reference = { price: "0.05036552", triggerPrice: "0.04986186", source: "born", at: "2026-12-04T10:00:00Z", link: "https://hashscan.io/testnet/transaction/1796464800.000000001" };
    expect(AgentDetailSchema.parse({ ...agentDetail, reference }).reference).toEqual(reference);
    expect(AgentDetailSchema.safeParse({ ...agentDetail, reference: null }).success).toBe(true);
    expect(AgentDetailSchema.safeParse({ ...agentDetail, reference: { ...reference, source: "guess" } }).success).toBe(false);
    expect(AgentDetailSchema.safeParse({ ...agentDetail, reference: { ...reference, link: "https://example.org/x" } }).success).toBe(false);
  });
});

describe("approvals[] (P2, the green light)", () => {
  const base = { id: "7", amount: "1.5", symbol: "USDC", expiresAt: "2026-12-05T10:00:00Z", status: "pending", tokenId: "0.0.5449" };
  const v2Path = `0x${"0".repeat(36)}1549000bb8${"0".repeat(36)}3ad2`;

  it("still parses a row without the optional action and swap fields (older indexers)", () => {
    expect(ApprovalRowSchema.parse(base)).toEqual(base);
  });

  it("parses a swap row with its exact route and minimum output", () => {
    const row = { ...base, action: "swap", swap: { venue: "V2", path: v2Path, tokenIn: "0.0.5449", tokenOut: "0.0.15058", symbolOut: "WHBAR", minimumOut: "29" } };
    expect(ApprovalRowSchema.parse(row).swap?.path).toBe(v2Path);
  });

  it("refuses a swap whose path is not of its venue's shape, or an unknown action", () => {
    const swap = { venue: "V1", path: v2Path, tokenIn: "0.0.5449", tokenOut: "0.0.15058", symbolOut: "WHBAR", minimumOut: "29" };
    expect(ApprovalRowSchema.safeParse({ ...base, action: "swap", swap }).success).toBe(false);
    expect(ApprovalRowSchema.safeParse({ ...base, action: "withdraw" }).success).toBe(false);
    expect(ApprovalRowSchema.safeParse({ ...base, action: "swap", swap: { ...swap, venue: "V2", minimumOut: "-1" } }).success).toBe(false);
  });
});

describe("GET /api/templates", () => {
  it("parses the example", () => {
    expect(TemplatesResponseSchema.parse(templatesResponse).templates[0]?.sentence).toContain("buys HBAR");
  });

  it("allows a template without AI or a live agent", () => {
    const sentinel = {
      ...templatesResponse.templates[0]!,
      id: "sentinel",
      name: "Sentinel",
      pricePerAction: null,
      aiModel: null,
      liveAgentUrl: null,
    };
    expect(TemplatesResponseSchema.safeParse({ ...templatesResponse, templates: [sentinel] }).success).toBe(true);
  });
});
