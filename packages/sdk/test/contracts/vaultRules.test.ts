import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NO_ADDRESS, VaultRulesSchema } from "../../src/contracts/vaultRules.ts";
import { ruleset } from "../fixtures.ts";

const ok = (value: unknown) => VaultRulesSchema.safeParse(value).success;

describe("VaultRulesSchema (the shape CreateVault.s.sol reads)", () => {
  it("accepts the demo rules and the contracts' example file", () => {
    expect(ok(ruleset)).toBe(true);
    // contracts/script/vault-rules.example.json, as committed by the contracts lane (read from disk).
    const example = JSON.parse(readFileSync(new URL("../../../../contracts/script/vault-rules.example.json", import.meta.url), "utf8")) as unknown;
    expect(VaultRulesSchema.safeParse(example).error?.issues ?? []).toEqual([]);
  });

  it("refuses a router among the pay recipients, a bad swap path, a route from an unlisted token", () => {
    expect(ok({ ...ruleset, recipients: [ruleset.routerV2] })).toBe(false);
    expect(ok({ ...ruleset, recipients: [ruleset.routerV1.toUpperCase().replace("0X", "0x")] })).toBe(false);
    expect(ok({ ...ruleset, swapRoutes: [{ venue: "V2", path: ruleset.swapRoutes[1]!.path }] })).toBe(false);
    expect(ok({ ...ruleset, swapRoutes: [{ venue: "V3", path: ruleset.swapRoutes[0]!.path }] })).toBe(false);
    expect(ok({ ...ruleset, swapRoutes: [{ venue: "V1", path: "0x0000000000000000000000000000000000003ad20000000000000000000000000000000000001549" }] })).toBe(false);
    expect(ok({ ...ruleset, swapRoutes: [{ venue: "V2", path: ruleset.swapRoutes[0]!.path, minRate: "12" }] })).toBe(false);
    expect(ok({ ...ruleset, swapRoutes: [{ venue: "V2", path: ruleset.swapRoutes[0]!.path, minRate: "4200000000000000000000" }] })).toBe(true);
    expect(ok({ ...ruleset, swapRoutes: [{ venue: "V2", path: ruleset.swapRoutes[0]!.path }] })).toBe(true);
    const { swapRoutes: _omit, ...withoutRoutes } = ruleset;
    expect(ok(withoutRoutes)).toBe(false);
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
    for (const bad of [{ ...ruleset, tokens: "x" }, { ...ruleset, topUpToken: 5 }, null, { ...ruleset, tokens: [null] }, { ...ruleset, swapRoutes: [null] }, { ...ruleset, swapRoutes: "x" }]) {
      expect(() => VaultRulesSchema.safeParse(bad)).not.toThrow();
      expect(ok(bad)).toBe(false);
    }
  });
});
