# Brief of lane `docs4` (branch docs/judges-v4)

## Folders you own
`README.md`, `docs/how-its-made.md`, `docs/status.md`, `docs/guarantees.md`, `docs/decisions.md`, `docs/ai/README.md`, `docs/ai/prompts/` (adding the files listed below, scrubbed), `docs/security-review.md` (only a link to the second round and its counts in the intro), and your journal `docs/ai/journal/2026-12-04-docs4.md`. No other lane should be running; if one is, merge main often.

## What to write
PR 76 brought the judges' documents to PR 75. Since then: the judge walkthrough on a fresh clone (PR 77), the last local regression (PR 78: 170 steps, the real clients with the token, the site under its CSP), the second red team on the code added since the first one (`docs/security-review-2.md`), and the leftovers (the sealed side's Docker test that can now fail on Linux, with its control case; the payment-window test; the check-site owner setting). Read their journals (`docs/ai/journal/2026-12-04-{judgewalk,rehearsal4,redteam2,polish9}.md`), `docs/rehearsal.md` § 8, `docs/security-review-2.md` and `git log --oneline main`.
1. **README**: "What runs today" measured again on the current main (`pnpm -r test` and `forge test`, the environment said); "How we tested it" gets the second red team (its counts and one concrete finding, with its link), the final regression (170 steps) and the walkthrough; "Status at a glance" in step; every number with where it comes from.
2. **how-its-made.md, status.md, guarantees.md, decisions.md**: the timeline and git counts to the last PR, the second red team's method and results, what remains open (honest), the decisions taken since 16:00 with who took them.
3. **docs/ai**: the lines table measured again; add to `docs/ai/prompts/` (scrubbed as the earlier copies: no local path, no user name, no private detail; a row each in its README) the briefs and workflow scripts not yet there: `<scratchpad>/agents/brief-redteam2.md`, `brief-judgewalk.md`, `brief-polish9.md`, `brief-docs4.md`, and `<scratchpad>/wf-redteam2.js` (check which of `brief-rehearsal4.md`, `brief-docs3.md`, `brief-flaky2.md`, `brief-polish7.md`, `brief-polish8.md` are already there; add the missing ones).
4. **docs/security-review.md**: one line in the intro linking the second round (`docs/security-review-2.md`) with its counts; nothing else.

Rules: never claim something runs on testnet; plain sentences; no superlatives; check every relative link and anchor by script.

## Security focus (for the review)
No key, account, host, local path or private detail (in the prompts especially); no claim the code, the tests or the journals do not support.
