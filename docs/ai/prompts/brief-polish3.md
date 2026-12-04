# Brief of lane `polish3` (branch fix/polish-3)

## Folders you own
The files each item names (and `enclave/gateway/`, `contracts/` ignore rules, `docs/runbook-testnet.md` for item 7), plus short READMEs in `packages/sdk/`, `enclave/kit/`, `enclave/gateway/`, `enclave/fleet-host/`, `enclave/data-seller/`, and your journal `docs/ai/journal/2026-12-04-polish3.md`. Another agent polishes `web/` and another runs a local network rehearsal (it may touch the kit, the fleet host, `ops/` and the contracts): keep each change small, merge main often, and do not touch `web/`.

## What to do
Requests from the fresh-clone check (`docs/ai/journal/2026-12-04-fresh.md`, requests to the lead) and the loose-ends lane (`docs/ai/journal/2026-12-04-loose.md`, request 1):
1. `.gitignore`: `verify-reports/`, and the filled per-deployment copies (`skills/*/machine/compose.json`, `enclave/deploy/config/*.json` except the examples): they hold digests and addresses of one deployment, not source.
2. **Verifier** (`services/verifier/src/docker.ts`, `src/cli.ts`): without Docker 23+ or buildx, fail early with one clear line ("Docker 23+ with buildx not found") and exit 2, instead of reporting the skill as rejected.
3. **`enclave/deploy` CLIs** (`src/cli/args.ts` and callers): a config with a `TODO` left prints one line through `fail()`, never a stack trace; `skillComposeCheck.ts` parses quietly (no `YAMLWarning` lines on stderr: use the same document parser and tag refusal as `composeCheck.ts`).
4. **The admission publishes the machine's public URL** (loose-ends request 1): `machineProofMessage(doc, vmSize, publicUrl)` with `publicUrl = publicMachineUrl(the --machine URL)` (sdk), passed through the run options; a test that the message parses with the sdk schema and that an http, IP, keyed or special-use URL is left out.
5. **`init --dry-run`** (`packages/cli`): skip the `opencode --version` and coding-assistant version probes in a dry run (they make those tools create folders in the home), and say so in the output.
6. **Short READMEs** (one screen each) for `packages/sdk`, `enclave/kit`, `enclave/gateway`, `enclave/fleet-host`, `enclave/data-seller`: what the package is, its entry points, its main invariants in words, how to test it, links to its contract docs. The root README's "Where" lines point at these folders.

7. **From the local network rehearsal** (`docs/rehearsal.md`, journal `docs/ai/journal/2026-12-04-rehearsal.md`, requests to the lead): git-ignore `contracts/broadcast/298/`; in `docs/runbook-testnet.md`, run `publish-skill --update` a few seconds after `setStatus` (B5) and plan the agent's HBAR for swaps (about 0.67 HBAR per swap, mostly the vault's HTS approve: 25 HBAR last about 30 swaps); in `enclave/gateway`, use the kit's `estimateGasLimit` for any EVM write it sends (B2: the relay estimates on lagging state); a comment in the sdk's `buildVaultRules` about long-zero router addresses (B3).

Tests for every behavior change; root typecheck and tests green; few grouped commits; worktree clean.

## Security focus (for the review)
The admission never publishes a URL that is not a public https host name; the verifier's early failure never marks a skill on chain; no secret or deployment-specific value committed.
