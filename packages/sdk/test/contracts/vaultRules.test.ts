import { describe, expect, it } from "vitest";
import { NO_ADDRESS, VaultRulesSchema } from "../../src/contracts/vaultRules.ts";
import { ruleset } from "../fixtures.ts";

const ok = (value: unknown) => VaultRulesSchema.safeParse(value).success;

describe("VaultRulesSchema (the shape CreateVault.s.sol reads)", () => {
  it("accepts the demo rules and the contracts' example file", () => {
    expect(ok(ruleset)).toBe(true);
    // contracts/script/vault-rules.example.json, as committed by the contracts lane.
    expect(
      ok({
        version: 1,
        template: "smart-dca-plus",
        tokens: [
          { token: "0x0000000000000000000000000000000000068cda", dailyCap: 400000, maxPerOp: 400000 },
          { token: "0x0000000000000000000000000000000000001549", dailyCap: 2000000, maxPerOp: 500000 },
        ],
        topUpToken: "0x0000000000000000000000000000000000068cda",
        topUpDailyCap: 400000,
        recipients: ["0x0000000000000000000000000000000000159398", "0x0000000000000000000000000000000000004b40"],
        routerV2: "0x0000000000000000000000000000000000159398",
        routerV1: "0x0000000000000000000000000000000000004b40",
        endsAt: 1797033600,
        guardian: "0x0000000000000000000000000000000000000000",
      }),
    ).toBe(true);
  });

  it("refuses a per-operation cap above the daily cap, a top-up token not listed, a token listed twice", () => {
    expect(ok({ ...ruleset, tokens: [{ ...ruleset.tokens[0]!, maxPerOp: 3_000_000 }, ruleset.tokens[1]!] })).toBe(false);
    expect(ok({ ...ruleset, topUpToken: "0x0000000000000000000000000000000000003ad2" })).toBe(false);
    expect(ok({ ...ruleset, tokens: [ruleset.tokens[1]!, ruleset.tokens[1]!] })).toBe(false);
    expect(ok({ ...ruleset, tokens: [] })).toBe(false);
  });

  it("refuses amounts written as strings or floats (Foundry reads JSON integers)", () => {
    expect(ok({ ...ruleset, topUpDailyCap: "400000" })).toBe(false);
    expect(ok({ ...ruleset, topUpDailyCap: 0.4 })).toBe(false);
  });

  it("uses the zero address for none, and never throws on malformed input", () => {
    expect(NO_ADDRESS).toBe("0x0000000000000000000000000000000000000000");
    for (const bad of [{ ...ruleset, tokens: "x" }, { ...ruleset, topUpToken: 5 }, null, { ...ruleset, tokens: [null] }]) {
      expect(() => VaultRulesSchema.safeParse(bad)).not.toThrow();
      expect(ok(bad)).toBe(false);
    }
  });
});
