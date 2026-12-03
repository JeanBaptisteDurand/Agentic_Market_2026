import { describe, expect, it } from "vitest";
import { VaultRulesSchema } from "../../src/contracts/vaultRules.ts";
import { buildVaultRules } from "../../src/rules.ts";

const demoInput = {
  tokens: {
    "0.0.5449": { dailyCap: 2_000_000n, maxPerOp: 500_000n },
    "0.0.429274": { dailyCap: 400_000n, maxPerOp: 400_000n },
  },
  topUpDailyCap: 400_000n,
  recipients: ["0x0000000000000000000000000000000000159398", "0x0000000000000000000000000000000000004b40"],
  guardian: null,
  endsAt: 1796947200,
};

describe("VaultRulesSchema", () => {
  const valid = buildVaultRules(demoInput);

  it("accepts the normalized rules only", () => {
    expect(VaultRulesSchema.safeParse(valid).success).toBe(true);
    const unsorted = { ...valid, recipients: [...valid.recipients].reverse() };
    expect(VaultRulesSchema.safeParse(unsorted).success).toBe(false);
    const upper = { ...valid, recipients: ["0x0000000000000000000000000000000000004B40"] };
    expect(VaultRulesSchema.safeParse(upper).success).toBe(false);
  });

  it("refuses unknown fields, a per-op cap above the daily cap, and no token at all", () => {
    expect(VaultRulesSchema.safeParse({ ...valid, paused: false }).success).toBe(false);
    expect(
      VaultRulesSchema.safeParse({ ...valid, tokens: { "0.0.5449": { dailyCap: "1", maxPerOp: "2" } } }).success,
    ).toBe(false);
    expect(VaultRulesSchema.safeParse({ ...valid, tokens: {} }).success).toBe(false);
    expect(VaultRulesSchema.safeParse({ ...valid, tokens: { "0.0.05449": valid.tokens["0.0.5449"] } }).success).toBe(false);
  });

  it("refuses a soft threshold for a token without caps", () => {
    expect(
      VaultRulesSchema.safeParse({ ...valid, approval: { softThreshold: { "0.0.15058": "1" }, windowSeconds: 600 } }).success,
    ).toBe(false);
  });

  it("returns a failure (never throws) on malformed amounts", () => {
    for (const caps of [{ dailyCap: "abc", maxPerOp: "1" }, { dailyCap: "1", maxPerOp: "1.5" }, { dailyCap: 5, maxPerOp: 1 }]) {
      expect(() => VaultRulesSchema.safeParse({ ...valid, tokens: { "0.0.5449": caps } })).not.toThrow();
      expect(VaultRulesSchema.safeParse({ ...valid, tokens: { "0.0.5449": caps } }).success).toBe(false);
    }
  });

  it("never throws on a malformed approval block", () => {
    for (const approval of [{ softThreshold: null, windowSeconds: 600 }, "yes", { windowSeconds: 600 }]) {
      expect(() => VaultRulesSchema.safeParse({ ...valid, approval })).not.toThrow();
      expect(VaultRulesSchema.safeParse({ ...valid, approval }).success).toBe(false);
    }
  });

  it("refuses amounts written as numbers", () => {
    expect(VaultRulesSchema.safeParse({ ...valid, topUpDailyCap: 400000 }).success).toBe(false);
  });
});
