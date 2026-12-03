import { describe, expect, it } from "vitest";
import { AGENT_GROUPS, AGENT_STATES, AgentRowStateSchema, AgentStateSchema, AlertSchema } from "../../src/contracts/agentState.ts";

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
    expect(AGENT_GROUPS).toEqual(["to-check", "running", "paused", "stopped"]);
  });

  it("validates an alert", () => {
    expect(AlertSchema.safeParse({ code: "low-hbar", message: "Less than 5 HBAR left for fees", since: null }).success).toBe(true);
    expect(AlertSchema.safeParse({ code: "low-hbar", message: "", since: null }).success).toBe(false);
    expect(AlertSchema.safeParse({ code: "panic", message: "x", since: null }).success).toBe(false);
  });
});
