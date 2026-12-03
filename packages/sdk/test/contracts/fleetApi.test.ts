import { describe, expect, it } from "vitest";
import {
  AgentDetailSchema,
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

  it("accepts the panel's own fallback source, and an empty fleet", () => {
    expect(FleetResponseSchema.safeParse({ ...fleetResponse, source: "mirror node", agents: [] }).success).toBe(true);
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
      { ...fleetAgent, lastAction: { ...fleetAgent.lastAction, url: "https://hashscan.io/testnet/transaction/0.0.7019501@1796457605.000000000" } },
      { ...fleetAgent, budget: { ...fleetAgent.budget, hbarBalance: 24.12 } },
      { ...fleetAgent, account: "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4" },
    ];
    for (const agent of bad) expect(FleetAgentSchema.safeParse(agent).success).toBe(false);
  });
});

describe("GET /api/agents/:id", () => {
  it("parses the example: the fleet row plus rules, journal, refusals, approvals and links", () => {
    const parsed = AgentDetailSchema.parse(agentDetail);
    expect(parsed.rules?.matches).toBe(true);
    expect(parsed.journal).toHaveLength(2);
    expect(parsed.refusals[0]?.test).toBe(true);
  });

  it("keeps at most 20 journal lines", () => {
    const journal = Array.from({ length: 21 }, (_, i) => ({ ...agentDetail.journal[0]!, sequence: i + 1 }));
    expect(AgentDetailSchema.safeParse({ ...agentDetail, journal }).success).toBe(false);
  });

  it("refuses rules that are not in the normalized form", () => {
    const rules = { ...agentDetail.rules, json: { ...agentDetail.rules.json, recipients: [...agentDetail.rules.json.recipients].reverse() } };
    expect(AgentDetailSchema.safeParse({ ...agentDetail, rules }).success).toBe(false);
  });
});

describe("GET /api/templates", () => {
  it("parses the example", () => {
    expect(TemplatesResponseSchema.parse(templatesResponse).templates[0]?.name).toBe("Smart DCA+");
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
