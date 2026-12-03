import { describe, expect, it } from "vitest";
import { AgentsJsonSchema, emptyAgentsJson } from "../../src/contracts/agentsJson.ts";
import { agentsJsonAgent } from "../fixtures.ts";

describe("~/.config/<name>/agents.json", () => {
  it("parses the example and the empty registry", () => {
    expect(AgentsJsonSchema.safeParse({ version: 1, owner: "0.0.7019100", agents: [agentsJsonAgent] }).success).toBe(true);
    expect(emptyAgentsJson()).toEqual({ version: 1, owner: null, agents: [] });
  });

  it("refuses two agents with the same id", () => {
    expect(
      AgentsJsonSchema.safeParse({ version: 1, owner: "0.0.7019100", agents: [agentsJsonAgent, agentsJsonAgent] }).success,
    ).toBe(false);
  });

  it("drops anything that is not a public field (a key would never be read back)", () => {
    const parsed = AgentsJsonSchema.parse({
      version: 1,
      owner: "0.0.7019100",
      agents: [{ ...agentsJsonAgent, privateKey: "not-kept" }],
    });
    expect("privateKey" in parsed.agents[0]!).toBe(false);
  });
});
