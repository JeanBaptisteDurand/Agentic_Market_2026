# Status, lane by lane

Updated at each checkpoint. Last update: Friday, December 4, 2026, 02:45 Paris (after PR #28, with the
fixes before testnet of `fix/before-testnet`, not merged yet).

Every package below was written by coding agents from our specs, reviewed by a second agent, fixed, and merged by the team (see [`ai/README.md`](ai/README.md) and the journals in [`ai/journal/`](ai/journal/)). **Nothing has run on Hedera testnet yet: the accounts and keys are not set up.** The way there is [`runbook-testnet.md`](runbook-testnet.md).

| Lane | Scope | State |
|---|---|---|
| A | machines and trust: `contracts/EnclaveRegistry*`, `enclave/kit`, `enclave/gateway`, `enclave/deploy`, `deployments/` | contracts merged (#9) with 17 audit fixes and a recheck (#19); enclave kit, private inference gateway, Phala deploy and admission merged (#18); machine images keep only their role's packages, large sealed bodies per role, skill admission bound to the expected compose (#26) |
| B | `web/`, `services/api/`, `demo/`, the video | website and indexer merged (#17); new contract events, the Sentinel, the accounts list, swap approvals as one swap on the exact route, the trapped page end to end (#24, #25) |
| C | `contracts/AgentVault*`, `enclave/fleet-host/` (and `recipes/`), `packages/cli/src/mcp/fleet*` | vault and factory merged (#9, #19); fleet host, Smart DCA+, the Sentinel and the `fleet_*` tools merged (#15, #19); the fleet host on the enclave kit and the AI decision bought in x402 (#23); the threshold order and the green light (soft limit, approval of one exact swap) (#28) |
| D | `packages/cli/`, `packages/sdk/`, `packages/claude-plugin/` (the panel) | panel module (#7), sdk (#11), `init`, the bridge and the MCP server (#14) merged; security review and the exact I15 confirmation (#23); `skill_run` with named inputs (#26); the panel shows a swap approval's route (#28) |
| E | `skills/`, `enclave/skill-base/`, `contracts/SkillRegistry*`, `contracts/ReceiptVotes*`, `services/verifier`, `attacker`, `demo-runner`, `faucet` | registries merged (#9, #19); trapped demo, fake attacker, video-cut worker, verifier, demo runner, faucet, discovery files (#12, #13, #20); the skill base, gate and network-less worker with the 85/10/5 split (#22); I13 end to end, the verifier builds the exact worker image the skill machine runs (#26) |
| Testnet | `ops/`, `.env.example`, `docs/runbook-testnet.md` | the ops scripts (preflight, addresses, associate-usdc, create-topics, publish-skill, vps-env), the VPS compose and Caddy, `.env.example` reconciled, the runbook rewritten (#27) |

## Merged since the last update (PR #22 to #28)

| PR | What |
|---|---|
| #22 | the skill base: the gate and the network-less worker of a sealed skill, the 85/10/5 split |
| #23 | the fleet host on the enclave kit (entry, compose, image), the AI decision bought in x402 after I16, the MCP's exact confirmation, the deployments example, the first runbook |
| #24 | the indexer follow-up: new contract events, the Sentinel, the accounts list, the site's swap approvals |
| #25 | the faucet on its own port (8790), the verifier role in the accounts list |
| #26 | skills end to end: large inputs, the verifier builds and measures the worker image the machine runs (I13), skill admission checks the expected compose |
| #27 | going live on testnet as a short list of commands: `ops/` scripts, VPS compose and Caddy, runbook |
| #28 | the threshold order (P2) and the green light (P1-P2), with the panel's swap approval line |

**Fixes before testnet (`fix/before-testnet`, to review):** the machines topic signed with the
verifier key in route C and "not deployed yet" in `admit.ts`; the verifier's `--worker-image` (the
image of the dry run measured once, never rebuilt); the operator's HBAR for 5 machines (170 HBAR);
the deployment recorder reads `MIRROR_NODE_URL`; the indexer reads `born.ordersTopic`, shows a
final `stop` as Stopped and lists the green light from soft limits; the fleet host says its AI model
in `/health` and `fleet_plan` drafts it.

## What remains

1. **Testnet** ([`runbook-testnet.md`](runbook-testnet.md)): accounts and keys (`.env`, filled
   locally by the team), contracts deployed, topics, machines admitted (gateway, fleet host,
   `video-cut`, `trapped-demo`, the data seller), skills verified and published, the site on the
   VPS, the demo agent launched.
2. **The data seller** (P1): in progress on its own branch (`enclave/data-seller/`).
3. **The measurement**: the revenue and cost figures read on testnet once agents and skills run.
4. **P2**: what is left of it after the threshold order and the green light.
