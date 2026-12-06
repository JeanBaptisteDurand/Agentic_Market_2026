// La visite guidée du marché (src/components/Tour.ts) : ses étapes, celles qui restent quand un élément manque (le
// dossier de travail vient d'une autre lane), son départ seul à la première visite et jamais sur un état forcé, et des
// textes sans balise (driver.js les écrit en innerHTML).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TOUR_KEY, TOUR_STEPS, endHtml, planTour, shouldAutoStart } from "@/components/Tour";
import { BRAND, oneShotCommand } from "@/lib/brand";

const FRONT = join(import.meta.dirname, "..");

describe("the Market tour", () => {
  it("keeps its 'seen' flag under sealcell-tour-seen", () => {
    expect(TOUR_KEY).toBe("sealcell-tour-seen");
    expect(TOUR_KEY.startsWith(BRAND.name)).toBe(true);
  });

  it("walks the page in order: the Market, agents, services, a verified skill, the trapped skill, the chat, the folder, HashScan, the end", () => {
    expect(TOUR_STEPS.map((s) => s.id)).toEqual(["market", "agents", "services", "verified", "trapped", "chat", "folder", "proof", "end"]);
    const trapped = TOUR_STEPS.find((s) => s.id === "trapped")!;
    expect(trapped.text).toMatch(/sealed/);
    expect(trapped.text).toMatch(/0\.01 USDC by our demo account/);
  });

  it("keeps a step only when its element is on the page (before and after the folder control exists)", () => {
    const all = new Set(TOUR_STEPS.flatMap((s) => (s.selector ? [s.selector] : [])));
    const without = planTour((sel) => all.has(sel) && sel !== '[data-tour="folder"]');
    expect(without.map((s) => s.id)).not.toContain("folder");
    expect(without).toHaveLength(TOUR_STEPS.length - 1);
    expect(planTour((sel) => all.has(sel)).map((s) => s.id)).toContain("folder");
    // with nothing on the page, only the closing step is left
    expect(planTour(() => false).map((s) => s.id)).toEqual(["end"]);
  });

  it("targets only data-tour attributes that the Market page carries (the folder comes from the chat lane)", () => {
    const market = readFileSync(join(FRONT, "src", "pages", "Market.tsx"), "utf8");
    for (const s of TOUR_STEPS) {
      if (!s.selector || s.id === "folder") continue;
      const name = /\[data-tour="([a-z-]+)"\]/.exec(s.selector)?.[1];
      expect(name, s.id).toBeTruthy();
      expect(market, s.selector).toContain(`"${name}"`);
    }
  });

  it("starts by itself once, never on a screenshot's forced state unless asked", () => {
    expect(shouldAutoStart("", false)).toBe(true);
    expect(shouldAutoStart("", true)).toBe(false);
    for (const q of ["?demo=1", "?demo=0", "?api=loading", "?api=error&demo=0", "?s=demo@0.2", "?think=1", "?px=0.4"]) expect(shouldAutoStart(q, false), q).toBe(false);
    expect(shouldAutoStart("?demo=1&tour=1", true)).toBe(true);
    expect(shouldAutoStart("?tour=0", false)).toBe(false);
  });

  it("writes no markup in its texts, and ends on the install line and the Technology page", () => {
    for (const s of TOUR_STEPS) {
      expect(s.title, s.id).not.toMatch(/[<>]/);
      expect(s.text, s.id).not.toMatch(/[<>]/);
    }
    const end = endHtml();
    expect(end).toContain(oneShotCommand("opencode"));
    expect(end).toContain('href="/technology"');
    expect(end).not.toMatch(/style=|<script|href="https?:|npm/);
  });
});
