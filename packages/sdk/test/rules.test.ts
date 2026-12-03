import { keccak256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { buildVaultRules, canonicalRulesJson, rulesHash, rulesMatchHash } from "../src/rules.ts";

/** The demo rules of spec S6 § 2: 0.50 per trade, 2.00 a day, 0.40 of top-up a day, both SaucerSwap routers. */
const demoInput = {
  tokens: {
    "0.0.5449": { dailyCap: 2_000_000n, maxPerOp: 500_000n },
    "0.0.429274": { dailyCap: "400000", maxPerOp: "400000" },
  },
  topUpDailyCap: 400_000n,
  // Unsorted, mixed case and duplicated on purpose: buildVaultRules normalizes.
  recipients: [
    "0x0000000000000000000000000000000000159398",
    "0x0000000000000000000000000000000000004B40",
    "0x0000000000000000000000000000000000159398",
  ],
  guardian: null,
  endsAt: new Date("2026-12-11T00:00:00Z"),
};

// The golden vector of docs/contracts/hcs-messages.md (§ set-rules): the exact bytes hashed by policyOf.
const DEMO_CANONICAL =
  '{"endsAt":1796947200,"guardian":null,"recipients":["0x0000000000000000000000000000000000004b40","0x0000000000000000000000000000000000159398"],"tokens":{"0.0.429274":{"dailyCap":"400000","maxPerOp":"400000"},"0.0.5449":{"dailyCap":"2000000","maxPerOp":"500000"}},"topUpDailyCap":"400000","version":1}';
const DEMO_HASH = "0x4de051f63ebb1a75e6e22233cf3dc59861be8d5ecf5d4d9fff59dbd78ba0192a";

describe("vault rules", () => {
  it("normalizes and writes the documented canonical text", () => {
    expect(canonicalRulesJson(buildVaultRules(demoInput))).toBe(DEMO_CANONICAL);
  });

  it("hashes exactly the UTF-8 bytes of that text with keccak256 (policyOf)", () => {
    const rules = buildVaultRules(demoInput);
    expect(rulesHash(rules)).toBe(DEMO_HASH);
    expect(keccak256(toBytes(DEMO_CANONICAL))).toBe(DEMO_HASH);
    expect(rulesMatchHash(rules, DEMO_HASH.toUpperCase().replace("0X", "0x"))).toBe(true);
  });

  it("gives the same hash whatever the input order", () => {
    const reordered = buildVaultRules({
      ...demoInput,
      tokens: { "0.0.429274": demoInput.tokens["0.0.429274"], "0.0.5449": demoInput.tokens["0.0.5449"] },
      recipients: [...demoInput.recipients].reverse(),
    });
    expect(rulesHash(reordered)).toBe(DEMO_HASH);
  });

  it("changes the hash when a cap changes", () => {
    const looser = buildVaultRules({
      ...demoInput,
      tokens: { ...demoInput.tokens, "0.0.5449": { dailyCap: 2_000_000n, maxPerOp: 500_001n } },
    });
    expect(rulesHash(looser)).not.toBe(DEMO_HASH);
  });

  it("keeps a guardian and the P2 approval rules", () => {
    const rules = buildVaultRules({
      ...demoInput,
      guardian: "0x5B38Da6a701c568545dCfcB03FcB875f56beddC4",
      approval: { softThreshold: { "0.0.5449": 300_000n }, windowSeconds: 1800 },
    });
    expect(rules.guardian).toBe("0x5b38da6a701c568545dcfcb03fcb875f56beddc4");
    expect(rules.approval).toEqual({ softThreshold: { "0.0.5449": "300000" }, windowSeconds: 1800 });
  });
});
