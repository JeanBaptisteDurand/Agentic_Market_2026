# Brief of lane `polish6` (branch fix/polish-6)

## Folders you own
The files each item names, and your journal `docs/ai/journal/2026-12-04-polish6.md`. Other agents may be running (the payments hardening in `enclave/kit`, `enclave/gateway`, `enclave/skill-base`, `services/api`, `packages/cli` skill tools; the local hardening in `packages/cli/src/bridge`, `init`, `web/`, `ops/vps/Caddyfile.sealcell`, the clients rehearsal): merge main often, keep each change small, and leave their folders alone except where an item names a file.

## What to do
Requests left by the merged lanes (journals `2026-12-04-load.md`, `2026-12-04-hardfleet.md`, `2026-12-04-polish5.md`):
1. **The gateway's large calls** (`enclave/gateway/src/gateway.ts` `GATEWAY_LARGE_CALLS`): the load lane measured 12 held 12 MB calls at 1.2 to 1.5 GB of RSS (8 at 1.07 GB), on a tdx.small of 2 GB that also runs the kit and dstack, while the docs say 60 MB a call and 720 MB for 12. Lower `maxConcurrent` to 8 and `maxPerPayer` to 3 (one payer holds less than half the pool), correct every text that gives the old numbers (`docs/contracts/enclave-api.md` "Request size" and the limits list, the comment in `gateway.ts`, `docs/load.md`), and update `enclave/gateway/test/gateway.test.ts` and the opt-in `ops/load/load/gateway.load.ts`; run that load test once (it is opt-in: `pnpm --filter @am/load load`, read `docs/load.md`).
2. **`@am/ops` test config**: a `vitest.config.ts` that excludes `load/**`, so a future `*.test.ts` under `ops/load` is not run twice.
3. **`docs/guarantees.md`**: one line: `ProviderBudget.settle(actual)` can take the day's spending past the budget if the provider bills more than the size estimate (never seen with a realistic double).
4. **The data seller** (`enclave/data-seller`): concurrent buyers share one in-flight snapshot (today each sale makes 4 relay reads with no sharing: 50 buyers at once mean 200 relay reads), with a test that counts the reads.
5. **Pin the GitHub Actions by commit** in every workflow of `.github/workflows/` (checkout, setup-node, pnpm, foundry-toolchain, upload-artifact and any other `uses:`), the tag kept in a trailing comment; read each SHA from the action's repository (`gh api repos/<owner>/<repo>/git/ref/tags/<tag>`, dereferencing annotated tags) and never guess one.
6. **The panel's launch skill text** (`packages/claude-plugin/skills/launch-online-agent/SKILL.md`, step 2): `fleet_plan`'s summary now ends with ` · floor ≥ <x> HBAR/USDC` or ` · price floor set at launch`; explain it in one sentence (the vault refuses any swap that gets less HBAR per USDC than this) and that the AI count may be dropped to make room. Run the panel's engine tests (`CLAUDE_BIN=~/.vscode/extensions/anthropic.claude-code-2.1.335-darwin-arm64/resources/native-binary/claude pnpm --filter @am/claude-plugin test:mod`; never install the plugin, never write under `~/.claude`).
7. **The fleet host's demo settings**: `OWNER_ALLOWLIST` and `MAX_AGENTS_PER_OWNER` in the fleet host's measured compose environment (`enclave/deploy`, the fleet host compose builder and its tests), in `.env.example` (names and comments only), and in `docs/runbook-testnet.md` step 7 (the team's demo owner accounts go in the allowlist); check whether the verifier's or the admission's environment-key allowlist needs them.
8. **`docs/invariants.md`**: add the host's launch-signature gate (before I6's certificate check by the vault) and the price floor held by the vault, with their tests (read the hardfleet journal).

Tests for each behavior; root typecheck and tests green; few grouped commits; worktree clean.

## Security focus (for the review)
No action pinned to a SHA that does not belong to the tag it names; the allowlist cannot be widened by anything but the measured compose; the snapshot sharing never serves one buyer's paid answer to another without its own payment.
