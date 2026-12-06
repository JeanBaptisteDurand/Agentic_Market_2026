// Les retours de la nuit du 6/12 sur l'accueil et le Chat (lane sitefix) : les arrêts de la fin (F1), le pas après la
// barre de défilement (F3), les arrêts presque vides (F4), la bulle « Sorry » qui débordait (F2), « you confirm » (F6),
// la ride sous « Scroll to continue » (F7) ; zod sans eval (chat-6), le reçu du lancement piégé (chat-7), l'en-tête du
// Chat au téléphone (chat-9). Règles pures et sources, hors navigateur ; le navigateur est dans le journal.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { keepStop, mergeStops, stepLock, stopAbove } from "@/lib/slides";
import { hushed } from "@/lib/bubble";
import { parseDemoRun } from "@/data/indexer";

const FRONT = join(import.meta.dirname, "..");
const read = (f: string) => readFileSync(join(FRONT, f), "utf8");

describe("the end of the landing (F1)", () => {
  // mesures du 6/12 (navigateur sans tête) : la fin, le bloc du titre et de la commande, la navigation de 76 px
  it("stops once with the title and the install band whole below the nav, at every desktop size and on a phone", () => {
    const cases = [
      { H: 900, top: 14580, water: [14994, 15526] },
      { H: 720, top: 11664, water: [12024, 12513] },
      { H: 1080, top: 17496, water: [17993, 18618] },
      { H: 844, top: 11585, water: [12010, 12544], nav: 60 },
    ];
    for (const c of cases) {
      const nav = c.nav ?? 76;
      const y = keepStop(c.top, c.water[0], c.water[1], c.H, nav);
      expect(y, `${c.H}`).toBeGreaterThanOrEqual(c.top);
      expect(c.water[0] - y, `${c.H}: the title under the nav`).toBeGreaterThanOrEqual(nav);
      expect(y + c.H - c.water[1], `${c.H}: the band cut at the bottom`).toBeGreaterThanOrEqual(0);
    }
  });

  it("the end chapter says what to show, instead of a stop every 80 % of a screen", () => {
    const src = read("src/sections/Sections.tsx");
    expect(src).toMatch(/id="end"[^>]*data-flow="keep"/);
    expect(src).toContain('<div className="end-water" data-stop-keep>');
    expect(read("src/lib/steps.ts")).toContain('ch.dataset.flow === "keep"');
  });
});

describe("the page's stops (F3, F4)", () => {
  it("after the scroll bar or an anchor, the next step starts from the stop at or above, so nothing is skipped", () => {
    const stops = [{ y: 0 }, { y: 4050 }, { y: 6336 }, { y: 8316 }];
    expect(stopAbove(stops, 5482)).toBe(1); // entre Hedera et private-ai : le pas suivant est private-ai (2)
    expect(stopAbove(stops, 6334)).toBe(2);
    expect(stopAbove(stops, 0)).toBe(0);
    expect(stopAbove(stops, 99999)).toBe(3);
    expect(read("src/lib/steps.ts")).toContain("index - 1)"); // « précédent » : celui du dessus quand on est entre deux
  });

  it("two stops of the same part closer than 10 % of the screen make one, the lower; other parts keep theirs", () => {
    const H = 720;
    const out = mergeStops([{ y: 0, part: "a" }, { y: 9432, part: "live" }, { y: 9471, part: "live" }, { y: 9500, part: "b" }, { y: 9502, part: "b" }], H);
    expect(out).toEqual([{ y: 0, part: "a" }, { y: 9471, part: "live" }, { y: 9500, part: "b" }]);
    const phone = mergeStops([{ y: 8853, part: "open-market" }, { y: 8865, part: "open-market" }], 844);
    expect(phone).toEqual([{ y: 8865, part: "open-market" }]);
  });
});

describe("the demo's bubble and the schemas (F2, F6, F7)", () => {
  it("the demo's Sorry and Gotcha lines are hushed on the schema, never another line", () => {
    expect(hushed({ text: "Sorry.", until: 1 }, ["Sorry.", "Gotcha."])).toBeNull();
    expect(hushed({ text: "Hi", until: 1 }, ["Sorry."])).toEqual({ text: "Hi", until: 1 });
    expect(hushed(null, ["Sorry."])).toBeNull();
    expect(read("src/components/DemoScene.tsx")).toContain("if (i >= -1) sealHush(SAY.sorry, SAY.evil);");
  });

  it("'you confirm' fits in its box (eleven mono characters are about 99 px)", () => {
    const m = /<rect x="(\d+)" y="184" width="(\d+)"[^>]*\/><path d="M\d+ 208[^"]*"[^>]*\/><text x="(\d+)" y="213" className="tiny start">you confirm<\/text>/.exec(read("src/components/HederaScene.tsx"));
    expect(m).not.toBeNull();
    const [, x, w, tx] = m!.map(Number);
    expect(tx + 99 + 8).toBeLessThanOrEqual(x + w);
  });

  it("the cursor ripple also spares text that lets the pointer through ('Scroll to continue', the bubble)", () => {
    const src = read("src/components/Water.ts");
    expect(src).toContain('const PASS_THROUGH = ".continue, .bubble";');
    expect(src.match(/overTextAt\(e\.target, e\.clientX, e\.clientY\)/g)?.length).toBe(2);
  });
});

describe("the Chat items given to this lane (chat-6, chat-7, chat-9)", () => {
  it("zod is jitless before any module reads with it: the first import of the page", () => {
    const first = /^import [^\n]+$/m.exec(read("src/main.tsx"));
    expect(first?.[0]).toBe('import "@/ai/zodJitless";');
  });

  it("the trapped run keeps the receipt the runner checked, and the Chat prints it", () => {
    const h = `0x${"4b".repeat(32)}`;
    expect(parseDemoRun({ runId: "8e76f45bbc368a1d7002a0222c17b9ff", status: "done", result: null, paymentLink: null, receiptHash: h, error: null }).receiptHash).toBe(h);
    expect(parseDemoRun({ runId: "8e76f45bbc368a1d7002a0222c17b9ff", status: "done", result: null, paymentLink: null, receiptHash: "nope", error: null }).receiptHash).toBeNull();
    expect(parseDemoRun({ runId: "8e76f45bbc368a1d7002a0222c17b9ff", status: "done" }).receiptHash).toBeNull();
    expect(read("src/pages/Market.tsx")).toContain("signed receipt ${shortHex(res.run.receiptHash)}");
  });

  it("on a phone, the Chat's header is solid ink (its log no longer runs under SEALY); elsewhere the light veil stays", () => {
    expect(read("src/components/SiteNav.tsx")).toContain('className="nav" data-page={page}');
    const css = read("src/styles/index.css");
    expect(css).toMatch(/@media \(max-width: 760px\) \{\s*\.nav\[data-page="chat"\]::before \{ inset: 0; background: var\(--c-ink\); \}/);
  });
});

describe("the review of #136 and #137 (RL-1, RL-4, RL-5, RL-7)", () => {
  // RL-1 : un clic sur la barre pendant un pas arrêtait Lenis sans la fin de son animation, qui seule levait le verrou
  it("a step's lock is lifted by the scroll bar, or at the latest 0.25 s after the step, never by an older timer", () => {
    const timers: { f: () => void; ms: number }[] = [];
    const lock = stepLock((f, ms) => { timers.push({ f, ms }); });
    lock.take(0.6);
    expect(lock.busy).toBe(true);
    lock.release(); // la barre prend la main
    expect(lock.busy).toBe(false);
    // la fin de l'animation n'arrive jamais : le minuteur de secours lève le verrou
    lock.take(0.5);
    expect(timers.at(-1)!.ms).toBe(750);
    timers.at(-1)!.f();
    expect(lock.busy).toBe(false);
    // un pas plus récent n'est pas libéré par le minuteur ni la fin d'un ancien
    const oldDone = lock.take(0.8);
    const oldTimer = timers.at(-1)!;
    lock.take(0.45);
    oldTimer.f(); oldDone();
    expect(lock.busy).toBe(true);
    timers.at(-1)!.f();
    expect(lock.busy).toBe(false);
  });

  it("the rail releases the lock when pressed, and is the mouse's only (not a tablet's finger)", () => {
    const app = read("src/App.tsx");
    expect(app).toMatch(/e\.pointerType === "touch"\) return;[\s\S]{0,200}steps\.release\(\);/);
    expect(read("src/lib/steps.ts")).toContain("release: () => lock.release(),");
    expect(read("src/styles/index.css")).toContain("@media (pointer: coarse) { .scrollbar { pointer-events: none; touch-action: auto; } }");
  });

  it("with reduced motion the demo's caption says to scroll (there are no arrows then)", () => {
    expect(read("src/components/DemoScene.tsx")).toContain('reduced ? "Scroll, one step at a time" : "Then scroll through it, step by step"');
  });

  it("the full-screen schema panels are water for the cursor ripple; their text is not", () => {
    expect(read("src/components/Water.ts")).toContain("[class*='panel']:not(.sol-panel)");
  });
});

describe("the agent page's control line (LAUNCH-3)", () => {
  it("says the owner can also pause or stop the agent from the Chat with the browser wallet", () => {
    const src = read("src/pages/proofs/tabs/Agents.tsx");
    expect(src).toContain(`in the <a href="/chat">Chat</a> with the owner's wallet, or from OpenCode or Claude Code`);
    expect(src).not.toContain("this agent, from Claude Code;");
  });
});
