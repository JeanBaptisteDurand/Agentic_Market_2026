# Brief of lane `polish7` (branch fix/polish-7)

## Folders you own
The files each item names, and your journal `docs/ai/journal/2026-12-04-polish7.md`. Another lane may be running the final regression on a local Hedera network (`ops/rehearsal`): merge main often, keep changes small.

## What to do
Requests left by the merged lanes (journals `2026-12-04-hardpay.md`, `2026-12-04-hardlocal.md`, `2026-12-04-polish6.md`; read their "Requests to the lead"):
1. **The bridge retries with the same sealed bytes** (`packages/cli/src/bridge/gateway.ts` and its tests): after a network error once the sealed body was sent (including an answer cut during its download), send exactly the same sealed bytes once more, with no new payment; the gateway serves the kept answer (with its PAYMENT-RESPONSE) and charges nothing again (PR 70, `docs/contracts/enclave-api.md`). A 402 on the retry is never paid again. Tests against the real kit, as `packages/cli/test/skillCredit.test.ts` does for `skill_run`.
2. **The site shows the settlement audit** (`web/`): a revenue row the indexer marks `settlement: refused` says "not counted: <reason>" and is never summed; a `pending` row says "not read on the mirror node yet"; tests.
3. Any other request left in those journals that fits in this lane (small, with a test): list in your journal the ones you did and the ones you left, with why.

Tests for each behavior; root typecheck and tests green; few grouped commits; worktree clean.

## Security focus (for the review)
The retry never pays twice and never sends other bytes; a refused or pending revenue row is never counted in any total on the site.
