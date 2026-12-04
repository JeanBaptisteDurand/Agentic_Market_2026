# Brief of lane `invariants` (branch test/invariants-audit)

## Folders you own
New test files anywhere (`*.test.ts`, `contracts/test/*.t.sol`), `docs/invariants.md` (create), and your journal `docs/ai/journal/2026-12-04-invariants.md`. Other agents are editing right now: `enclave/gateway/` and `packages/cli/src/bridge/` (pricing), and `ops/rehearsal/` plus small fixes anywhere (a local network rehearsal). So: **only add new test files**; do not edit existing source files. When a test you write shows a real bug, keep the test (marked `it.fails` or `.skip` with the reason and a link to your journal, so the suite stays green) and write the exact fix under "Requests to the lead".

## What to do
The architecture (`docs/specs/plans/ARCHITECTURE.md` § 4, in French) lists 18 security invariants, I1 to I18, each with the test that must prove it. Read § 4 entirely, then for EACH invariant:
1. say it in one plain English sentence;
2. find where the code enforces it (files and functions) and the existing tests that prove it (run them);
3. judge whether those tests really prove it end to end (a test that cannot fail, or that tests a helper but not the path a real call takes, does not count);
4. write the missing tests (end to end through the real code paths where possible, with the repository's existing fakes);
5. note what only a live network can prove (for testnet).

Write `docs/invariants.md`: a table with one row per invariant (the sentence, where it is enforced, the tests that prove it with their file paths, what stays for testnet), a short method note, and the list of gaps found. Keep it honest: an invariant with no real proof says so.

Definition of done: every new test passes (or is a documented `it.fails`/`.skip` for a real bug), root typecheck and tests green, the doc written, few grouped commits, worktree clean.

## Security focus (for the review)
No test that cannot fail; no claim in the doc without a test path; real bugs reported with exact fixes, not hidden by weak tests.
