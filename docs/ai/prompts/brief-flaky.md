# Brief of lane `flaky` (branch fix/flaky-tests)

## Folders you own
Test files anywhere, the code under test when the flakiness is a real bug (each fix with its test), the CI workflow `.github/workflows/ci.yml` (only if a job needs a setting, never to hide a failure), and your journal `docs/ai/journal/2026-12-04-flaky.md`. Two other agents are running: one runs the real coding clients through the bridge on a local Hedera network (`ops/rehearsal`, maybe `packages/cli` bridge and `init`, `enclave/gateway`; it uses Docker and the CPU), one finishes small fixes (`packages/cli` skill tools, `packages/sdk` ledger lines, `enclave/skill-base/src` gate split line, `services/api`, the panel skill text). Merge main often; keep each fix small.

## What to do
Main's CI went red four times after a green PR (journal `2026-12-04-docs2.md`, `docs/how-its-made.md` "red runs"):
- after PR #36: a verifier test over the old 5 s timeout (since raised to 30 s);
- after PR #42, #53 and #59: `enclave/skill-base/test/supervisor.test.ts` "kills a worker at its time limit, with its children" (and once "never takes a done report the command wrote") in the job "sealed worker isolation (Docker)": `expected { ok: false, reason: 'no-answer' } to match object { ok: true, timedOut: true, … }` after about 3,018 ms. Read the logs yourself: `gh run list --branch main --limit 20` and `gh run view <id> --log-failed`.

1. **Find the cause of the supervisor failures** (not just the symptom): the order of the time limit, the kill of the process group, the supervisor's answer and the grace period under a slow runner; whether the test or the supervisor is wrong; whether a real user could get "no-answer" for a worker that timed out (that would be a product bug: the user pays and gets the wrong error). Fix it so the outcome does not depend on scheduling (explicit synchronization, injected clocks, events rather than sleeps); a larger timeout alone is not a fix unless you show the timing is inherent. Prove it: run that test file in a loop (at least 50 times) under CPU load (for example two other test runs at once) before and after; report the failure rates.
2. **Hunt the rest**: run the root `pnpm -r test` several times (at least 5, some while the machine is loaded; never more than two runs at once, the other agents need the machine), and the Docker-gated suites (`SKILL_BASE_DOCKER_TESTS=1`, `VERIFIER_DOCKER_TESTS=1`) if Docker is up (never start the Docker engine yourself; never touch containers you did not create). Collect every test that failed at least once; for each, the cause (timing, port collision, shared temp folder, test order, leaked server, real race in the code) and a deterministic fix. Also look for tests that bind fixed ports or share fixed temp paths between packages run in parallel.
3. **Foundry**: check whether `forge test` fuzzing uses a fixed seed in CI; if a fuzz or invariant run can fail on a new random input, that is a finding to keep (it found a real bug before), so do not hide it: write in the journal what the CI does and propose the team's choice (fixed seed in CI plus a nightly random run, or random always).

Definition of done: the supervisor tests fixed at their cause with the loop evidence, every other flaky test found fixed or listed with its cause, the root typecheck and tests green, few grouped commits, worktree clean, no process or container of yours left running.

## Security focus (for the review)
The supervisor still kills the worker and all its children at the time limit (no orphan can keep running or keep writing the output); no fix weakens a check to make a test pass; no timeout raised without the reason written next to it.

## Also known (added by the lead after you started)
- `enclave/skill-base/test/supervisor.test.ts` "reads the done report in the supervisor's folder only" waits a fixed 30 ms before reading `.skill-base/run.json`; it failed once with ENOENT under the full root test run (lane polish4's journal). Fix it at its cause too (wait for the event, not a fixed delay).
