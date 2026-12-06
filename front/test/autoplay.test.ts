// Les schémas « The fix » et « Built for Hedera » avancent seuls tant que le visiteur ne touche pas aux flèches (6/12) :
// un pas toutes les AUTO_MS, arrêt au dernier pas, à la première flèche et en quittant la partie.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autoAdvance, AUTO_MS } from "@/lib/slides";

describe("the schemas' autoplay", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    vi.stubGlobal("document", { hidden: false });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  const run = (count: number) => {
    let i = 0;
    const a = autoAdvance(() => { if (i >= count - 1) return false; i++; return i < count - 1; });
    return { a, at: () => i };
  };

  it("steps once every AUTO_MS and stops at the last step", () => {
    const { a, at } = run(3);
    a.start();
    vi.advanceTimersByTime(AUTO_MS - 1); expect(at()).toBe(0);
    vi.advanceTimersByTime(1); expect(at()).toBe(1);
    vi.advanceTimersByTime(AUTO_MS * 5); expect(at()).toBe(2);
  });

  it("never steps again once the visitor took the arrows", () => {
    const { a, at } = run(9);
    a.start();
    vi.advanceTimersByTime(AUTO_MS); expect(at()).toBe(1);
    a.touch(); a.start();
    vi.advanceTimersByTime(AUTO_MS * 5); expect(at()).toBe(1);
  });

  it("pauses when the page leaves the part, and waits while the tab is hidden", () => {
    const { a, at } = run(9);
    a.start(); a.stop();
    vi.advanceTimersByTime(AUTO_MS * 3); expect(at()).toBe(0);
    (globalThis.document as { hidden: boolean }).hidden = true;
    a.start();
    vi.advanceTimersByTime(AUTO_MS * 3); expect(at()).toBe(0);
    (globalThis.document as { hidden: boolean }).hidden = false;
    vi.advanceTimersByTime(AUTO_MS); expect(at()).toBe(1);
  });
});
