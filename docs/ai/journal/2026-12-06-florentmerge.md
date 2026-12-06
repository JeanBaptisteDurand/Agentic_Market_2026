# 2026-12-06, lane florentmerge (Florent's front commit into main)

Asked: merge Florent's `cde6853` (origin/front, 6/12 01:43, "Landing - schémas qui avancent seuls, fin sans arrêt à
mi-chemin, note d'installation courte", based on #137) into main (403d7ae, after #142 sitefix), keeping both his
autoplay, end stops and short note and #142's fixes. JB, 6/12 01:50: "check Florent's front branch and try to integrate
it". Brief: scratchpad `agents/brief-florentmerge.md`. Branch `merge/florent-front-0143`: a real merge (`--no-ff`),
Florent's commit kept as it is.

## Conflicts and how each was resolved

| File | Resolution |
|---|---|
| `front/src/lib/slides.ts` | Both kept. Florent's `AUTO_MS` and `autoAdvance` unchanged, in their place (after `stepDuration`). #142's `slideControl` now drives them: `autoplay(on)` (the scene says the schema is on screen or left), a step played by itself calls the bound player with `byReader = false` (no step sound, the hint stays), and the first Back, Next (even off at an end), ← or → takes over (`autoAdvance.touch()`, `moved`). `SlideView.auto` is new; `slideHint(view)` says which hint shows. |
| `front/src/components/DemoScene.tsx`, `HederaScene.tsx` | #142's wiring (`slideControl`, `bind`, `arrows.key`, `bubbleFloor`, no `setArrows`) with Florent's three places: start on arrival (`show(0)` then `arrows.autoplay(true)`), stop when the part is left (`onToggle`, and above the Demo schema), stop at unmount. His per-scene `auto`/`step` closures moved into the control (same rule: one step every 5 s, stop at the last step). |
| `front/src/sections/Sections.tsx` | End keeps #142's `data-flow="keep"` and `data-stop-keep`, plus Florent's `shortNote`; his `data-stops="0,1"` is dropped (see F1). |
| `front/src/lib/steps.ts` (merged cleanly, but two rules for one place) | One rule, below. Florent's `declared` line is gone: once End has no `data-stops`, it touched no chapter on a wide screen (measured: none). |
| `front/src/components/SlideArrows.tsx` (no conflict) | The hint follows the autoplay: "Plays by itself · Back, Next or ← → take over" (phone: "Plays by itself · Back or Next take over") while it plays; #142's "Use Next or the ← → keys" when the schema waits; hidden once the visitor takes over and at the last step. `bubbleFloor` uses the same rule. |

## The end of the page (F1): one rule
#142's keep stop counted `.end-water` with its 14vh bottom padding, so even with Florent's short note it stopped 74, 41
and 37 px below the part's top at 1280x720, 1366x768 and 390x844, and put Sealy's head under the nav (spot top 24, 58
and 31 px). Florent's stop (the part's top) fits at all four sizes once the note is short. The rule kept: #142's
`keepStop` on the block **without its bottom padding**. It gives Florent's stop wherever the title, band and note fit,
and only goes lower when they do not. Walked in the browser (End, then ↑): footer, then the title stop at the part's
top. Title top / note bottom / Sealy top: 1280x720 360 / 681 / 98, 1366x768 360 / 690 / 99, 1440x900 414 / 752 / 103,
390x844 457 / 751 / 68 (nav 76, phone 60). Everything is below the nav and inside the screen.

## Tests
- front: 367 passed (30 files). That is #142's 358 unchanged (landing, landing-sitefix), Florent's `autoplay.test.ts`
  (3) unchanged, and the new `test/autoplay-arrows.test.ts` (6): autoplay stops at the first Next and Back then goes
  back one step, with the counter following; a first Back at step 0 or a first ← also takes over; leaving pauses and
  coming back resumes; the hint states; autoplay only after the reduced-motion return; the end's single rule with
  today's measures.
- front typecheck (src and test): clean. Root `pnpm typecheck`: clean. Front build: OK.
- Browser (playwright-core from the scratchpad, headless Chromium, `vite preview` on 5284, stopped): at 1440x900 and
  390x844 (taps), in both schemas: the counter reads 1/9 (1/11) on arrival with the autoplay hint, 2/9 after 5.3 s, 3/9
  after 10.3 s; Next: 4/9, hint gone, still 4/9 after 6 s; Back: 3/9; → and ← step; Alt+← goes to the browser; focus stays on the
  arrow. The end stops at 4 sizes as above. Reduced motion: no arrows, nothing moves over 11 s. No page error. Scripts
  and screenshots: scratchpad `florentmerge/`.

## Decisions to check
- The hint's wording while the schema plays (above), and that it hides at the last step.
- A press on a switched-off Back (step 0) stops the autoplay, as in Florent's `step()`; a ← at step 0 does not (as in
  his key handler).
- The Demo schema resumes its autoplay only when it comes back from above (Florent's wiring); Hedera resumes on any
  return. Not changed.

## Requests to the lead
- None for the code. For Florent: his `declared` rule and `data-stops="0,1"` on End were replaced by the single keep
  rule (his stop, measured, at the four sizes).
