// L'avance seule des schémas (Florent, 6/12) avec les flèches de #142 : le premier Back, Next, ← ou → prend la main
// (plus d'avance seule de la visite) et Back recule alors d'un pas ; le compteur suit aussi les pas joués seuls ;
// l'indice dit que le schéma avance seul tant qu'il le fait, puis se tait. La fin de la page : une seule règle.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AUTO_MS, keepStop, slideControl, slideHint } from "@/lib/slides";
import { SlideArrows } from "@/components/SlideArrows";

const FRONT = join(import.meta.dirname, "..");
const read = (f: string) => readFileSync(join(FRONT, f), "utf8");

describe("the schemas' autoplay with the arrows", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    vi.stubGlobal("document", { hidden: false });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  // la scène : ce qui joue un pas pose le pas montré (comme show() dans DemoScene et HederaScene)
  const scene = (count: number) => {
    const shown: string[] = [];
    const c = slideControl(count);
    c.bind((i, byReader) => { shown.push(`${i}${byReader ? "!" : ""}`); c.set(i); });
    const html = () => renderToStaticMarkup(createElement(SlideArrows, { label: "The fix", control: c }));
    return { c, shown, html };
  };

  it("stops playing by itself at the first Next, and Back then goes back one step; the counter follows the steps", () => {
    const { c, shown, html } = scene(9);
    c.set(0); c.autoplay(true); // le schéma arrive à l'écran
    expect(html()).toContain("Plays by itself");
    vi.advanceTimersByTime(AUTO_MS - 1); expect(c.step).toBe(0);
    vi.advanceTimersByTime(1); expect(c.step).toBe(1);
    vi.advanceTimersByTime(AUTO_MS); expect(c.step).toBe(2);
    expect(html()).toContain(">3 / 9</span>");
    expect(html()).toContain("Plays by itself");
    expect(c.move(1)).toBe(true); // Next : le visiteur prend la main
    expect(c.step).toBe(3);
    expect(c.view()).toMatchObject({ moved: true, auto: false });
    expect(html()).toMatch(/<p class="slide-hint" hidden="">/);
    vi.advanceTimersByTime(AUTO_MS * 5); expect(c.step).toBe(3);
    expect(c.move(-1)).toBe(true); // Back
    expect(c.step).toBe(2);
    expect(html()).toContain(">3 / 9</span>");
    // quitter la partie puis y revenir : plus d'avance seule de la visite
    c.autoplay(false); c.autoplay(true);
    vi.advanceTimersByTime(AUTO_MS * 5); expect(c.step).toBe(2);
    // les pas joués seuls ne sont pas « du lecteur » (pas de son de pas)
    expect(shown).toEqual(["1", "2", "3!", "2!"]);
  });

  it("a first Back (even off at the first step) or a first ← also takes over; leaving the part pauses, coming back resumes", () => {
    const a = scene(9);
    a.c.set(0); a.c.autoplay(true);
    expect(a.c.move(-1)).toBe(false); // Back éteint au premier pas : rien ne bouge, mais le schéma n'avance plus seul
    vi.advanceTimersByTime(AUTO_MS * 3); expect(a.c.step).toBe(0);
    const b = scene(11);
    b.c.set(0); b.c.autoplay(true);
    vi.advanceTimersByTime(AUTO_MS * 2); expect(b.c.step).toBe(2);
    b.c.autoplay(false); // la page quitte la partie
    vi.advanceTimersByTime(AUTO_MS * 3); expect(b.c.step).toBe(2);
    b.c.autoplay(true); // elle y revient
    vi.advanceTimersByTime(AUTO_MS); expect(b.c.step).toBe(3);
    expect(b.c.key({ key: "ArrowLeft" })).toBe(true); expect(b.c.step).toBe(2);
    vi.advanceTimersByTime(AUTO_MS * 3); expect(b.c.step).toBe(2);
    // jusqu'au dernier pas seul, puis plus rien
    const d = scene(4);
    d.c.set(0); d.c.autoplay(true);
    vi.advanceTimersByTime(AUTO_MS * 10); expect(d.c.step).toBe(3);
    expect(d.html()).toMatch(/<p class="slide-hint" hidden="">/);
  });

  it("the hint: plays by itself while it does, the keys when it waits, nothing at the last step or once taken over", () => {
    expect(slideHint({ step: 0, count: 9, moved: false, auto: true })).toBe("auto");
    expect(slideHint({ step: 4, count: 9, moved: false })).toBe("keys");
    expect(slideHint({ step: 8, count: 9, moved: false, auto: true })).toBeNull();
    expect(slideHint({ step: 4, count: 9, moved: true, auto: false })).toBeNull();
    expect(slideHint({ step: -1, count: 9, moved: false, auto: true })).toBeNull();
  });

  it("only the scenes' stepper starts it, after their reduced-motion return (no autoplay without motion)", () => {
    for (const f of ["src/components/DemoScene.tsx", "src/components/HederaScene.tsx"]) {
      const src = read(f);
      const still = f.includes("Demo") ? src.indexOf("if (reduced) {") : src.indexOf("if (still) {");
      expect(still, f).toBeGreaterThan(0);
      expect(src.indexOf("arrows.autoplay(true)"), f).toBeGreaterThan(still);
    }
  });
});

describe("the end of the landing: one rule (#142's F1 with Florent's short note)", () => {
  // mesures du 6/12 sur la construction fusionnée (navigateur sans tête) : le haut de la partie, le bloc du titre, de la
  // bande et de sa note sans son retrait du bas, la navigation
  it("stops on the part's top (Sealy whole, then the title, the band and its note below the nav), then the footer", () => {
    const cases = [
      { size: "1280x720", H: 720, nav: 76, top: 11664, block: [12024, 12345] },
      { size: "1366x768", H: 768, nav: 76, top: 12442, block: [12802, 13131] },
      { size: "1440x900", H: 900, nav: 76, top: 14580, block: [14994, 15332] },
      { size: "390x844", H: 844, nav: 60, top: 11585, block: [12010, 12336] },
    ];
    for (const c of cases) {
      const y = keepStop(c.top, c.block[0], c.block[1], c.H, c.nav);
      expect(y, c.size).toBe(c.top);
      expect(c.block[0] - y, `${c.size}: the title under the nav`).toBeGreaterThanOrEqual(c.nav);
      expect(y + c.H - c.block[1], `${c.size}: the note cut at the bottom`).toBeGreaterThanOrEqual(0);
    }
  });

  it("is said once: the end keeps its block (no declared stops), counted without its bottom padding, with the short note", () => {
    const sec = read("src/sections/Sections.tsx"), steps = read("src/lib/steps.ts");
    expect(sec).toMatch(/id="end"[^>]*data-flow="keep"/);
    expect(sec).not.toMatch(/id="end"[^>]*data-stops=/);
    expect(sec).toContain('<CommandBand className="end-command calm" shortNote />');
    expect(steps).toContain("r.bottom - pad + window.scrollY");
    expect(steps).not.toContain("declared");
  });
});
