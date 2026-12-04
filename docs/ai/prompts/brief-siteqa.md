# Brief of lane `siteqa` (branch fix/site-qa)

## Folders you own
`web/` only (pages, components, styles, its tests), and your journal `docs/ai/journal/2026-12-04-siteqa.md`. Another agent edits `services/api/` and may touch `web/` for the data seller's books and the ledger rows: keep your changes to layout, rendering, accessibility and wording, and merge main often; on a conflict in a page that agent changed, keep their data logic and redo your presentation change on top.

## What to do
The website (spec S4 § 1, `web/README.md`) is what judges see in the video and open from the README. Nothing has run on testnet yet, so check it in its explicit demo mode (`?demo=1`, under its banner) and in its "not deployed yet" mode.

1. **Run it for real**: build and serve it locally (`vite build` then `vite preview`, or the dev server with the API's demo data), and drive every page with a real browser (Playwright from the repo's dev dependencies or `npx playwright@<pinned version>`; install browsers only into a cache, never system-wide): home, machines and proofs, the store and a skill page (verified and flagged), the agents' books, an agent page (Smart DCA+, the Sentinel, a threshold order, a pending swap approval), templates, private inference, the trapped split screen, the measurement page, and every not-deployed state.
2. For each page at **desktop 1440 px and phone 390 px**, **light and dark**: screenshot it (keep the screenshots out of git, in a temp folder; list what you saw in the journal), read the browser console (no error, no warning from our code), and check: nothing overflows or overlaps, long hashes and ids wrap or truncate with a copy button, text contrast is readable (WCAG AA for body text), every interactive element is reachable by keyboard and has a visible focus and a label, images and icons have text alternatives, headings are in order, no layout jump when data arrives.
3. **Fix what you find** (in `web/` only), with a render test when it is a behavior. Keep the site's own style (proof-first, monospace for hashes, one accent for "verified"); no new design system, no external fonts or images fetched at runtime.
4. A short "how to check the site" section in `web/README.md` (the commands and the pages list).

Definition of done: every page checked at both widths and both themes with no console error, the fixes committed with tests where they apply, the web build and tests green, root typecheck green, few grouped commits, worktree clean.

## Security focus (for the review)
No external request at runtime that the README does not list; every on-chain string still rendered as text; no key-like value drawn; links still HashScan testnet without `@`.
