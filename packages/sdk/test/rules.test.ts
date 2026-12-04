import { keccak256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import {
  RulesError,
  buildVaultRules,
  canonicalRulesJson,
  parseRulesJson,
  rulesHash,
  rulesHashOfText,
  rulesTextMatchesHash,
  swapPathV1,
  swapPathV2,
  swapRouteKey,
  swapRouteMinRate,
} from "../src/rules.ts";
import { RULES_HASH, RULES_TEXT, ruleset } from "./fixtures.ts";

/** The demo rules of spec S6 § 2: 0.50 per trade, 2.00 a day, 0.40 of top-up a day, both SaucerSwap routes. */
const demoInput = {
  template: "smart-dca-plus",
  tokens: [
    { token: "0.0.5449", dailyCap: 2_000_000n, maxPerOp: 500_000n },
    { token: "0x0000000000000000000000000000000000068CDA", dailyCap: 400_000, maxPerOp: 400_000 },
  ],
  topUpToken: "0.0.429274",
  topUpDailyCap: 400_000n,
  recipients: [],
  routerV2: "0.0.1414040",
  routerV1: "0.0.19264",
  endsAt: new Date("2026-12-11T00:00:00Z"),
  // V1 first and in upper case on purpose: buildVaultRules sorts (V2 first) and lowercases.
  swapRoutes: [
    { venue: "V1", path: swapPathV1(["0.0.5449", "0.0.15058"]).toUpperCase().replace("0X", "0x") },
    { venue: "V2", path: swapPathV2(["0.0.5449", "0.0.15058"], [3000]) },
  ],
} as const;

const GATEWAY = "0x00000000000000000000000000000000004c4b40";

describe("vault rules", () => {
  it("normalizes into the shape of contracts/script/vault-rules.example.json", () => {
    expect(buildVaultRules(demoInput)).toEqual(ruleset);
  });

  it("writes the documented canonical text", () => {
    expect(canonicalRulesJson(buildVaultRules(demoInput))).toBe(RULES_TEXT);
  });

  it("hashes exactly the UTF-8 bytes of the text with keccak256 (policyOf)", () => {
    expect(rulesHashOfText(RULES_TEXT)).toBe(RULES_HASH);
    expect(keccak256(toBytes(RULES_TEXT))).toBe(RULES_HASH);
    expect(rulesHash(buildVaultRules(demoInput))).toBe(RULES_HASH);
    expect(rulesTextMatchesHash(RULES_TEXT, RULES_HASH.toUpperCase().replace("0X", "0x"))).toBe(true);
  });

  it("hashes the exact bytes it is given: other whitespace gives another hash", () => {
    const pretty = JSON.stringify(JSON.parse(RULES_TEXT), null, 2);
    expect(parseRulesJson(pretty)).toEqual(parseRulesJson(RULES_TEXT));
    expect(rulesHashOfText(pretty)).not.toBe(RULES_HASH);
  });

  it("changes the hash when a cap changes", () => {
    const looser = buildVaultRules({ ...demoInput, tokens: [{ token: "0.0.5449", dailyCap: 2_000_000, maxPerOp: 500_001 }, demoInput.tokens[1]!] });
    expect(rulesHash(looser)).not.toBe(RULES_HASH);
  });

  it("writes absent routers and guardian as the zero address, and keeps a soft limit", () => {
    const rules = buildVaultRules({
      ...demoInput,
      routerV1: null,
      guardian: "0x5B38Da6a701c568545dCfcB03FcB875f56beddC4",
      tokens: [{ token: "0.0.5449", dailyCap: 2_000_000, maxPerOp: 500_000, softLimit: 300_000 }, demoInput.tokens[1]!],
    });
    expect(rules.routerV1).toBe("0x0000000000000000000000000000000000000000");
    expect(rules.guardian).toBe("0x5b38da6a701c568545dcfcb03fcb875f56beddc4");
    expect(rules.tokens[0]?.softLimit).toBe(300_000);
  });

  it("normalizes pay recipients: ids or addresses, any case, sorted and unique", () => {
    const rules = buildVaultRules({ ...demoInput, recipients: [GATEWAY.toUpperCase().replace("0X", "0x"), "0.0.5000000", GATEWAY] });
    expect(rules.recipients).toEqual([GATEWAY]);
  });

  it("refuses a router among the pay recipients (createVault would revert)", () => {
    expect(() => buildVaultRules({ ...demoInput, recipients: ["0.0.1414040"] })).toThrow(/router is never a pay recipient/);
    expect(() => buildVaultRules({ ...demoInput, recipients: ["0x0000000000000000000000000000000000004B40"] })).toThrow(/router is never a pay recipient/);
    // Without that router set, the same address is just an address.
    expect(buildVaultRules({ ...demoInput, routerV1: null, swapRoutes: [demoInput.swapRoutes[1]], recipients: ["0.0.19264"] }).recipients).toEqual(["0x0000000000000000000000000000000000004b40"]);
  });

  it("writes the swap paths of the contracts' example file, and the vault's route keys", () => {
    expect(swapPathV2(["0.0.5449", "0.0.15058"], [3000])).toBe("0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2");
    expect(swapPathV1(["0.0.5449", "0.0.15058"])).toBe("0x00000000000000000000000000000000000015490000000000000000000000000000000000003ad2");
    // `cast keccak $(cast abi-encode "f(uint8,bytes)" 0 <V2 path>)` = AgentVault.routeKey(V2, path)
    expect(swapRouteKey(ruleset.swapRoutes[0] as never)).toBe("0x9ee9fe45a3ee2877f03c6d488b0e19179dc52bff26186f3701b55bf896af80ca");
    expect(() => swapPathV2(["0.0.5449", "0.0.15058"], [])).toThrow(RulesError);
    expect(() => swapPathV1(["0.0.5449"])).toThrow(RulesError);
  });

  it("writes minRate as a JSON integer while it is safe, else as a decimal string", () => {
    const big = 4_200n * 10n ** 18n;
    const rules = buildVaultRules({ ...demoInput, swapRoutes: [{ ...demoInput.swapRoutes[1], minRate: big }, { ...demoInput.swapRoutes[0], minRate: 7 }] });
    expect(rules.swapRoutes.map((r) => r.minRate)).toEqual(["4200000000000000000000", 7]);
    expect(rules.swapRoutes.map(swapRouteMinRate)).toEqual([big, 7n]);
    expect(parseRulesJson(canonicalRulesJson(rules))).toEqual(rules);
    expect(() => buildVaultRules({ ...demoInput, swapRoutes: [{ ...demoInput.swapRoutes[1], minRate: -1 }] })).toThrow(RulesError);
    expect(() => buildVaultRules({ ...demoInput, swapRoutes: [{ ...demoInput.swapRoutes[1], minRate: 2n ** 256n }] })).toThrow(RulesError);
  });

  it("refuses a route listed twice, a bad path, a route from an unlisted token, more than 8 routes", () => {
    const v2 = demoInput.swapRoutes[1];
    expect(() => buildVaultRules({ ...demoInput, swapRoutes: [v2, { ...v2, path: v2.path.toUpperCase().replace("0X", "0x") }] })).toThrow(/listed twice/);
    expect(() => buildVaultRules({ ...demoInput, swapRoutes: [{ venue: "V2", path: swapPathV1(["0.0.5449", "0.0.15058"]) }] })).toThrow(/V2 path/);
    expect(() => buildVaultRules({ ...demoInput, swapRoutes: [{ venue: "V1", path: `${swapPathV1(["0.0.5449", "0.0.15058"])}00` }] })).toThrow(/V1 path/);
    expect(() => buildVaultRules({ ...demoInput, swapRoutes: [{ venue: "V2", path: swapPathV2(["0.0.15058", "0.0.5449"], [3000]) }] })).toThrow(/start with one of tokens/);
    const many = Array.from({ length: 9 }, (_, i) => ({ venue: "V2" as const, path: swapPathV2(["0.0.5449", "0.0.15058"], [i + 1]) }));
    expect(() => buildVaultRules({ ...demoInput, swapRoutes: many })).toThrow();
    expect(buildVaultRules({ ...demoInput, swapRoutes: many.slice(0, 8) }).swapRoutes).toHaveLength(8);
  });

  it("allows no swap at all when no route is given", () => {
    const { swapRoutes: _omit, ...noRoutes } = demoInput;
    expect(buildVaultRules(noRoutes).swapRoutes).toEqual([]);
  });

  it("refuses amounts that are not safe integers, and text that is not JSON", () => {
    expect(() => buildVaultRules({ ...demoInput, topUpDailyCap: 2n ** 60n })).toThrow(RulesError);
    expect(() => buildVaultRules({ ...demoInput, topUpDailyCap: 0.5 })).toThrow(RulesError);
    expect(() => parseRulesJson("{oops")).toThrow(RulesError);
  });
});
