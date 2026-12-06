/**
 * The team's reviewed list of confirmed outside buyers (`confirmedExternal` in the accounts file):
 * while our own list is incomplete (I12), only those buyers' payments are published as external;
 * every other look-alike stays `unclassified`. The list changes no class and no amount, an account
 * cannot be both ours and confirmed outside (fail closed), and the shipped file holds the one buyer
 * the team confirmed (December 5, again December 6).
 */
import { writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { classifyRevenue, type PayerRules } from "../src/classify.ts";
import { REPO_ROOT } from "../src/config.ts";
import { accountsFileProblems, loadOurAccounts } from "../src/deployments.ts";
import { LedgerResponseSchema, RevenueResponseSchema } from "../src/schemas.ts";
import { start } from "./helpers.ts";
import { ID } from "./world.ts";

/** The team member who paid in the test world (revenue.test.ts: "a team member"). */
const PAYING_MEMBER = "0.0.7019101";
const CONFIRMED = { account: ID.external, confirmedOn: "2026-12-05", by: "a team member", source: "written confirmation in the test" };

const rules = (over: Partial<PayerRules> = {}): PayerRules => ({
  ours: new Map([["0.0.100", "team"]]),
  demoRunner: new Set(["0.0.300"]),
  faucetGrants: new Map(),
  agentOwners: new Map(),
  ...over,
});
const line = (key: string, payer: string, amount: bigint, at = 1) => ({ key, payer, amount, at, order: String(at) });

describe("classifyRevenue with confirmed outside buyers", () => {
  it("marks the confirmed buyer's lines, and its agents' (the owner's money), and nothing else", () => {
    const c = classifyRevenue(
      [line("a", "0.0.500", 20_000n, 1), line("b", "0.0.501", 10_000n, 2), line("c", "0.0.600", 5_000n, 3), line("d", "0.0.601", 5_000n, 4)],
      // 0.0.600 is an agent of the confirmed 0.0.500; 0.0.601 is confirmed itself but spends 0.0.501's money
      rules({ confirmedExternal: new Set(["0.0.500", "0.0.601"]), agentOwners: new Map([["0.0.600", "0.0.500"], ["0.0.601", "0.0.501"]]) }),
    );
    expect(c.get("a")).toMatchObject({ payerClass: "external", external: 20_000n, confirmedExternal: true });
    expect(c.get("b")).toMatchObject({ payerClass: "external", external: 10_000n, confirmedExternal: false });
    expect(c.get("c")).toMatchObject({ effectivePayer: "0.0.500", confirmedExternal: true });
    expect(c.get("d")).toMatchObject({ effectivePayer: "0.0.501", confirmedExternal: false });
  });

  it("changes no class and no amount: ours and the demo button win, a faucet grant still pays first", () => {
    const c = classifyRevenue(
      [line("ours", "0.0.100", 1_000n, 1), line("demo", "0.0.300", 1_000n, 2), line("granted", "0.0.500", 30_000n, 3)],
      rules({ confirmedExternal: new Set(["0.0.100", "0.0.300", "0.0.500"]), faucetGrants: new Map([["0.0.500", 10_000n]]) }),
    );
    expect(c.get("ours")).toMatchObject({ payerClass: "ours", confirmedExternal: false });
    expect(c.get("demo")).toMatchObject({ payerClass: "funded-by-us", confirmedExternal: false });
    expect(c.get("granted")).toMatchObject({ payerClass: "mixed", fundedByUs: 10_000n, external: 20_000n, confirmedExternal: true });
  });
});

describe("GET /api/revenue and /api/ledger while our list is incomplete", () => {
  const incomplete = (extra: object = {}) =>
    // four team accounts of five (the one left out paid once): the classification is incomplete
    JSON.stringify({ team: ID.team.filter((t) => t !== PAYING_MEMBER), platform: [ID.platform], operators: [ID.operator], verifier: [ID.platform], faucet: [ID.faucet], demoRunner: [ID.demoRunner], testAgents: [], ...extra });

  it("publishes the confirmed buyer's payment as external, and only that one", async () => {
    const s = await start();
    await writeFile(s.world.config.accountsFile, incomplete({ confirmedExternal: [CONFIRMED] }));
    await s.indexer.refresh();
    const revenue = RevenueResponseSchema.parse((await s.get("/api/revenue")).json);
    expect(revenue.classification.complete).toBe(false);
    expect(revenue.classification.missing).toEqual(["team accounts (4 of 5)"]);
    expect(revenue.classification.confirmedExternal).toEqual([CONFIRMED]);
    // the outside payer's 0.05; the served address's 0.05 beyond its grant is not confirmed, so not counted
    expect(revenue.totals.external).toBe("0.05");
    expect(revenue.totals.total).toBe("0.53");
    const ledger = LedgerResponseSchema.parse((await s.get("/api/ledger?kind=revenue&limit=500")).json);
    const of = (payer: string) => ledger.lines.filter((l) => l.counterparty === payer);
    expect(of(ID.external).map((l) => l.payerClass)).toEqual(["external"]);
    expect(of(ID.external)[0]!.split).toEqual({ external: "0.05", fundedByUs: "0.00", ours: "0.00" });
    expect(of(ID.servedSmall).map((l) => l.payerClass)).toEqual(["unclassified"]);
    expect(of(ID.servedSmall)[0]!.split?.external).toBeNull();
    // the team member left out of the list: its payment looks external, so it stays unclassified
    expect(of(PAYING_MEMBER).map((l) => [l.payerClass, l.split?.external])).toEqual([["unclassified", null]]);
    const paidBy = ledger.agents.filter((a) => a.revenue.external !== null);
    expect(paidBy.length).toBeGreaterThan(0);
    expect(paidBy.reduce((n, a) => n + Number(a.revenue.external), 0)).toBeCloseTo(0.05, 6);
  });

  it("keeps I12 as it was without the list: no external figure at all", async () => {
    const s = await start();
    await writeFile(s.world.config.accountsFile, incomplete());
    await s.indexer.refresh();
    const revenue = RevenueResponseSchema.parse((await s.get("/api/revenue")).json);
    expect(revenue.totals.external).toBeNull();
    expect(revenue.classification.confirmedExternal).toBeUndefined();
    const ledger = LedgerResponseSchema.parse((await s.get("/api/ledger?kind=revenue&limit=500")).json);
    expect(ledger.lines.every((l) => l.split === null || l.split.external === null)).toBe(true);
  });

  it("refuses a file that lists an account both as ours and as confirmed outside (nothing is called external)", async () => {
    const s = await start();
    await writeFile(s.world.config.accountsFile, incomplete({ confirmedExternal: [{ ...CONFIRMED, account: ID.team[0] }] }));
    await s.indexer.refresh();
    const revenue = RevenueResponseSchema.parse((await s.get("/api/revenue")).json);
    expect(revenue.totals.external).toBeNull();
    const health = (await s.get("/api/health")).json as { issues: string[] };
    expect(health.issues.some((i) => i.includes("both as ours and as confirmed outside buyers"))).toBe(true);
  });

  it("counts every external payment once our list is complete, confirmed or not", async () => {
    const s = await start();
    await writeFile(
      s.world.config.accountsFile,
      JSON.stringify({ team: ID.team, platform: [ID.platform], operators: [ID.operator], verifier: [ID.platform], faucet: [ID.faucet], demoRunner: [ID.demoRunner], testAgents: [], confirmedExternal: [CONFIRMED] }),
    );
    await s.indexer.refresh();
    const revenue = RevenueResponseSchema.parse((await s.get("/api/revenue")).json);
    expect(revenue.classification.complete).toBe(true);
    expect(revenue.totals.external).toBe("0.10");
  });
});

describe("the confirmed list in the accounts file", () => {
  it("checks each entry's shape and refuses an account that is also ours", () => {
    const base = { team: ["0.0.1"], platform: [], operators: [], verifier: [], faucet: [], demoRunner: [], testAgents: [] };
    expect(accountsFileProblems({ ...base, confirmedExternal: [CONFIRMED] })).toEqual([]);
    expect(accountsFileProblems({ ...base, confirmedExternal: [{ account: "0.0.9", confirmedOn: "5/12" }] })).toEqual([
      "confirmedExternal must be a list of { account, confirmedOn (YYYY-MM-DD), by, source } (50 at most)",
    ]);
    expect(accountsFileProblems({ ...base, confirmedExternal: [{ ...CONFIRMED, account: "0.0.1" }] })).toEqual(["listed both as ours and as confirmed outside buyers: 0.0.1"]);
  });

  it("ships the buyer the team confirmed, with its date and source", async () => {
    const state = await loadOurAccounts(`${REPO_ROOT}services/api/config/accounts.hedera-testnet.json`);
    expect(state.kind).toBe("present");
    const entry = state.accounts.confirmedExternal.find((c) => c.account === "0.0.11744463");
    expect(entry).toMatchObject({ confirmedOn: "2026-12-05" });
    expect(entry!.source).toContain("2026-12-06");
  });
});
