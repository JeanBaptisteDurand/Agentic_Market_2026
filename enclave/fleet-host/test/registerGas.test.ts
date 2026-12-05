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

describe("the vault top-up gas", () => {
  it("covers the first top-up, which also associates Circle USDC with the agent's account (out of gas at 500 000 on testnet, 5/12)", async () => {
    const { GAS } = await import("../src/host/executor.ts");
    // measured: 495 848 gas used when the 500 000 limit ran out; the association alone is about 600 000
    expect(GAS.topUp).toBeGreaterThanOrEqual(1_000_000n);
    expect(GAS.topUp).toBeLessThan(15_000_000n);
  });

  it("leaves at least 40 % over the 944 478 gas dca-5's first top-up used on testnet (5/12; 1 000 000 left 5.5 %)", async () => {
    const { GAS } = await import("../src/host/executor.ts");
    expect(GAS.topUp).toBe(1_500_000n);
    expect(GAS.topUp * 100n).toBeGreaterThanOrEqual(944_478n * 140n);
  });
});
