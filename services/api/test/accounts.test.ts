/**
 * The accounts list for I12 (`config/accounts.hedera-testnet.json`): public ids only, every role
 * present, and an error that says which roles are missing. The shipped example has every role and
 * is complete; the real file in the repository holds nothing but public ids.
 */
import { readFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { missingForClassification } from "../src/classify.ts";
import { REPO_ROOT } from "../src/config.ts";
import { ACCOUNT_ROLES, OurAccountsSchema, accountsFileProblems, loadOurAccounts } from "../src/deployments.ts";
import { RevenueResponseSchema } from "../src/schemas.ts";
import { start } from "./helpers.ts";
import { ID } from "./world.ts";

const CONFIG = `${REPO_ROOT}services/api/config/`;

describe("the accounts file (I12)", () => {
  it("ships an example with every role, complete for the classification", async () => {
    const example = JSON.parse(await readFile(`${CONFIG}accounts.hedera-testnet.example.json`, "utf8"));
    expect(Object.keys(example).filter((k) => k !== "$comment")).toEqual([...ACCOUNT_ROLES]);
    const parsed = OurAccountsSchema.parse(example);
    expect(missingForClassification(parsed)).toEqual([]);
    for (const role of ACCOUNT_ROLES) expect(example.$comment).toContain(role);
  });

  it("keeps the real file to public account ids (or nothing), in the same shape", async () => {
    const path = `${CONFIG}accounts.hedera-testnet.json`;
    const text = await readFile(path, "utf8").catch(() => null);
    if (text === null) return; // absent from the repository: filled at deploy time
    const json = JSON.parse(text);
    expect(accountsFileProblems(json)).toEqual([]);
    const ids = ACCOUNT_ROLES.flatMap((r) => json[r] as string[]);
    expect(ids.every((id) => /^0\.0\.\d+$/.test(id))).toBe(true);
    expect((await loadOurAccounts(path)).kind).toBe("present");
  });

  it("says which roles are missing, which keys are unknown and which lists are wrong", async () => {
    expect(accountsFileProblems({ team: [], faucet: [] })).toEqual(["missing roles: platform, operators, verifier, demoRunner, testAgents (write [] for an empty one)"]);
    expect(accountsFileProblems({ team: [], platform: [], operator: [], operators: [], verifier: [], faucet: [], demoRunner: [], testAgents: [] })).toEqual(["unknown keys: operator"]);
    expect(accountsFileProblems({ team: ["0xabc"], platform: [], operators: [], verifier: "0.0.1", faucet: [], demoRunner: [], testAgents: [] })).toEqual([
      "team must be a list of account ids like 0.0.1234 (200 at most)",
      "verifier must be a list of account ids like 0.0.1234 (200 at most)",
    ]);
    expect(accountsFileProblems([])).toEqual(["it is not a JSON object"]);
  });

  it("reads a file written from services.md (no verifier key), but shows no external figure until the verifier is listed", async () => {
    const s = await start();
    await writeFile(s.world.config.accountsFile, JSON.stringify({ team: ID.team, platform: [ID.platform], operators: [ID.operator], faucet: [ID.faucet], demoRunner: [ID.demoRunner], testAgents: [] }));
    await s.indexer.refresh();
    expect((await loadOurAccounts(s.world.config.accountsFile)).kind).toBe("present");
    const health = (await s.get("/api/health")).json as { issues: string[]; classificationComplete: boolean };
    expect(health.classificationComplete).toBe(false);
    expect(health.issues.some((i) => i.startsWith("accounts file ignored"))).toBe(false);
    const revenue = RevenueResponseSchema.parse((await s.get("/api/revenue")).json);
    expect(revenue.totals.external).toBeNull();
    expect(revenue.classification.missing).toEqual(["verifier account (list it even if it is the platform's)"]);
  });

  it("ignores a file that does not match, says why in /api/health, and serves no external figure", async () => {
    const s = await start();
    await writeFile(s.world.config.accountsFile, JSON.stringify({ team: ID.team, platform: [ID.platform], operators: [ID.operator], faucet: [ID.faucet] }));
    await s.indexer.refresh();
    const health = (await s.get("/api/health")).json as { issues: string[]; classificationComplete: boolean };
    expect(health.classificationComplete).toBe(false);
    expect(health.issues).toContain(
      "accounts file ignored: the accounts file does not match its format: missing roles: verifier, demoRunner, testAgents (write [] for an empty one)",
    );
    expect(RevenueResponseSchema.parse((await s.get("/api/revenue")).json).totals.external).toBeNull();
  });
});
