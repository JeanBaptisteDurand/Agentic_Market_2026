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
} from "../src/rules.ts";
import { RULES_HASH, RULES_TEXT, ruleset } from "./fixtures.ts";

/** The demo rules of spec S6 § 2: 0.50 per trade, 2.00 a day, 0.40 of top-up a day, both SaucerSwap routers. */
const demoInput = {
  template: "smart-dca-plus",
  tokens: [
    { token: "0.0.5449", dailyCap: 2_000_000n, maxPerOp: 500_000n },
    { token: "0x0000000000000000000000000000000000068CDA", dailyCap: 400_000, maxPerOp: 400_000 },
  ],
  topUpToken: "0.0.429274",
  topUpDailyCap: 400_000n,
  // Ids and addresses, mixed case, unsorted and duplicated on purpose: buildVaultRules normalizes.
  recipients: ["0.0.1414040", "0x0000000000000000000000000000000000004B40", "0x0000000000000000000000000000000000159398"],
  routerV2: "0.0.1414040",
  routerV1: "0.0.19264",
  endsAt: new Date("2026-12-11T00:00:00Z"),
};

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

  it("refuses amounts that are not safe integers, and text that is not JSON", () => {
    expect(() => buildVaultRules({ ...demoInput, topUpDailyCap: 2n ** 60n })).toThrow(RulesError);
    expect(() => buildVaultRules({ ...demoInput, topUpDailyCap: 0.5 })).toThrow(RulesError);
    expect(() => parseRulesJson("{oops")).toThrow(RulesError);
  });
});
