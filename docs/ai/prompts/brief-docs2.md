# Brief of lane `docs2` (branch docs/judges-v2)

## Folders you own
`README.md`, `docs/how-its-made.md`, `docs/architecture.md`, `docs/ai/README.md`, `docs/guarantees.md`, `docs/status.md`, `docs/decisions.md`, and your journal `docs/ai/journal/2026-12-04-docs2.md`. Two other agents are editing `docs/invariants.md` (with the votes contract) and `docs/runbook-testnet.md` (demo readiness): do not edit those two; link to them.

## What to write
The judges' documents were written at 04:00 (PR #34). Since then, PRs #35 to #58 (and the ones merging now) added: the outside creator's kit, long sessions, I4 by construction (neutral names), price by size and the provider budget, the audit of the 18 invariants and the four gaps closed, real Docker isolation tests in CI, the data seller on the site, the HOL directory listing, the site checked in a real browser (112 of 112 views), a fresh-clone Quick check, **two rehearsals on a local Hedera network** (57 then 162 steps, none failed, with the bugs only a real network showed), **contract invariant fuzzing** (18 invariants, about 2.7 M calls, 17 planted mutations caught), **property tests** (62 properties, the bugs they found fixed). Read the journals of these lanes (`docs/ai/journal/2026-12-04-*.md`), `docs/rehearsal.md`, `docs/invariants.md`, `docs/measurement.md`, `git log --oneline main`, and the code where a claim needs checking.

1. **`README.md`**: bring "What runs today" up to date (measure the test counts again with `pnpm -r test` and `forge test`; say the environment), add a short **"How we tested it"** section (the two local Hedera rehearsals with their step counts and the bugs they caught, the invariant audit, contract fuzzing, property tests, the site's browser check, Docker isolation in CI), each with its link; keep "Live on Hedera testnet" honest (still nothing deployed: placeholders only).
2. **`docs/how-its-made.md`**: the timeline and counts from git now; the testing story (what each method found that the others did not, with two or three concrete bugs); the merge practice (one commit per PR since JB asked for ten times fewer commits, the merge helper's CI incident and its fix: say it plainly).
3. **`docs/ai/README.md`**: the measured lines table again; the prompts folder now includes every lane's brief (check `docs/ai/prompts/` and list what is missing since #34: the lead keeps copies of the briefs in its scratchpad; write under "Requests to the lead" which ones to add).
4. **`docs/guarantees.md`**, **`docs/status.md`**, **`docs/decisions.md`** (the decisions taken since Dec 3 18:35 with who took them: JB's "ten times fewer commits", "keep going at full speed", the lead's choices on A11 and A12, the HOL SDK not used, etc.), **`docs/architecture.md`** (the data seller and the HOL listing in the diagram if missing).

Rules: never claim something runs on testnet; every number with where it comes from; plain sentences; no superlatives.

## Security focus (for the review)
No key, account, host or private detail; no claim the code or the journals do not support; links valid inside the repo.
