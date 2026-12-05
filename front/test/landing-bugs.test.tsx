// Les bugs visuels de l'accueil (6/12, lane landing2) que les tests côté serveur atteignent : le bouton « Back to the
// top » (un vrai bouton, le focus au titre, doux seulement sans mouvement réduit) et les boutons de la rangée de reçus
// (jamais un bouton qui ne fait rien : éteints au bout, absents sans débordement).
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BackToTop, goToTop, type TopEnv } from "@/components/BackToTop";
import { Receipts, rowEnds } from "@/components/Receipts";

const env = (o: Partial<TopEnv> = {}) => {
  const calls: string[] = [];
  const e: TopEnv = {
    stepsEnabled: false, reduced: false,
    toPart: (p) => calls.push(`part:${p}`),
    scrollTop: (smooth) => calls.push(`top:${smooth ? "smooth" : "instant"}`),
    focusTarget: { focus: (f) => calls.push(`focus:${f?.preventScroll ? "no-scroll" : "scroll"}`) },
    ...o,
  };
  return { e, calls };
};

describe("Back to the top", () => {
  it("is a real button in the site's ink style, its arrow hidden from screen readers", () => {
    const html = renderToStaticMarkup(createElement(BackToTop, { onClick: () => {} }));
    expect(html).toMatch(/^<button [^>]*class="btn btn-ink btn-md to-top"/);
    expect(html).toMatch(/^<button [^>]*type="button"/);
    expect(html).toContain("Back to the top</button>");
    expect(html).toContain('<svg aria-hidden="true"');
  });
  it("moves the focus to the welcome title first, then takes the page's own step to the top", () => {
    const { e, calls } = env({ stepsEnabled: true });
    goToTop(e);
    expect(calls).toEqual(["focus:no-scroll", "part:welcome"]);
  });
  it("jumps at once under reduced motion, and scrolls smoothly only without it", () => {
    const reduced = env({ reduced: true });
    goToTop(reduced.e);
    expect(reduced.calls).toEqual(["focus:no-scroll", "top:instant"]);
    const free = env();
    goToTop(free.e);
    expect(free.calls).toEqual(["focus:no-scroll", "top:smooth"]);
  });
  it("still scrolls when the title cannot be found", () => {
    const { e, calls } = env({ focusTarget: null });
    goToTop(e);
    expect(calls).toEqual(["top:smooth"]);
  });
});

describe("the receipts row's buttons", () => {
  it("light Newer and Older only where the row can still move", () => {
    expect(rowEnds({ scrollLeft: 0, clientWidth: 1000, scrollWidth: 2400 })).toEqual({ overflow: true, newer: false, older: true });
    expect(rowEnds({ scrollLeft: 700, clientWidth: 1000, scrollWidth: 2400 })).toEqual({ overflow: true, newer: true, older: true });
    expect(rowEnds({ scrollLeft: 1400, clientWidth: 1000, scrollWidth: 2400 })).toEqual({ overflow: true, newer: true, older: false });
  });
  it("shows no buttons at all when every receipt fits", () => {
    expect(rowEnds({ scrollLeft: 0, clientWidth: 1400, scrollWidth: 1400 })).toEqual({ overflow: false, newer: false, older: false });
  });
  it("renders the row and its state in one block, with no button before the row is measured", () => {
    const html = renderToStaticMarkup(createElement(Receipts));
    expect(html).toMatch(/^<div class="receipts-block">/);
    expect(html).toContain('id="receipts-row"');
    expect(html).not.toContain("rc-nav");
  });
});
