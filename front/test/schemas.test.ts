// Les réponses d'essai (test/fixtures.ts) et celles de ?demo=1 (src/data/example.ts) contre les VRAIS schémas de
// l'indexeur (services/api/src/schemas.ts) et de la flotte (FleetResponseSchema de @am/sdk) : si l'indexeur change
// de format, ce test le voit. Import au moment du test : le contrôle de types du front ne lit pas leurs sources.
import { describe, expect, it } from "vitest";
import * as fx from "./fixtures";
import * as ex from "@/data/example";

type Schema = { safeParse: (v: unknown) => { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } } };
type ApiSchemas = Record<"MachinesResponseSchema" | "SkillsResponseSchema" | "LedgerResponseSchema" | "HealthSchema", Schema>;

async function load() {
  const apiName = "@am/api/schemas";
  const sdkName = "@am/sdk";
  const api = (await import(/* @vite-ignore */ apiName)) as ApiSchemas;
  const sdk = (await import(/* @vite-ignore */ sdkName)) as { FleetResponseSchema: Schema };
  return { ...api, FleetResponseSchema: sdk.FleetResponseSchema };
}

/** Les écarts d'une réponse avec son schéma, en clair (vide si elle passe). */
function issues(schema: Schema, value: unknown): string[] {
  const r = schema.safeParse(value);
  return r.success ? [] : (r.error?.issues ?? []).map((i) => `${i.path.map(String).join(".")}: ${i.message}`);
}

describe("the test fixtures have the indexer's real shapes", () => {
  it("machines, skills, ledger, health and fleet", async () => {
    const s = await load();
    expect(issues(s.MachinesResponseSchema, fx.machines)).toEqual([]);
    expect(issues(s.SkillsResponseSchema, fx.skills)).toEqual([]);
    expect(issues(s.LedgerResponseSchema, fx.ledger)).toEqual([]);
    expect(issues(s.HealthSchema, fx.health)).toEqual([]);
    expect(issues(s.FleetResponseSchema, fx.fleet)).toEqual([]);
  });
});

describe("the example data (?demo=1) has the indexer's real shapes", () => {
  it("machines, skills, ledger, health and fleet", async () => {
    const s = await load();
    expect(issues(s.MachinesResponseSchema, ex.exampleMachines)).toEqual([]);
    expect(issues(s.SkillsResponseSchema, ex.exampleSkills)).toEqual([]);
    expect(issues(s.LedgerResponseSchema, ex.exampleLedger)).toEqual([]);
    expect(issues(s.HealthSchema, ex.exampleHealth)).toEqual([]);
    expect(issues(s.FleetResponseSchema, ex.exampleFleet)).toEqual([]);
  });
});
