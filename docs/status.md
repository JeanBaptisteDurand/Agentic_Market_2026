# Status, lane by lane

Updated at each checkpoint. Last update: Friday, December 4, 2026, 01:30 Paris.

Every package below was written by coding agents from our specs, reviewed by a second agent, fixed, and merged by the team (see [`ai/README.md`](ai/README.md) and the journals in [`ai/journal/`](ai/journal/)). **Nothing has run on Hedera testnet yet: the accounts and keys are not set up.**

| Lane | Scope | State |
|---|---|---|
| A | machines and trust: `contracts/EnclaveRegistry*`, `enclave/kit`, `enclave/gateway`, `enclave/deploy`, `deployments/` | contracts merged (#9) with 17 audit fixes and a recheck (#19); enclave kit, private inference gateway, Phala deploy and admission merged (#18) |
| B | `web/`, `services/api/`, `demo/`, the video | website and indexer merged (#17); follow-up for the new contract events, the Sentinel and the accounts list in progress (`feat/indexer-followup`) |
| C | `contracts/AgentVault*`, `enclave/fleet-host/` (and `recipes/`), `packages/cli/src/mcp/fleet*` | vault and factory merged (#9, #19); fleet host, Smart DCA+, the Sentinel and the `fleet_*` tools merged (#15, #19); the fleet host on the enclave kit and the AI decision in progress (`feat/integration-1`); the threshold order not started |
| D | `packages/cli/`, `packages/sdk/`, `packages/claude-plugin/` (the panel) | panel module (#7), sdk (#11), `init`, the bridge and the MCP server (#14) merged; security review in progress (`feat/integration-1`) |
| E | `skills/`, `enclave/skill-base/`, `contracts/SkillRegistry*`, `contracts/ReceiptVotes*`, `services/verifier`, `attacker`, `demo-runner`, `faucet` | registries merged (#9, #19); trapped demo and fake attacker (#12), the video-cut worker (#13), the verifier, the demo runner, the faucet and the discovery files (#20) merged; the skill base (gate and network-less worker, the 85/10/5 split) in progress (`feat/skill-base`) |

## Next

1. Merge the skill base, the wiring (with the testnet runbook) and the indexer follow-up.
2. I13 end to end: the verifier measures exactly the worker image the skill machine runs.
3. Testnet: accounts and keys (`.env`, filled locally by the team), contracts deployed, machines admitted, skills verified, the demo agent launched.
4. P1: the data seller agent, the measurement; then P2.
