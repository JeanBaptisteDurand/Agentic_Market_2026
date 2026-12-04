# Brief of lane `polish5` (branch fix/polish-5)

## Folders you own
The files each item names, and your journal `docs/ai/journal/2026-12-04-polish5.md`. Other agents are running: a security red team (it may touch the bridge, the site's rendering of network strings, the MCP tools' outputs, the skill base, the faucet and demo runner, the verifier and `init`), a runbook rehearsal on a local Hedera network (`ops/rehearsal`, `docs/runbook-testnet.md`, `.env.example`, scripts), and a load test lane (`ops/load`, the public services). Merge main often; keep each change small.

## What to do
Small requests left by the merged lanes (journals `2026-12-04-flaky.md`, `2026-12-04-polish4.md`):
1. **`video-cut`'s time limits** (`skills/video-cut/machine/gate.json`, and wherever the limits are read): each of the two worker runs (analyze, then render) has a 120 s limit, but the whole call only 240 s (`requestTimeoutMs`), and the gate's grace is now 25.1 s: if analyze ends at 119 s and render times out, the call's own timer fires first and the user gets the machine's timeout instead of the worker's report. Make the limits consistent (per-mode limits, or a call limit that covers both runs plus the grace), and check the whole chain a user's call goes through, end to end, so that each outer timeout is longer than the inner ones: the CLI's `skill_run` HTTP timeout, the bridge if it is on the path, the edge in `ops/vps/` (Caddy) and what we know of Phala's gateway (write what is unknown). A test that reads the real configs and checks the order of the timeouts.
2. **The kept plan price on the site**: where the site shows ledger lines (`web/src/pages/Agents.tsx`, `DataSeller.tsx`, the skill and machine pages if they show split lines), show the indexer's `row.kept.text` under a split line (it is written by the indexer from a closed code, never by the machine); a test.
3. **Fixed delays left in tests** (`enclave/kit/test/limits.test.ts` 20 and 30 ms waits, `enclave/kit/test/machine.test.ts` "the boot" 30 ms, and any wall-clock upper bound in `services/data-seller` or the kit with a margin that a slow runner could miss): wait for the event instead, as the flaky lane did for the skill base; a loop of the files under load before and after.
4. **A nightly deep fuzz run** (`.github/workflows/`): a scheduled workflow (and manual dispatch) that runs `forge test` with a deep profile (more fuzz and invariant runs, a random seed printed in the log so a failure can be replayed) without changing what a PR run tests; the profile in `contracts/foundry.toml`. Check it with `act` only if it is already installed; otherwise validate the YAML and run the deep profile locally once (time it).

Tests for each behavior; root typecheck and tests green; few grouped commits; worktree clean.

## Security focus (for the review)
No timeout ordering lets a user be charged for a call that timed out; the kept text is never taken from a machine's own words; the nightly workflow has no secret, read-only permissions, and runs nothing from a fork's pull request.
