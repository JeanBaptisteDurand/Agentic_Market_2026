import { describe, expect, it } from "vitest";
import { AgentDetailSchema, FleetResponseSchema, TemplatesResponseSchema } from "@am/sdk";
import { HealthSchema, LedgerResponseSchema, MachinesResponseSchema, OwnersResponseSchema, RevenueResponseSchema, SkillDetailSchema, SkillsResponseSchema } from "@am/api/schemas";
import * as demo from "../src/api/demo.ts";
import { demoMode } from "../src/config.ts";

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
    TemplatesResponseSchema.parse(demo.demoTemplates);
    OwnersResponseSchema.parse(demo.demoOwners);
    expect(true).toBe(true);
  });
});
