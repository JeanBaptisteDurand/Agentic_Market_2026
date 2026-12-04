import { describe, expect, it } from "vitest";
import { agentUri, buildAgentCard, REGISTER_GAS } from "../src/host/erc8004.ts";

describe("the agent's ERC-8004 register gas", () => {
  it("covers twice what the local rehearsal measured (994 410 gas for an agent's card), under 15 M", () => {
    expect(REGISTER_GAS).toBeGreaterThanOrEqual(2n * 994_410n);
    expect(REGISTER_GAS).toBeLessThan(15_000_000n);
  });

  it("a full card's data URI stays well under what the limit can store (about 20 000 gas per 32 bytes)", () => {
    const uri = agentUri(
      buildAgentCard({
        name: "dca-12",
        templateId: "smart-dca-plus",
        journalTopic: "0.0.7019219",
        ledgerTopic: "0.0.7019220",
        ordersTopic: "0.0.7019217",
        vault: { id: "0.0.7019216", address: "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4" },
        hostAddress: "0x0ab62962dc47d4be7b71679233e300813870db74",
        pageUrl: "https://sealcell.example/agents/0.0.7019013/dca-12",
      }),
    );
    const words = BigInt(Math.ceil(uri.length / 32));
    expect(words * 22_100n + 300_000n).toBeLessThan(REGISTER_GAS);
  });
});
