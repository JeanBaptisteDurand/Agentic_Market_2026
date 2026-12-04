# Brief of lane `redteam2` (branch test/red-team-2)

## Folders you own
New tests anywhere they belong, fixes in any package for what you prove (each with a test that failed before the fix), `docs/security-review-2.md` (create it: the second round's report; never edit `docs/security-review.md`, another lane is rewriting it), and your journal `docs/ai/journal/2026-12-04-redteam2.md`. Two other lanes are running: the final regression on a local Hedera network (`ops/rehearsal`, `docs/rehearsal.md`, maybe fixes anywhere) and the final docs pass (README, `docs/*.md`, site texts in `web/src/pages`, `docs/ai/prompts`). Merge main often; keep each fix small and outside their folders when you can.

## Goal
The first red team (PR 66, `docs/security-review.md`: 136 attacks, 30 found and fixed) attacked the system as it was at PR 65. Since then, PRs 67 to 75 added a lot of new security-relevant code, reviewed once each but never attacked as a whole: the time limits and the payment window (PR 67), the load fixes (PR 68: faucet in parallel, turn and order lanes), the price floor and signed launches (PR 69), the prepaid skill credit, the answer cache and retries, billed errors, the settlement audit and the faucet taint (PR 70), the bridge's resend (PR 72), the bridge's token, the CSP, look-alike ids and token naming (PR 73, PR 75), the kit's retry waiters (PR 74). Attack that new code, offline (no network, no Docker; start services as their tests do), with the same method and the same rules as the first round (read `docs/security-review.md` "Method" and the first brief's rules: stop at proof, never a weapon beyond the test, no key anywhere).

For each confirmed finding: a failing test, the fix, the test green; severity and whether testnet or the demo would have hit it. For each attack that failed: one line with the code that stopped it. Write `docs/security-review-2.md` for a judge: the goals, what held, what was found and fixed, what remains.

## Security focus (for the review)
Every claimed finding has a test that fails without the fix; every fix keeps the invariants and the first round's fixes; nothing is a usable exploit against a third party; no key anywhere.
