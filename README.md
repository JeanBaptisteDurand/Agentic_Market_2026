# Agentic_Market_2026

> Working repository. The product name is not chosen yet; the specs write it `<nom>`.

**Install agent skills and run online agents without trusting them.** Every machine that touches your code, your keys or your money is an Intel TDX enclave that **Hedera checked before you pay it**. Payments are in USDC over x402, receipts and decisions are on Hedera Consensus Service, and agents spend only within rules that Hedera itself enforces.

Built from scratch at **ETHGlobal Agentic Markets** (Classic track), December 3 to 6, 2026. **Hedera testnet only. Not investment advice.**

## Status

- Hacking started on **Thursday, December 3, 2026, at 18:00 Paris time (12:00 EST)**. All code here is written after that time.
- Before the start we wrote only plain-text specs and plans: [`docs/specs/`](docs/specs/README.md), declared with their dates in [`docs/prior-work.md`](docs/prior-work.md).
- How we use AI, and which parts it wrote: [`docs/ai/`](docs/ai/README.md).

## What we are building

1. **Verified machines.** Each enclave proves what it runs (Intel TDX attestation on Phala Cloud, dstack 0.6.6, no SSH). `EnclaveRegistry` on Hedera admits its key for a role, and records an ERC-8004 `tee-attestation` validation.
2. **Private inference, paid on Hedera.** A local bridge checks the machine on Hedera before sending a single byte, then pays per call in USDC (x402). Works with OpenCode and Claude Code.
3. **A sealed skill store.** A skill runs in a gate with network access and a worker with none. Its `SKILL.md` is generated from its manifest, so no creator text reaches your agent. The skill pays its creator and its operator on-chain.
4. **Same trapped skill, two fates.** Installed locally, a booby-trapped skill leaks a (fake, marked) secret. Sealed, it leaks nothing.
5. **Online agents under rules.** Templates such as Smart DCA+ (two oracles, best venue on SaucerSwap) run in a verified host. A vault contract caps every spend per token and per day using Hedera allowances: the money never leaves your account, and you can stop the agent at any time.
6. **An "Online agents" pane in Claude Code.** Launch an agent with one sentence, then watch, pause, top up or stop it, next to the chat. Every fleet spend goes through a confirmation dialog.

## Repository layout (target)

```
contracts/          Foundry: EnclaveRegistry, SkillRegistry, ReceiptVotes, AgentVault, deploy scripts
deployments/        contract addresses on Hedera testnet
enclave/            kit (keys, attestation, HPKE, receipts, x402), gateway, skill-base, fleet-host (+ recipes/)
skills/             video-cut, trapped-demo
packages/           cli (npx <nom>), sdk, claude-plugin (the panel module)
services/           api (indexer), faucet, demo-runner, verifier, attacker
web/                the website (proofs, store, agent page)
docs/               specs, ai, prior-work, decisions, spikes, limits
```

## Getting started (contributors)

```
brew install gitleaks
git config core.hooksPath .githooks
cp .env.example .env   # fill locally; never commit it, never paste keys anywhere
```

## License

MIT, see [`LICENSE`](LICENSE).
