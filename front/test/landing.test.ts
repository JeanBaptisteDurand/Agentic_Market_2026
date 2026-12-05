// L'accueil, retours des testeurs du 5/12 (6/12) : les schémas « The fix » et « Built for Hedera » se parcourent avec
// leurs flèches (boutons, ← et →) et la page ne s'y arrête qu'une fois ; les pas de la page sont plus courts ; la bulle
// de Sealy s'écrit plus vite et reste quand il dort ; les pas de « Built for Hedera » ne prennent plus les styles des
// titres de la page. Hors navigateur : les règles pures, le balisage des flèches et les sources.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { arrowsState, clampStep, stepDuration, stepForKey } from "@/lib/slides";
import { bubbleShown, typedCount, TYPE_CPS } from "@/lib/bubble";
import { SlideArrows } from "@/components/SlideArrows";

const FRONT = join(import.meta.dirname, "..");
const read = (f: string) => readFileSync(join(FRONT, f), "utf8");

describe("the schema arrows", () => {
  it("step forward and back with → and ←, and stop at both ends", () => {
    expect(stepForKey("ArrowRight", 0, 9)).toBe(1);
    expect(stepForKey("ArrowLeft", 3, 9)).toBe(2);
    expect(stepForKey("ArrowLeft", 0, 9)).toBeNull();
    expect(stepForKey("ArrowRight", 8, 9)).toBeNull();
    // les autres touches restent à la page (↑ ↓ Page Espace font avancer la page, pas le schéma)
    for (const k of ["ArrowUp", "ArrowDown", "PageDown", " ", "Home", "End", "Enter"]) expect(stepForKey(k, 4, 9), k).toBeNull();
  });

  it("clamp a step to the schema, and switch off Back at the first step and Next at the last", () => {
    expect(clampStep(-1, 11)).toBe(0);
    expect(clampStep(11, 11)).toBe(10);
    expect(arrowsState(0, 9)).toEqual({ prev: false, next: true });
    expect(arrowsState(4, 9)).toEqual({ prev: true, next: true });
    expect(arrowsState(8, 9)).toEqual({ prev: true, next: false });
  });

  it("are two real buttons, named for screen readers, Back off until the first step is passed", () => {
    const html = renderToStaticMarkup(createElement(SlideArrows, { label: "The fix", onPrev: () => {}, onNext: () => {} }));
    expect(html).toContain('role="group" aria-label="The fix, step by step"');
    expect(html).toMatch(/<button type="button" class="slide-arrow" data-dir="prev" aria-label="Previous step" disabled="">/);
    expect(html).toMatch(/<button type="button" class="slide-arrow" data-dir="next" aria-label="Next step">/);
  });

  it("are on both schemas, which the page now passes in one stop each (no long pin)", () => {
    const demo = read("src/components/DemoScene.tsx"), hedera = read("src/components/HederaScene.tsx"), css = read("src/styles/scene.css");
    expect(demo).toContain('<SlideArrows label="The fix"');
    expect(hedera).toContain('<SlideArrows label="Built for Hedera"');
    // la démo : ses quatre moments, puis un seul arrêt sur le schéma (14 avant) ; Built for Hedera : un seul (11 avant)
    expect(demo).toContain("data-stops={[0, P_PICK, P_EVIL, P_SORRY, FIX_STOP]");
    expect(hedera).toContain('data-stops="0"');
    expect(css).toMatch(/\.c-demo \{ min-height: 300svh; \}/);
    expect(css).toMatch(/\.c-hedera \{ min-height: 200svh; \}/);
    expect(css).not.toMatch(/c-demo \{[^}]*(1100|1020|820|760)svh/);
    expect(css).not.toMatch(/c-hedera \{[^}]*(1000|900)svh/);
  });
});

describe("the page's pace", () => {
  it("moves from one stop to the next in 0.45 to 0.8 s (0.75 to 1.25 s before)", () => {
    expect(stepDuration(0)).toBe(0.45);
    expect(stepDuration(768)).toBeLessThan(0.55);
    expect(stepDuration(20_000)).toBe(0.8);
  });
});

describe("Sealy's bubble", () => {
  it("stays while Sealy sleeps, until the next one replaces it; it hides only in a dive or without text", () => {
    expect(bubbleShown({ dive: 0, text: "Don't take my word. Check the chain.", sleeping: true })).toBe(true);
    expect(bubbleShown({ dive: 0, text: "Hi.", sleeping: false })).toBe(true);
    expect(bubbleShown({ dive: 0.5, text: "Hi.", sleeping: false })).toBe(false);
    expect(bubbleShown({ dive: 0, text: "", sleeping: true })).toBe(false);
  });

  it("types clearly faster: 90 letters a second (36 before), all at once on a click or a key", () => {
    expect(TYPE_CPS).toBeGreaterThanOrEqual(2 * 36);
    const line = "Your skill's code goes into a server with an Intel TDX chip. Not onto your laptop.";
    expect(typedCount(1000, line.length, false)).toBe(line.length); // 83 letters in under a second
    expect(typedCount(500, line.length, false)).toBe(45);
    expect(typedCount(0, line.length, true)).toBe(line.length);
    expect(typedCount(-5, 10, false)).toBe(0);
  });
});

describe("Built for Hedera's labels", () => {
  it("never take the page's heading styles: its step groups are not named h1, h2 (the .h1 and .h2 title classes)", () => {
    const hedera = read("src/components/HederaScene.tsx");
    expect(hedera).not.toMatch(/className="[^"]*\bh\d+\b[^"]*"/);
    expect(hedera).not.toMatch(/q\(`\.h\$\{/);
    expect(hedera.match(/className="hk hs\d+"/g)?.length).toBeGreaterThanOrEqual(11);
  });
});
