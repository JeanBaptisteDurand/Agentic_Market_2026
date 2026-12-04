import { describe, expect, it } from "vitest";
import { AgentDetailSchema, FleetResponseSchema, TemplatesResponseSchema, templateLabel } from "@am/sdk";
import { HealthSchema, LedgerResponseSchema, MachinesResponseSchema, OwnersResponseSchema, RevenueResponseSchema, SkillDetailSchema, SkillsResponseSchema } from "@am/api/schemas";
import * as demo from "../src/api/demo.ts";
import { demoMode } from "../src/config.ts";
// The API's own catalog (a plain data file, not exported by @am/api): the demo must not say what the live site never would.
import { TEMPLATE_CATALOG } from "../../services/api/src/templates.ts";

describe("demo mode", () => {
  it("shows example data only when asked", () => {
    expect(demoMode("")).toBe(false);
    expect(demoMode("?owner=0.0.1")).toBe(false);
    expect(demoMode("?demo=1")).toBe(true);
    expect(demoMode("")).toBe(true); // kept for the tab
    expect(demoMode("?demo=0")).toBe(false);
  });

  it("is flagged, so the site always shows its banner", () => {
    expect(demo.createDemoClient().demo).toBe(true);
  });

  it("follows the same formats as the live data", () => {
    HealthSchema.parse(demo.demoHealth);
    MachinesResponseSchema.parse(demo.demoMachines);
    SkillsResponseSchema.parse(demo.demoSkills);
    SkillDetailSchema.parse(demo.demoSkillDetail);
    LedgerResponseSchema.parse(demo.demoLedger);
    RevenueResponseSchema.parse(demo.demoRevenue);
    FleetResponseSchema.parse(demo.demoFleet);
    AgentDetailSchema.parse(demo.demoAgent);
    AgentDetailSchema.parse(demo.demoOrderAgent);
    AgentDetailSchema.parse(demo.demoSentinel);
    SkillDetailSchema.parse(demo.demoTrappedDetail);
    TemplatesResponseSchema.parse(demo.demoTemplates);
    OwnersResponseSchema.parse(demo.demoOwners);
    expect(true).toBe(true);
  });

  it("words every template as the API's catalog does, with the API's name", () => {
    for (const t of demo.demoTemplates.templates) {
      const entry = TEMPLATE_CATALOG[t.id];
      expect(entry, t.id).toBeDefined();
      expect(t.name).toBe(templateLabel(t.id));
      expect({ sentence: t.sentence, paysFor: t.paysFor, protections: t.protections }).toEqual({
        sentence: entry!.sentence,
        paysFor: entry!.paysFor,
        protections: entry!.protections,
      });
    }
    // The soft-limited order is listed as the green light, as the API lists it (views/fleet.ts, buildTemplates).
    expect(demo.demoTemplates.templates.map((t) => t.id)).toContain("green-light");
  });
});
