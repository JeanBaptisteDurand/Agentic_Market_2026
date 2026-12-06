// L'accueil, retours des testeurs du 5/12 (6/12) : les schémas « The fix » et « Built for Hedera » se parcourent avec
// leurs flèches (boutons, ← et →) et la page ne s'y arrête qu'une fois ; les pas de la page sont plus courts ; la bulle
// de Sealy s'écrit plus vite et reste quand il dort ; les pas de « Built for Hedera » ne prennent plus les styles des
// titres de la page. Hors navigateur : les règles pures, le balisage des flèches et les sources.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { arrowsState, clampStep, slideControl, stepDuration, stepForKey } from "@/lib/slides";
import { bubbleShown, typedCount, TYPE_CPS } from "@/lib/bubble";
import { bubbleFloor, SlideArrows } from "@/components/SlideArrows";

const FRONT = join(import.meta.dirname, "..");
const read = (f: string) => readFileSync(join(FRONT, f), "utf8");

describe("the schema arrows", () => {
  it("step forward and back with → and ←, and stop at both ends", () => {
    expect(stepForKey("ArrowRight", 0, 9)).toBe(1);
    expect(stepForKey("ArrowLeft", 3, 9)).toBe(2);
    expect(stepForKey("ArrowLeft", 0, 9)).toBeNull();
    expect(stepForKey("ArrowRight", 8, 9)).toBeNull();
    // les autres touches ne sont pas des flèches du schéma (↑ ↓ Page Espace passent par les pas de la page, qui les
    // donnent au schéma quand il tient l'écran : test/scroll-steps.test.ts)
    for (const k of ["ArrowUp", "ArrowDown", "PageDown", " ", "Home", "End", "Enter"]) expect(stepForKey(k, 4, 9), k).toBeNull();
  });

  it("clamp a step to the schema, and switch off Back at the first step and Next at the last", () => {
    expect(clampStep(-1, 11)).toBe(0);
    expect(clampStep(11, 11)).toBe(10);
    expect(arrowsState(0, 9)).toEqual({ prev: false, next: true });
    expect(arrowsState(4, 9)).toEqual({ prev: true, next: true });
    expect(arrowsState(8, 9)).toEqual({ prev: true, next: false });
  });

  it("are two real buttons, named for screen readers, off until the schema is on screen, Back off at the first step", () => {
    const c = slideControl(9);
    const html = () => renderToStaticMarkup(createElement(SlideArrows, { label: "The fix", control: c }));
    expect(html()).toContain('role="group" aria-label="The fix, step by step"');
    // avant l'arrivée : les deux éteintes, pas d'indice
    expect(html()).toMatch(/<button type="button" class="slide-arrow" data-dir="prev" aria-disabled="true">/);
    expect(html()).toMatch(/<button type="button" class="slide-arrow" data-dir="next" aria-disabled="true">/);
    expect(html()).toMatch(/<p class="slide-hint" hidden="">/);
    c.set(0);
    expect(html()).toMatch(/data-dir="prev" aria-disabled="true">/);
    expect(html()).toMatch(/data-dir="next" aria-disabled="false">/);
    // 6/12 (JB) : la molette et le glissement font aussi les pas
    expect(html()).toMatch(/<p class="slide-hint"><span class="hint-wide">Scroll, Next or the arrows to step<\/span>/);
    expect(html()).toContain('<span class="hint-narrow">Swipe or Next to step</span>');
    // au téléphone, la bulle de Sealy laisse libres les flèches, et l'indice tant qu'il se montre
    expect(bubbleFloor(c.view())).toBe(96);
    expect(bubbleFloor({ step: -1, count: 9, moved: false })).toBe(62);
    expect(bubbleFloor({ step: 3, count: 9, moved: true })).toBe(62);
    expect(html()).toContain(">1 / 9</span>");
  });

  // 6/12, JB et une testeuse : « Back ne fait rien ». Back était écrit `disabled` dans le JSX et rallumé à la main dans
  // le DOM ; React lit ses props et jetait chaque clic. Maintenant React rend l'état du contrôle : au pas 3, Back est
  // allumé pour React lui-même (pas d'attribut disabled dans son rendu), et ses clics vont au contrôle.
  it("Back after two Nexts goes back one step, and so does the left arrow key; React renders Back enabled there", () => {
    const shown: string[] = [];
    const c = slideControl(11);
    c.bind((i, byReader) => { shown.push(`${i}${byReader ? "!" : ""}`); c.set(i); });
    expect(c.move(1)).toBe(false); // avant l'arrivée du schéma, rien
    c.set(0); // le schéma arrive
    expect(c.move(1)).toBe(true);
    expect(c.move(1)).toBe(true);
    expect(c.step).toBe(2);
    const html = renderToStaticMarkup(createElement(SlideArrows, { label: "Built for Hedera", control: c }));
    expect(html).toMatch(/data-dir="prev" aria-disabled="false">/);
    expect(html).toContain(">3 / 11</span>");
    expect(html).toMatch(/<p class="slide-hint" hidden="">/); // le lecteur a avancé : l'indice se tait
    expect(c.move(-1)).toBe(true);
    expect(c.step).toBe(1);
    // RL-3 : avec un modificateur, la touche reste au navigateur (Alt+← est son « précédent »)
    for (const m of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) expect(c.key({ key: "ArrowLeft", [m]: true }), m).toBe(false);
    expect(c.step).toBe(1);
    expect(c.key({ key: "ArrowLeft" })).toBe(true);
    expect(c.step).toBe(0);
    expect(c.key("ArrowLeft")).toBe(false);
    expect(c.move(-1)).toBe(false);
    expect(shown).toEqual(["1!", "2!", "1!", "0!"]);
    // au dernier pas, Next s'éteint
    for (let k = 0; k < 20; k++) c.key("ArrowRight");
    expect(c.step).toBe(10);
    expect(renderToStaticMarkup(createElement(SlideArrows, { label: "x", control: c }))).toMatch(/data-dir="next" aria-disabled="true">/);
    // la scène démontée : plus rien ne joue
    c.bind(null);
    expect(c.move(-1)).toBe(false);
  });

  it("the buttons carry no hard-coded disabled in their source (React would drop their clicks)", () => {
    const src = read("src/components/SlideArrows.tsx");
    // éteintes par aria-disabled (RL-2 : le focus du clavier reste sur la flèche), jamais par l'attribut disabled ; leur
    // nom est leur texte visible (RL-6)
    for (const m of src.matchAll(/<button[^>]*>/g)) {
      expect(m[0], m[0]).toMatch(/aria-disabled=\{/);
      expect(m[0], m[0]).not.toMatch(/\sdisabled[=\s>]|aria-label=/);
    }
    expect(read("src/components/DemoScene.tsx")).not.toContain("setArrows");
    expect(read("src/components/HederaScene.tsx")).not.toContain("setArrows");
  });

  it("are on both schemas, which the page now passes in one stop each (no long pin)", () => {
    const demo = read("src/components/DemoScene.tsx"), hedera = read("src/components/HederaScene.tsx"), css = read("src/styles/scene.css");
    expect(demo).toContain('<SlideArrows label="The fix" control={arrows} />');
    expect(hedera).toContain('<SlideArrows label="Built for Hedera" control={arrows} />');
    // la démo : ses six moments (6/12 : l'inférence en rouge, puis la compétence en rouge), puis un seul arrêt sur le
    // schéma ; Built for Hedera : un seul (11 avant)
    expect(demo).toContain("data-stops={[0, P_PICK, P_EVIL, P_PICK2, P_EVIL2, P_SORRY, FIX_STOP]");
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
