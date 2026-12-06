// Un geste = un pas, sur tous les ordinateurs (6/12, JB : « le scroll doit faire les étapes, comme Next » ; « sur
// certains ordinateurs un seul scroll saute The fix d'un coup »). Le lecteur de gestes (src/lib/gesture.ts) sur des
// suites d'événements comme celles des vrais appareils, rejouées dans le temps avec le verrou du pas ; les deux bouts
// d'un schéma ; les touches ; le glissement. Le navigateur (molette réelle et événements synthétiques) est dans le journal.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endDelay, gestureReader, GESTURE, isNotch, pageKeyDir, routeStep, SCHEMA_HOLD, swipeReader, wheelPixels, type StepHolder } from "@/lib/gesture";
import { slideControl } from "@/lib/slides";

const FRONT = join(import.meta.dirname, "..");
const read = (f: string) => readFileSync(join(FRONT, f), "utf8");

type Ev = { t: number; deltaY: number; deltaMode?: number; wheelDeltaY?: number };
/** Rejoue des événements de molette comme la page (src/lib/steps.ts) : la fin du geste est lue gap + 10 ms après son
 *  dernier événement, sauf pendant une page bloquée (`stalls` : la lecture, en retard, attend alors un nouveau gap) ;
 *  chaque pas tient le verrou `holdMs` (un pas de schéma : SCHEMA_HOLD ; un pas de la page : 0,45 à 0,8 s plus 60 ms).
 *  Rend les pas joués (1 suivant, −1 précédent) avec leur instant. */
function replay(evs: Ev[], holdMs = SCHEMA_HOLD * 1000, H = 900, stalls: [number, number][] = []) {
  const r = gestureReader();
  const out: { t: number; d: number }[] = [];
  let busyUntil = -Infinity;
  let last: number | null = null;
  const take = (t: number, d: number) => { out.push({ t, d }); busyUntil = t + holdMs; };
  const endAt = (te: number) => { const d = r.end(te, te < busyUntil); if (d) take(te, d); };
  /** quand la lecture de fin a vraiment lieu : à l'heure, ou un gap après la fin d'une page bloquée qui la recouvre */
  const endTime = (due: number) => { const s = stalls.find(([a, b]) => due > a && due < b); return s ? s[1] + GESTURE.gap : due; };
  for (const e of evs) {
    if (last !== null && e.t >= endTime(last + GESTURE.gap + 10)) endAt(endTime(last + GESTURE.gap + 10));
    const mode = e.deltaMode ?? 0;
    const d = r.wheel({ px: wheelPixels(e.deltaY, mode, H), t: e.t, notch: isNotch(e.deltaY, mode, e.wheelDeltaY) }, e.t < busyUntil);
    if (d) take(e.t, d);
    last = e.t;
  }
  if (last !== null) endAt(endTime(last + GESTURE.gap + 10));
  return out;
}
const dirs = (evs: Ev[], holdMs?: number) => replay(evs, holdMs).map((s) => s.d);

// les appareils (valeurs de leurs pilotes et navigateurs)
/** un cran de molette sous Windows (Chrome, Edge) : deltaY 100, wheelDeltaY −120 */
const notch = (t: number, dir = 1): Ev => ({ t, deltaY: 100 * dir, wheelDeltaY: -120 * dir });
/** un glissement de deux doigts sur un trackpad de Mac : 40 événements de 2 à 15 px en 600 ms (wheelDeltaY = −3 ×
 *  deltaY, la marque d'un trackpad), puis 1,2 s de traîne d'inertie aux deltas décroissants, un événement par image */
function macSwipe(t0: number, dir = 1): Ev[] {
  const evs: Ev[] = [];
  for (let i = 0; i < 40; i++) {
    const dy = Math.round(2 + 13 * Math.sin((Math.PI * i) / 39)) * dir;
    evs.push({ t: t0 + i * 15, deltaY: dy, wheelDeltaY: -3 * dy });
  }
  const tail0 = t0 + 600;
  for (let j = 0; j * 16 <= 1200; j++) {
    const dy = Math.max(1, Math.round(15 * Math.exp(-j / 18))) * dir;
    evs.push({ t: tail0 + j * 16, deltaY: dy, wheelDeltaY: -3 * dy });
  }
  return evs;
}
/** un pavé tactile de précision de Windows : deltaY de 4 à 30 toutes les 10 ms, puis une traîne décroissante */
function winTouchpad(t0: number): Ev[] {
  const vals = [4, 8, 14, 22, 30, 30, 26, 22, 18, 14, 10, 8, 6, 4];
  const evs: Ev[] = vals.map((v, i) => ({ t: t0 + i * 10, deltaY: v, wheelDeltaY: -Math.round(v * 1.2) }));
  for (let j = 0; j < 50; j++) evs.push({ t: t0 + 140 + j * 16, deltaY: Math.max(1, Math.round(6 * Math.exp(-j / 15))), wheelDeltaY: -4 });
  return evs;
}

describe("the gesture reader: one gesture, one step, whatever the device", () => {
  it("normalizes lines and pages to pixels, and reads a notch from the browser's own marks", () => {
    expect(wheelPixels(3, 1, 900)).toBe(48); // Firefox : 3 lignes
    expect(wheelPixels(1, 2, 768)).toBe(768); // une page
    expect(wheelPixels(-100, 0, 900)).toBe(-100);
    expect(isNotch(100, 0, -120)).toBe(true); // Windows, Chrome
    expect(isNotch(4.000244140625, 0, -120)).toBe(true); // un cran lent d'une souris de Mac, Chrome
    expect(isNotch(3, 1)).toBe(true); // Firefox, lignes
    expect(isNotch(12, 0, -36)).toBe(false); // trackpad de Mac : 3 × deltaY
    expect(isNotch(40, 0, -120)).toBe(false); // trackpad de Mac aussi (40 px passe le seuil de toute façon)
    expect(isNotch(14, 0, -17)).toBe(false); // pavé tactile de Windows
    expect(isNotch(5, 0)).toBe(false);
  });

  it("one mouse notch (deltaY 100) is one step down; up is one step back", () => {
    expect(dirs([notch(0)])).toEqual([1]);
    expect(dirs([notch(0, -1)])).toEqual([-1]);
  });

  it("three fast notches 60 ms apart are one gesture, so one step (a flick of the wheel)", () => {
    expect(dirs([notch(0), notch(60), notch(120)])).toEqual([1]);
  });

  it("two notches 400 ms apart are two gestures: two steps on a schema; on a page stop the second waits for the page's move, as before", () => {
    expect(dirs([notch(0), notch(400)])).toEqual([1, 1]);
    expect(dirs([notch(0), notch(400)], 860)).toEqual([1]); // un pas de la page (0,8 s + 60 ms) tient encore
    expect(dirs([notch(0), notch(1000)], 860)).toEqual([1, 1]);
  });

  it("a Mac trackpad swipe (40 events of 2 to 15 px over 600 ms, then a 1.2 s inertia tail) is exactly one step, even after the page's move ends", () => {
    const s = macSwipe(0);
    expect(s.length).toBeGreaterThan(110);
    expect(Math.max(...s.map((e) => e.deltaY))).toBe(15);
    expect(dirs(s)).toEqual([1]);
    expect(dirs(s, 560)).toEqual([1]); // la traîne dure plus que le pas de la page : elle ne joue plus un 2e arrêt
    expect(replay(s)[0]!.t).toBeLessThan(100); // le pas part tôt, dès 30 px
    // un deuxième glissement, après la fin du premier, est un deuxième pas ; vers le haut, un pas en arrière
    const end = s[s.length - 1]!.t;
    expect(dirs([...s, ...macSwipe(end + 400)])).toEqual([1, 1]);
    expect(dirs(macSwipe(0, -1))).toEqual([-1]);
  });

  it("a Windows precision touchpad (deltaY 4 to 30, then its own inertia) is one step", () => {
    expect(dirs(winTouchpad(0))).toEqual([1]);
    expect(dirs(winTouchpad(0), 560)).toEqual([1]);
  });

  it("Firefox's line mode (deltaMode 1, deltaY 3) is one step per notch gesture", () => {
    expect(dirs([{ t: 0, deltaY: 3, deltaMode: 1 }])).toEqual([1]);
    expect(dirs([{ t: 0, deltaY: 3, deltaMode: 1 }, { t: 50, deltaY: 3, deltaMode: 1 }, { t: 100, deltaY: 3, deltaMode: 1 }])).toEqual([1]);
    expect(dirs([{ t: 0, deltaY: -3, deltaMode: 1 }, { t: 500, deltaY: -3, deltaMode: 1 }])).toEqual([-1, -1]);
  });

  it("a high-resolution wheel (120 per notch, in one event or in several) is one step per notch", () => {
    expect(dirs([{ t: 0, deltaY: 120, wheelDeltaY: -120 }])).toEqual([1]);
    const split = Array.from({ length: 8 }, (_, k) => ({ t: k * 5, deltaY: 15, wheelDeltaY: -18 }));
    expect(dirs(split)).toEqual([1]);
    const twoNotches = [...split, ...split.map((e) => ({ ...e, t: e.t + 450 }))];
    expect(dirs(twoNotches)).toEqual([1, 1]);
  });

  it("a slow notch of a Mac mouse (4 px) steps too: at once when the browser marks it, at the gesture's end when it does not (Safari)", () => {
    expect(replay([{ t: 0, deltaY: 4.000244140625, wheelDeltaY: -120 }])).toEqual([{ t: 0, d: 1 }]);
    expect(replay([{ t: 0, deltaY: 4.000244140625, wheelDeltaY: -12 }])).toEqual([{ t: GESTURE.gap + 10, d: 1 }]);
  });

  it("a graze of the trackpad (a few pixels) is no step", () => {
    expect(dirs([{ t: 0, deltaY: 1 }, { t: 16, deltaY: 1 }, { t: 32, deltaY: 1 }])).toEqual([]);
    expect(dirs(Array.from({ length: 8 }, (_, k) => ({ t: k * 16, deltaY: 2, wheelDeltaY: -6 })))).toEqual([]);
  });

  it("a gesture that starts while the previous step still plays is dropped, whole (its tail too)", () => {
    const r = gestureReader();
    expect(r.wheel({ px: 100, t: 0 }, true)).toBe(0);
    expect(r.wheel({ px: 100, t: 100 }, false)).toBe(0); // même geste
    expect(r.open).toBe(true);
    expect(r.end(200, false)).toBe(0); // trop tôt : 100 ms seulement
    expect(r.open).toBe(true);
    expect(r.end(300, false)).toBe(0);
    expect(r.open).toBe(false);
    expect(r.wheel({ px: 100, t: 400 }, false)).toBe(1); // nouveau geste
  });

  // 6/12, vu dans le navigateur sans tête à 1366 px : une image longue de 221 ms au milieu d'un glissement. Chrome retient
  // les événements d'une page bloquée et les rend fusionnés, à l'heure du dernier : un trou de plus de 160 ms dans la
  // traîne, qui jouait un deuxième pas. Le geste ne finit que quand sa fin est lue à l'heure, la page libre.
  it("a stalled page in the middle of a swipe (events held 250 ms, then handed over at once) is still one step", () => {
    const s = macSwipe(0);
    // les événements de 900 à 1150 ms sont retenus, puis rendus en un seul, fusionné, à 1150 ms
    const held = s.filter((e) => e.t > 900 && e.t <= 1150);
    const merged: Ev = { t: 1150, deltaY: held.reduce((a, e) => a + e.deltaY, 0) };
    const stalled = [...s.filter((e) => e.t <= 900), merged, ...s.filter((e) => e.t > 1150)];
    expect(merged.deltaY).toBeGreaterThan(GESTURE.threshold);
    expect(replay(stalled, SCHEMA_HOLD * 1000, 900, [[900, 1150]]).map((x) => x.d)).toEqual([1]);
    // sans la règle (une fin lue pendant la page bloquée), le paquet rendu jouait un deuxième pas
    const naive = gestureReader();
    let steps = 0, lastT = -Infinity;
    for (const e of stalled) {
      if (e.t - lastT > GESTURE.gap) naive.end(e.t - 1, false);
      if (naive.wheel({ px: e.deltaY, t: e.t }, false)) steps++;
      lastT = e.t;
    }
    expect(steps).toBe(2);
  });

  it("the end is read on time; late (a blocked page), it waits for another quiet gap; after 1 s of silence, it ends anyway", () => {
    expect(endDelay(1170, 1170, 1000)).toBeNull();
    expect(endDelay(1210, 1170, 1000)).toBeNull(); // 40 ms de retard : une image chargée, pas un blocage
    expect(endDelay(1400, 1170, 1000)).toBe(GESTURE.gap);
    expect(endDelay(2100, 1170, 1000)).toBeNull();
  });
});

describe("on a schema's stop, a gesture is Next or Back, and the page moves on at the two ends", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    vi.stubGlobal("document", { hidden: false });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  const schema = (count: number) => {
    const shown: string[] = [];
    const c = slideControl(count);
    c.bind((i, byReader) => { shown.push(`${i}${byReader ? "!" : ""}`); c.set(i); });
    let on = true;
    const h: StepHolder = { active: () => on && c.step >= 0, move: (d) => c.move(d) };
    return { c, h, shown, leave: () => { on = false; } };
  };

  it("step 1 then up leaves to the previous stop; down plays Next to step 9 of 9; then down leaves to the next stop", () => {
    const { c, h, shown } = schema(9);
    c.set(0);
    expect(routeStep(-1, [h])).toBe("page");
    expect(c.step).toBe(0);
    for (let k = 1; k < 9; k++) { expect(routeStep(1, [h])).toBe("schema"); expect(c.step).toBe(k); }
    expect(routeStep(1, [h])).toBe("page");
    expect(c.step).toBe(8);
    // en revenant d'en dessous : Back, pas à pas
    expect(routeStep(-1, [h])).toBe("schema");
    expect(c.step).toBe(7);
    // des pas du lecteur (le son du pas, comme Next)
    expect(shown.every((s) => s.endsWith("!"))).toBe(true);
  });

  it("the first gesture takes over from the autoplay, as Next does; off the schema, the page takes every gesture", () => {
    const { c, h, leave } = schema(11);
    c.set(0); c.autoplay(true);
    expect(c.view()).toMatchObject({ auto: true, moved: false });
    expect(routeStep(1, [h])).toBe("schema");
    expect(c.view()).toMatchObject({ auto: false, moved: true, step: 1 });
    leave();
    expect(routeStep(1, [h])).toBe("page");
    expect(c.step).toBe(1);
    expect(routeStep(1, [])).toBe("page");
    // un schéma pas encore arrivé (pas −1) ne prend rien
    const b = schema(9);
    expect(routeStep(1, [b.h])).toBe("page");
  });

  it("the keys: Space, PageDown and ↓ are Next; Shift+Space, PageUp and ↑ are Back; ← → stay the arrows'; Alt, Ctrl, Cmd stay the browser's", () => {
    for (const key of ["ArrowDown", "PageDown", " "]) expect(pageKeyDir({ key }), key).toBe(1);
    for (const key of ["ArrowUp", "PageUp"]) expect(pageKeyDir({ key }), key).toBe(-1);
    expect(pageKeyDir({ key: " ", shiftKey: true })).toBe(-1);
    expect(pageKeyDir({ key: "ArrowDown", shiftKey: true })).toBe(1);
    expect(pageKeyDir({ key: " " }, true)).toBe(0); // Espace sur un bouton ou un lien est à lui
    for (const m of ["altKey", "ctrlKey", "metaKey"]) expect(pageKeyDir({ key: "ArrowDown", [m]: true }), m).toBe(0);
    for (const key of ["ArrowLeft", "ArrowRight", "Enter", "Home", "End", "Tab"]) expect(pageKeyDir({ key }), key).toBe(0);
  });

  it("a swipe: one vertical swipe past 40 px is one step (finger up: Next), once per touch; two fingers, none", () => {
    const s = swipeReader();
    s.start(500);
    expect(s.move(480, false)).toBe(0); // 20 px
    expect(s.move(455, false)).toBe(1); // 45 px vers le haut
    expect(s.move(200, false)).toBe(0); // le même contact ne rejoue rien
    s.end();
    s.start(300);
    expect(s.move(345, false)).toBe(-1); // vers le bas : Back
    s.end();
    s.start(300);
    expect(s.move(200, true)).toBe(0); // le pas précédent joue encore : ce contact est perdu
    expect(s.move(100, false)).toBe(0);
    s.end();
    s.start(300); s.cancel();
    expect(s.move(100, false)).toBe(0);
    expect(GESTURE.swipe).toBe(40);
  });
});

describe("the page's wiring (sources)", () => {
  it("one reader for the wheel and touch, which prevents the native scroll; no GSAP Observer any more", () => {
    const src = read("src/lib/steps.ts");
    expect(src).not.toMatch(/Observer\.create|from "gsap\/Observer"/);
    expect(src).toContain('window.addEventListener("wheel", onWheel, { passive: false });');
    expect(src).toContain('window.addEventListener("touchmove", onTouchMove, { passive: false });');
    expect(src).toContain("if (e.ctrlKey || ignored(e)) return;"); // le zoom du navigateur reste à lui
    expect(src).toContain('routeStep(d, holders) === "schema"');
  });

  it("both schemas hand their Back and Next to the page's gestures while they hold the screen", () => {
    expect(read("src/components/DemoScene.tsx")).toContain("steps.hold({ active: () => fix >= 0 && st.isActive, move: (d) => arrows.move(d) })");
    expect(read("src/components/HederaScene.tsx")).toContain("steps.hold({ active: () => cur >= 0 && enter.isActive, move: (d) => arrows.move(d) })");
  });
});
