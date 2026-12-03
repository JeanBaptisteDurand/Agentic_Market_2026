# Status, lane by lane

Updated at each checkpoint. Last update: Thursday, December 3, 2026, 23:55 Paris.

Every package below was written by coding agents from our specs, reviewed and merged by the team (see [`ai/README.md`](ai/README.md) and the journals in [`ai/journal/`](ai/journal/)). Nothing has run on Hedera testnet yet: the accounts and keys are not set up.

| Lane | Scope | State |
|---|---|---|
| A | machines and trust: `contracts/EnclaveRegistry*`, `enclave/kit`, `enclave/gateway`, `enclave/deploy`, `deployments/` | contracts merged (#9); 17 audit fixes being integrated (`fix/contracts-review`); enclave kit, private inference gateway and Phala deploy being finished (`feat/enclave-kit-gateway`) |
| B | `web/`, `services/api/`, `demo/`, the video | indexer written; website being finished (`feat/site-api`) |
| C | `contracts/AgentVault*`, `enclave/fleet-host/` (and `recipes/`), `packages/cli/src/mcp/fleet*` | vault and factory merged (#9); fleet host, Smart DCA+, the Sentinel and the `fleet_*` tools merged (#15); the AI decision transport waits for the gateway; the threshold order not started |
| D | `packages/cli/`, `packages/sdk/`, `packages/claude-plugin/` (the panel) | panel module (#7), sdk and data contracts (#11), `init`, the bridge and the MCP server (#14) merged |
| E | `skills/`, `enclave/skill-base/`, `contracts/SkillRegistry*`, `contracts/ReceiptVotes*`, `services/verifier`, `attacker`, `demo-runner`, `faucet` | registries merged (#9); trapped demo and fake attacker (#12) and the video-cut worker (#13) merged; skill base (gate and network-less worker), verifier, demo runner and faucet not started |

## Next

1. Merge the enclave kit and gateway, the site, and the contracts integration once reviewed.
2. The skill base, the verifier, the demo runner and the faucet.
3. Wiring: the fleet host and the skill machines on the enclave kit, the AI decision through the gateway.
4. Testnet: accounts and keys (`.env`, filled locally by the team), contracts deployed, machines admitted, the demo agent launched.
