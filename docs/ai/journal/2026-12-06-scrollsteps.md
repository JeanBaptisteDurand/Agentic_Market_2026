# 2026-12-06 · lane scrollsteps: on the two schemas, one scroll gesture = one step, the same on every computer

**Asked (JB, 6/12, 03:00):** on the landing, in "The fix" and "Built for Hedera", scrolling plays the steps like Next
(down = next step; after the last step the next gesture goes on to the next part; up = Back, then the previous part
from step 1), and one scroll must never jump past "The fix", whatever the computer and input device. Brief: lane
"scrollsteps" (lead's scratchpad); landing rules in `front/src/lib/steps.ts`, `front/src/lib/slides.ts`.

## What was wrong
- The page read the wheel with GSAP Observer (tolerance 12 px) and a lock lasting the page step (0.45 to 0.8 s + 60 ms).
  A trackpad (Mac, Windows precision touchpad) sends dozens of small deltas, then an inertia tail of a second or more:
  when the lock lifted, the tail was still coming and played a second stop, then a third. That is the jump past
  "The fix" on some computers.
- A slow machine adds a second cause, seen in the headless browser at 1366x768 (221 ms long frame inside one swipe):
  Chrome holds the wheel events of a blocked page, then hands them over merged, stamped with the latest time. That
  opens a hole of more than 160 ms inside one gesture, so a naive gesture reader also plays two steps.

## What changed
- `front/src/lib/gesture.ts` (new, pure): the gesture reader, the swipe reader, the page keys, the routing to a
  schema, the hold of a schema step, the end-of-gesture timing.
- `front/src/lib/steps.ts`: GSAP Observer removed. Own listeners for the wheel (`passive: false`, preventDefault, Ctrl+wheel
  and pinch left to the browser) and touch (touchmove `passive: false`; the receipts row at 760 px or less is left alone, as
  before). One `gesture(d)` function for the wheel, touch and keys. It routes to the schema holding the screen
  (`steps.hold`), or to the page's neighbour stop. `pageKeyDir` replaces the old key branch.
- `DemoScene.tsx`, `HederaScene.tsx`: each registers its holder while mounted with motion:
  `steps.hold({ active: () => fix >= 0 && st.isActive / cur >= 0 && enter.isActive, move: (d) => arrows.move(d) })`.
  `arrows.move` is the Next/Back buttons' own function, so it has their sound, counter and focus rules. The first
  gesture takes over from the autoplay, like Next. DemoScene's lead-in caption now says "Then scroll through it, step by step".
- `SlideArrows.tsx`: the hint says "Scroll, Next or the arrows to step" (phone: "Swipe or Next to step"). While the
  schema plays by itself: "Plays by itself · Scroll, Next or the arrows take over" (phone: "· Swipe or Next take over").
- `front/check/check-front.ts`, `landing-steps` walk: a schema step leaves scrollY where it is, so it now counts as
  progress (otherwise the walk stopped on "The fix" after 3 notches). Cap 120 → 160 notches.
- Tests: `front/test/scroll-steps.test.ts` (new, 19 tests); `landing.test.ts` (hint texts), `landing-sitefix.test.ts`
  (caption text).

## The rules chosen (thresholds, window)
- Normalization: deltaMode 1 × 16 px, deltaMode 2 × viewport height.
- **A gesture** = wheel events until its end is read 160 ms after its last event (`gap` 160 + 10 ms timer).
  - If that timer runs more than 50 ms late, the page was blocked and events of the gesture may still be held. It
    waits for another 160 ms of real quiet (`endDelay`).
  - After 1 s of silence a gesture ends anyway (`maxGap`).
- **It plays one step, once.** That happens at whichever comes first:
  - its accumulated |deltaY| reaches **30 px**;
  - a **notch marked by the browser**: deltaMode 1 or 2, or `wheelDeltaY` a multiple of 120 that is not 3 × deltaY
    (3 × deltaY is the trackpad mark in Chrome and Safari). This catches a Mac mouse's slow notch of 4 px in Chrome at once;
  - at its end, a **short gesture** (3 events at most, 4 px at least) still under 30 px: an unmarked Mac mouse notch
    (Safari), read about 170 ms later.
- Everything else in that gesture (more notches, the inertia tail) plays nothing. A reversed direction inside a gesture
  restarts the count.
- **Three notches within 160 ms of each other = one gesture = one step** (a flick of the wheel). Two notches 400 ms apart
  = two steps on a schema.
- **The lock after a step:** a page step keeps it for its animation (0.45 to 0.8 s + 60 ms, as before). A schema step
  keeps it **0.3 s** (`SCHEMA_HOLD`), so two notches meant 400 ms apart play two steps, like two clicks on Next.
  - A gesture that reaches its step while the lock is held is dropped whole, tail included. In other words, nothing
    counts until the step's animation is done AND the gesture that started it has ended.
- **Routing:** a gesture on a schema's stop (the schema active) plays Next (down) or Back (up). At the last step, down
  goes to the next page stop; at step 1, up goes to the previous one. Both go through the page's own `goTo`, never a raw
  scroll jump. Everywhere else, one gesture = one page stop, as before; only a gesture's tail can no longer play a
  second stop.
- **Keys** (`pageKeyDir`, on a schema and elsewhere): Space, PageDown and ↓ = Next/next stop; Shift+Space, PageUp and
  ↑ = Back/previous stop, with the same ends rule.
  - Space on a focused button or link stays that control's. Alt, Ctrl or Cmd: the browser's.
  - ← → unchanged (the schema's own handler); Home/End as before.
  - Fields, tab lists and Sealy (`KEY_OWNERS`) keep their keys: before, ↓ on Sealy pushed him AND moved the page.
- **Touch:** one vertical swipe of **40 px** = one step (finger up = Next), once per touch. Two fingers = none.
- The scroll bar still moves anywhere and leaves a schema at once (unchanged: `steps.release()` in App.tsx).

## Tests run
- `pnpm --filter @am/front typecheck`: pass.
- `pnpm --filter @am/front test`: 33 files, 422 tests, all pass.
- `pnpm --filter @am/front build`: pass.
- Unit, `front/test/scroll-steps.test.ts` (sequences replayed in time with the lock):
  - one mouse notch (deltaY 100) = 1 step;
  - three notches 60 ms apart = 1 step;
  - two notches 400 ms apart = 2 steps on a schema, 1 on a page stop (the page's move still holds, as before);
  - Mac trackpad swipe (40 events of 2 to 15 px over 600 ms + 1.2 s inertia) = exactly 1 step, even with a 560 ms page
    lock; a second swipe after it = a second step;
  - Windows precision touchpad (4 to 30 px + tail) = 1;
  - Firefox (deltaMode 1, deltaY 3) = 1;
  - high-res wheel (120 in one event, or 8 × 15 px) = 1 per notch;
  - Mac mouse slow notch 4 px: marked = 1 at once, unmarked = 1 at the gesture's end;
  - trackpad graze = 0;
  - a 250 ms stall inside a swipe = 1 (the naive reader gives 2, asserted);
  - the ends (step 9 of 9 + down leaves; step 1 + up leaves; Back from below);
  - autoplay takeover; keys; swipe; source wiring.
- Browser (own headless Chromium, playwright-core 1.63.0 from the lead's front-check folder; `vite preview` on port 5286,
  `/?demo=1`; the schema reached from the top with the page's own steps): see "Browser results" below.

## Browser results
Own headless Chromium, `vite preview` on port 5286, `/?demo=1`, motion on. Script:
`<lead scratchpad>/scrollsteps/check-scroll.mjs`, kept out of the repo because it loads playwright-core from the scratchpad.
Synthetic WheelEvents are dispatched at the page's centre with their real timing; touch goes through CDP
`Input.dispatchTouchEvent`. Each sequence starts at step 5 of "The fix", set with its buttons (clicked in the page,
no scrolling; focus dropped). The result is the step delta and scrollY after it.

| Sequence | 1440x900 | 1366x768 |
|---|---|---|
| From the top, one notch per page stop, to The fix | 7 notches, arrives at step 1 | 7 notches, step 1 |
| Hint while it plays by itself / once taken over | "Plays by itself · Scroll, Next or the arrows take over" / hidden | same |
| One mouse notch (`mouse.wheel(0,100)`) | +1, same y | +1 |
| Three notches 60 ms apart | +1 | +1 |
| Two notches 400 ms apart | +2 | +2 |
| One notch up | −1 | −1 |
| Mac trackpad swipe + 1.2 s inertia (up) | +1 (−1) | +1 (−1) |
| Windows precision touchpad | +1 | +1 |
| Firefox deltaMode 1, deltaY 3 | +1 | +1 |
| High-res wheel: 8 × 15 px / one 120 | +1 / +1 | +1 / +1 |
| Mac mouse 4 px notch, marked / unmarked | +1 / +1 | +1 / +1 |
| Trackpad graze 3 × 1 px | 0 | 0 |
| ↓ PageDown Space / ↑ PageUp Shift+Space / → / ← | +1 each / −1 each / +1 / −1 | same |
| Step 9 of 9 + notch down | to Built for Hedera at its step 1 (y 2610 → 4050) | (2227 → 3456) |
| Built for Hedera, one trackpad swipe | Next, same y | Next, same y |
| Built for Hedera step 1 + notch up | back to The fix at step 9, y 2610 | at step 9, y 2227 |
| The fix step 1 + notch up | to the Sorry stop (2610 → 1908) | (2227 → 1628) |
| **One trackpad swipe (1.2 s tail) from Sorry** | **lands on The fix, step 1, y 2610: no skip, no extra step** | **same, y 2227** |
| A second swipe there | Next (step 2), same y | same |
| Built for Hedera step 11 of 11 + notch | next part (4050 → 6336) | (3456 → 5407) |

Phone 390x844, touch (8 swipes from the top to The fix):
- hint "Plays by itself · Swipe or Next take over", then hidden once taken over;
- swipe up 120 px: +1; swipe down: −1; 20 px: 0; one slow 400 px swipe over 1.5 s: +1;
- step 9 of 9 + swipe up: to Built for Hedera at step 1 (y 2448 → 3798);
- Built for Hedera step 1 + swipe down: back to The fix at step 9 (y 2448).

Run history:
- Run 1, before the stall rule: at 1366x768 one synthetic swipe played 2 steps. A probe measured a 221 ms long frame
  inside the swipe. Run 1 also had two artifacts of my own: `?s=` start positions taken before a 54 px layout shift
  (the page was not on a stop), and Space hitting the Back button I had just clicked. Hence the walk from the top and
  the focus drop in runs 2 and 3.
- Run 2: 69/71. The 2 failures were my check reading Built for Hedera's arrows (`data-on`, which stays on once
  visited); in both, y and the step were right.
- Run 3, with that check removed: **71/71 pass** (the table above), both desktop sizes and the phone.

## Decisions to check
1. The gesture reader serves the whole page, not only the schemas: it is the only way to stop a swipe that arrives on
   "The fix" from also stepping it or leaving it. Off the schemas the wheel still moves one stop per gesture; only the
   inertia tail no longer counts twice.
2. The notch mark (`wheelDeltaY` multiple of 120) and the short-gesture rule are there for the Mac mouse's slow notch
   (4 px). They come from Chromium's and WebKit's event code, not from a real Mac mouse in my hands.
3. The schema hold of 0.3 s. Shorter makes a stalled tail likelier to step twice. Longer drops deliberate notches.
4. Keys with Alt/Ctrl/Cmd now go to the browser everywhere on the landing; before, the page took Cmd+↓ etc. Keys on
   Sealy or a tab list no longer move the page.
5. Shift+Space goes back everywhere; before it went forward.

## Requests to the lead
- None blocking. The `landing-steps` walk of `front/check/check-front.ts` was adapted, but not run here (it needs
  axe-core and the full fake services). Its schema part is covered by my own browser run.

## Libraries
None added (GSAP Observer import removed from `steps.ts`; gsap 3.15.1 and lenis 1.3.30 unchanged).
