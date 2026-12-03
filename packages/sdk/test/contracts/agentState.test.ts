import { describe, expect, it } from "vitest";
import { AGENT_GROUPS, AGENT_STATES, ALERT_KINDS, AgentRowStateSchema, AgentStateSchema, AlertSchema } from "../../src/contracts/agentState.ts";

describe("agent states", () => {
  it("has the 7 states of spec S7 § 5, as string literals", () => {
    expect(AGENT_STATES).toEqual(["no-agent", "starting", "running", "paused", "stopped", "error", "offline"]);
    expect(AgentStateSchema.safeParse("running").success).toBe(true);
    expect(AgentStateSchema.safeParse("Running").success).toBe(false);
  });

  it("never gives a row the no-agent state", () => {
    expect(AgentRowStateSchema.safeParse("no-agent").success).toBe(false);
    expect(AgentRowStateSchema.options).toHaveLength(6);
  });

  it("lists the groups in display order", () => {
    expect(AGENT_GROUPS).toEqual(["to-check", "starting", "running", "paused", "stopped"]);
  });

  it("validates an alert with the panel's kinds", () => {
    expect(ALERT_KINDS).toEqual(["low-hbar", "ai-budget-spent", "host-expiring", "silent", "refusal", "other"]);
    expect(AlertSchema.safeParse({ kind: "low-hbar", text: "3.10 HBAR left" }).success).toBe(true);
    expect(
      AlertSchema.safeParse({
        kind: "refusal",
        text: "Refused by vault: 200 > daily cap",
        at: "2026-12-05T08:20:00Z",
        link: "https://hashscan.io/testnet/transaction/0.0.7019501-1796458800-000000000",
        isTest: true,
      }).success,
    ).toBe(true);
    expect(AlertSchema.safeParse({ kind: "low-hbar", text: "" }).success).toBe(false);
    expect(AlertSchema.safeParse({ kind: "panic", text: "x" }).success).toBe(false);
  });
});
