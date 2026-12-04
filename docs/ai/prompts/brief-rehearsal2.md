# Brief of lane `rehearsal2` (branch test/local-rehearsal-2)

## Folders you own
`ops/rehearsal/` (extend the harness), `contracts/script/rehearsal/` (stand-ins), `docs/rehearsal.md` (a new section for this run), and your journal `docs/ai/journal/2026-12-04-rehearsal2.md`. You may fix bugs you find in any package, each with a test, in small grouped commits; another agent may be finishing `ops/src/hol/` (the HOL directory): do not touch that folder.

## Goal
The first local rehearsal (PR #50, `docs/rehearsal.md`, journal `2026-12-04-rehearsal.md`) ran 57 steps with our real code on a local Hedera network but stubbed the parts that matter most for the demo and the Hedera prizes: no AI gateway, no real skill worker container, no data seller, an in-process facilitator. Run those for real on the local network now:
1. **The private inference gateway** as a kit machine (mock TEE as before) admitted for role `inference`, with a **mock provider** in place of RedPill that serves the OpenAI and Anthropic routes and the ACI attestation the gateway verifies (I2: show the 503 when the attestation is bad); the bridge (`sealcell up`) in front of it: a sealed chat completion paid with a credit pack in x402 (price by size, I11 caps, the payee check), the receipt verified and stored; a long-session call of several MB (12 MB limit) and the 413 above it; `count_tokens` answered locally.
2. **The fleet host's AI decision:** a Smart DCA+ agent launched WITH AI: the agent buys its decision from the gateway in x402 from its own account (top-up through the vault), the ledger lines written, and the swap made on the decision.
3. **The data seller** admitted for role `data-seller`: a client buys a snapshot in x402 (the facilitator path as in the first rehearsal), the signed answer verified, its summary bought from the gateway, its ledger lines, an adaptive price change (`service-change` line); the indexer and its `/data-seller` data.
4. **`video-cut` for real:** the skill machine's gate as a kit machine and its worker in a **real Docker container with no network** (the skill base's compose settings), a real render from small test clips (generate them with ffmpeg), the plan bought from the gateway in x402 by the gate, the split as one atomic transfer, the ledger lines; the trapped skill sealed in the same way sends 0 bytes to the fake attacker.
5. Every bug found: fixed with a test, or written under "Requests to the lead" with the exact fix. The report section lists each flow, each bug, its cause and fix, and whether testnet would have hit it; measured costs (HBAR and gas per flow) added to the costs table.

Rules for the local network and Docker, as in the first rehearsal (read `ops/rehearsal/README.md` and `local-node.sh`): never touch containers, networks, volumes or images you did not create; stop the local network and remove your containers at the end, even after a failure; no key of the team; no remote network.

Definition of done: the new flows ran end to end (say clearly any that did not, and why), the report and journal written, root typecheck and tests green, few grouped commits, worktree clean, the network stopped.

## Security focus (for the review)
The local mode still cannot reach a remote network; the mock provider and stand-ins live only in rehearsal folders; fixes keep every invariant (I1, I2, I3, I11, I13, I16 especially).
