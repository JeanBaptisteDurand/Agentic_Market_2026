import { describe, expect, it } from "vitest";
import { classifyRevenue, missingForClassification, totals, type PayerRules } from "../src/classify.ts";

const rules = (over: Partial<PayerRules> = {}): PayerRules => ({
  ours: new Map([
    ["0.0.10", "team"],
    ["0.0.11", "platform"],
    ["0.0.12", "our machine"],
  ]),
  demoRunner: new Set(["0.0.20"]),
  faucetGrants: new Map([["0.0.30", 500_000n]]),
  agentOwners: new Map([
    ["0.0.40", "0.0.10"],
    ["0.0.41", "0.0.30"],
  ]),
  ...over,
});

const line = (key: string, payer: string, amount: bigint, at: number) => ({ key, payer, amount, at, order: `${at}.000000000` });

describe("revenue classes (I12)", () => {
  it("never counts a team account, the platform or our machines as external", () => {
    const c = classifyRevenue([line("a", "0.0.10", 50_000n, 1), line("b", "0.0.11", 50_000n, 2), line("c", "0.0.12", 15_000n, 3)], rules());
    for (const key of ["a", "b", "c"]) {
      expect(c.get(key)).toMatchObject({ payerClass: "ours", external: 0n, fundedByUs: 0n });
    }
  });

  it("counts a payment from an address the faucet served as funded by us", () => {
    const c = classifyRevenue([line("a", "0.0.30", 150_000n, 1)], rules());
    expect(c.get("a")).toMatchObject({ payerClass: "funded-by-us", fundedByUs: 150_000n, external: 0n, reason: "faucet grant" });
  });

  it("counts what goes beyond the faucet grant as external, in time order across agents", () => {
    const c = classifyRevenue([line("late", "0.0.30", 400_000n, 20), line("early", "0.0.30", 200_000n, 10)], rules());
    expect(c.get("early")).toMatchObject({ payerClass: "funded-by-us", fundedByUs: 200_000n, external: 0n });
    expect(c.get("late")).toMatchObject({ payerClass: "mixed", fundedByUs: 300_000n, external: 100_000n });
    expect(totals(c.values())).toEqual({ external: 100_000n, fundedByUs: 500_000n, ours: 0n, total: 600_000n });
  });

  it("always counts the demo button's account as funded by us", () => {
    const c = classifyRevenue([line("a", "0.0.20", 10_000_000n, 1)], rules());
    expect(c.get("a")).toMatchObject({ payerClass: "funded-by-us", fundedByUs: 10_000_000n, reason: "demo button" });
  });

  it("counts an agent's payment as its owner's", () => {
    const c = classifyRevenue([line("team-agent", "0.0.40", 15_000n, 1), line("served-agent", "0.0.41", 15_000n, 2)], rules());
    expect(c.get("team-agent")).toMatchObject({ payerClass: "ours", effectivePayer: "0.0.10" });
    expect(c.get("served-agent")).toMatchObject({ payerClass: "funded-by-us", effectivePayer: "0.0.30" });
  });

  it("uses an agent's own faucet grant first, then its owner's: an owner mapping never takes funding away", () => {
    // 0.0.41 is the agent of 0.0.30 (grant 0.50); the agent itself was also served 0.10.
    const r = rules({ faucetGrants: new Map([["0.0.30", 500_000n], ["0.0.41", 100_000n]]) });
    const c = classifyRevenue([line("owner", "0.0.30", 500_000n, 1), line("agent", "0.0.41", 150_000n, 2)], r);
    expect(c.get("owner")).toMatchObject({ payerClass: "funded-by-us", fundedByUs: 500_000n });
    expect(c.get("agent")).toMatchObject({ payerClass: "mixed", fundedByUs: 100_000n, external: 50_000n });
    const unmapped = classifyRevenue([line("owner", "0.0.30", 500_000n, 1), line("agent", "0.0.41", 150_000n, 2)], { ...r, agentOwners: new Map() });
    expect(unmapped.get("agent")).toMatchObject({ fundedByUs: 100_000n, external: 50_000n });
  });

  it("counts anyone else as external", () => {
    const c = classifyRevenue([line("a", "0.0.99", 50_000n, 1)], rules());
    expect(c.get("a")).toMatchObject({ payerClass: "external", external: 50_000n, fundedByUs: 0n, ours: 0n });
  });

  it("says what is missing for an honest external figure", () => {
    expect(missingForClassification({ team: ["0.0.1"], platform: [], operators: ["0.0.2"], faucet: [], demoRunner: [] })).toEqual([
      "team accounts (1 of 5)",
      "platform account",
      "faucet account",
      "demo button account",
    ]);
    expect(missingForClassification({ team: ["0.0.1", "0.0.2", "0.0.3", "0.0.4", "0.0.5"], platform: ["0.0.6"], operators: ["0.0.7"], faucet: ["0.0.8"], demoRunner: ["0.0.9"] })).toEqual([]);
  });
});
