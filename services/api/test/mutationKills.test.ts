/**
 * Tests written by the mutation lane (docs/mutation.md): each kills a mutant of a guard that
 * survived every other test of this package. The mutant's id is in the test's name.
 */
import { describe, expect, it } from "vitest";
import { classifyRevenue, type PayerRules } from "../src/classify.ts";

describe("I12: revenue classification, the cases the other tests left open", () => {
  it("M170: an agent owned by the demo runner pays with our money: funded by us, never external", () => {
    const rules: PayerRules = {
      ours: new Map(),
      demoRunner: new Set(["0.0.9100"]),
      faucetGrants: new Map(),
      agentOwners: new Map([["0.0.9101", "0.0.9100"]]),
    };
    const out = classifyRevenue([{ key: "t/1", payer: "0.0.9101", amount: 50_000n, at: 1_796_900_000, order: "1" }], rules);
    expect(out.get("t/1")).toMatchObject({ payerClass: "funded-by-us", reason: "demo button", effectivePayer: "0.0.9100", external: 0n, fundedByUs: 50_000n });
  });
});
