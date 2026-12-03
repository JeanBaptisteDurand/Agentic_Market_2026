import { describe, expect, it } from "vitest";
import { ALERT_TEXTS, agentGroup, deriveAgentState, type AgentStateInput } from "../src/agentState.ts";
import { ALERT_KINDS } from "../src/contracts/agentState.ts";

const now = 1_796_900_000;
const healthy: AgentStateInput = {
  now,
  vault: { paused: false, killed: false, endsAt: now + 6 * 86_400 },
  lastJournalAt: now - 600,
  turnSeconds: 3600,
  hbarBalanceTinybars: 2_000_000_000n,
  aiSpentToday: 90_000n,
  aiDailyCap: 400_000n,
  hostExpiresAt: now + 5 * 86_400,
};

describe("deriveAgentState (spec S7 § 5)", () => {
  it("running: vault active and a journal entry less than 2 turns old", () => {
    expect(deriveAgentState(healthy)).toEqual({ state: "running", alerts: [] });
  });

  it("stopped: killed, or the end date has passed", () => {
    expect(deriveAgentState({ ...healthy, vault: { ...healthy.vault!, killed: true } }).state).toBe("stopped");
    expect(deriveAgentState({ ...healthy, vault: { ...healthy.vault!, endsAt: now } }).state).toBe("stopped");
  });

  it("starting: during the 7 steps of fleet_launch", () => {
    expect(deriveAgentState({ ...healthy, launchStep: 3, vault: null, lastJournalAt: null }).state).toBe("starting");
    expect(deriveAgentState({ ...healthy, launchStep: 8 }).state).toBe("running");
  });

  it("paused: the vault is paused", () => {
    expect(deriveAgentState({ ...healthy, vault: { ...healthy.vault!, paused: true } })).toEqual({ state: "paused", alerts: [] });
  });

  it("a paused agent that goes quiet is still paused, not offline", () => {
    expect(deriveAgentState({ ...healthy, vault: { ...healthy.vault!, paused: true }, lastJournalAt: now - 86_400 }).state).toBe(
      "paused",
    );
  });

  it("offline: no journal entry for more than 2 turns while the vault is active", () => {
    expect(deriveAgentState({ ...healthy, lastJournalAt: now - 7201 })).toEqual({ state: "offline", alerts: ["silent"] });
    expect(deriveAgentState({ ...healthy, lastJournalAt: now - 7200 }).state).toBe("running");
    expect(deriveAgentState({ ...healthy, lastJournalAt: null }).state).toBe("offline");
  });

  it("follows the real period in an accelerated demo", () => {
    expect(deriveAgentState({ ...healthy, turnSeconds: 60, lastJournalAt: now - 121 }).state).toBe("offline");
  });

  it("error: low HBAR, AI budget spent, host admission ending, or a failed turn", () => {
    expect(deriveAgentState({ ...healthy, hbarBalanceTinybars: 499_999_999n })).toEqual({ state: "error", alerts: ["low-hbar"] });
    expect(deriveAgentState({ ...healthy, aiSpentToday: 400_000n })).toEqual({ state: "error", alerts: ["ai-budget-spent"] });
    expect(deriveAgentState({ ...healthy, hostExpiresAt: now + 3600 })).toEqual({ state: "error", alerts: ["host-expiring"] });
    expect(deriveAgentState({ ...healthy, lastTurnFailed: true })).toEqual({ state: "error", alerts: ["other"] });
  });

  it("works without a vault (the Sentinel)", () => {
    expect(deriveAgentState({ ...healthy, vault: null }).state).toBe("running");
  });

  it("flags an unwanted refusal without changing the state", () => {
    expect(deriveAgentState({ ...healthy, unexpectedRefusal: true })).toEqual({ state: "running", alerts: ["refusal"] });
  });
});

describe("agentGroup (spec S7 § 4.2)", () => {
  it("puts Error, Offline and unwanted refusals in To check; launches in Starting", () => {
    expect(agentGroup("error")).toBe("to-check");
    expect(agentGroup("offline")).toBe("to-check");
    expect(agentGroup("running", ["refusal"])).toBe("to-check");
    expect(agentGroup("running", [{ kind: "refusal", isTest: true }])).toBe("running");
    expect(agentGroup("running", [{ kind: "refusal" }])).toBe("to-check");
    expect(agentGroup("running")).toBe("running");
    expect(agentGroup("starting")).toBe("starting");
    expect(agentGroup("paused")).toBe("paused");
    expect(agentGroup("stopped")).toBe("stopped");
  });

  it("has an English text for every alert kind", () => {
    for (const kind of ALERT_KINDS) expect(ALERT_TEXTS[kind].length).toBeGreaterThan(0);
  });
});
