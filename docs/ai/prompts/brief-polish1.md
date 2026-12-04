# Brief of lane `polish1` (branch fix/before-testnet)

## Folders you own
Only the files each item below names, plus `docs/status.md` and your journal `docs/ai/journal/2026-12-04-polish1.md`. Another agent is building `enclave/data-seller/` in parallel: do not touch it.

## What to do
Small fixes that make the first testnet run go right, collected from the agents' journals and the team's decision page. Read the journals named in each item first. Each item: a test when it is a behavior, a small commit of its own.

1. **Machines topic key** (`enclave/deploy/src/cli/admit.ts`, testnet journal request 2): in route C, use `VERIFIER_KEY` for the `machines` topic when `MACHINES_TOPIC_KEY` is not set (the topic's submit key is the platform or the machine verifier); with no deployments file, the message starts with "not deployed yet" like every other reader.
2. **The skill image measured once** (`services/verifier`, decision A6 option (a)): a live run can take `--worker-image <repo>@sha256:<digest>` (the image its own dry run built and pushed) and then measures and pins that exact image instead of rebuilding, after checking that the image's recorded build inputs (the regenerated Dockerfile and context hash it wrote at the dry run) match the package; refuse otherwise. The proof stays: the verifier built that image from source. Update the runbook's skills step to use it.
3. **The operator's HBAR** (`ops/src/preflight.ts` and `docs/runbook-testnet.md`): our machines are the gateway, video-cut, trapped-demo, the fleet host and the data seller: 5 × 25 HBAR funding plus admission and renewal fees; set the threshold and the accounts table accordingly (say the arithmetic).
4. **Deployment recorder** (`contracts/script/record-deployment.mjs`): read the mirror node URL from `HEDERA_MIRROR_NODE_URL` (the template's name), keeping any old name as a fallback.
5. **Templates and orders in the indexer and the site** (`services/api`, `web`; recipes2 journal requests): the threshold-order catalog sentence is the spec's "Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday"; drop the "green-light" catalog entry or derive it from agents whose rules have a soft limit, with a sentence that plans ("... Above 1 USDC, ask me first."); read `born.ordersTopic` when present instead of guessing; treat a threshold order's final stop decision as Stopped; the site shows a swap approval as "one swap of X: tokenIn -> tokenOut on SaucerSwap V, at least Y out" (the wording of `docs/contracts/fleet-api.md`, as the panel now does).
6. **The host's AI model** (`enclave/fleet-host`, `packages/cli/src/mcp/fleet`): the fleet host exposes its AI model in `GET /health` (public, no secret), and `fleet_plan` / `fleet_launch` read it to draft the right model, so a host with another model never refuses a draft after the vault exists (recipes2 journal request).
7. **Docs**: `skills/<id>/machine/worker.Dockerfile` header comments say they document the verifier's recipe (skillse2e journal); `docs/status.md` brought up to date (PRs 22 to 28, the time of the update, what remains: testnet, the data seller, the measurement, P2).

Definition of done: root typecheck and tests green, journal written, worktree clean.

## Security focus (for the review)
The verifier's `--worker-image` path cannot be used to pin an image the verifier did not build from this package (no substitution between dry run and live run); preflight output still prints no value; no regression in I13, I15, I16.
