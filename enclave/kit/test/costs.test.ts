import { decodeHcsMessage, LedgerLineMessageSchema } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { CostMeter } from "../src/costs.ts";
import { Ledger } from "../src/ledger.ts";
import { readMachineEnv } from "../src/runtime.ts";
import { createMockHedera } from "../src/testing.ts";

describe("declared off-chain costs", () => {
  it("writes the VM's prorated daily cost and the model's counted cost as offchain-cost lines", async () => {
    const hedera = createMockHedera();
    const topic = await hedera.createTopic("0.0.7019029", "ledger");
    const ledger = new Ledger({ hedera, target: () => ({ accountId: "0.0.7019029", topicId: topic.topicId }) });
    const meter = new CostMeter();
    meter.add("redpill", 7_500n);
    meter.add("redpill", 2_500n);
    meter.flush(ledger, [{ vendor: "phala", microUsdPerDay: 1_460_000n }], { from: 1_796_860_800, to: 1_796_860_800 + 43_200 });
    await ledger.flush();
    const lines = hedera.messages.get(topic.topicId)!.map((m) => decodeHcsMessage(LedgerLineMessageSchema, m));
    expect(lines.map((l) => (l.ok ? l.message.line : null))).toEqual([
      { kind: "offchain-cost", amount: "730000", asset: "USD", counterparty: null, vendor: "phala", txId: "offchain", receiptHash: null, at: 1_796_904_000, period: { from: 1_796_860_800, to: 1_796_904_000 } },
      { kind: "offchain-cost", amount: "10000", asset: "USD", counterparty: null, vendor: "redpill", txId: "offchain", receiptHash: null, at: 1_796_904_000, period: { from: 1_796_860_800, to: 1_796_904_000 } },
    ]);
    expect(meter.pending("redpill")).toBe(0n);
  });
});

describe("the machine's environment", () => {
  it("has safe defaults and names a bad variable without printing its value", () => {
    const env = readMachineEnv({});
    expect(env.PORT).toBe(8080);
    expect(env.TEE).toBe("dstack");
    expect(env.FACILITATOR_URLS).toEqual(["https://api.testnet.blocky402.com", "https://x402.org/facilitator", "https://testnet.facilitator.launa.dev"]);
    expect(env.ENCLAVE_REGISTRY).toBeUndefined();
    expect(() => readMachineEnv({ ENCLAVE_REGISTRY: "not-an-address-secret-value" })).toThrow(/ENCLAVE_REGISTRY/);
    try {
      readMachineEnv({ ENCLAVE_REGISTRY: "not-an-address-secret-value" });
    } catch (error) {
      expect(String(error)).not.toContain("secret-value");
    }
  });
});
