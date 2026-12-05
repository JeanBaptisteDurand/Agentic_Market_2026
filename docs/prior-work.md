# Prior work, and what is new

## Who we are

Five people: JB, Florent, and three teammates (their names and their lines below are added by each of them).

Before this hackathon, JB and Florent built:
- **ArcHive** (University Blockchain Conference 2026, Austin; winner of the "Agentic Payments & AI" track): a network of Intel TDX enclaves verified on-chain on Arc testnet and paid in USDC. Open source: https://github.com/JeanBaptisteDurand/UBC_2026
- **TARE**: ETHOnline 2026 finalist, and the Uniswap Foundation prize.
- **LPLens**: ETHGlobal Open Agents 2026 finalist.
- **BaseLens**: MBC 2025, Base track winner.

**Each of the five declares that they bring no file from any previous project, their own included.** (Each teammate confirms it here with one line.)

## What we reused

**Knowledge only.** We know how to admit an Intel TDX machine from its attestation, what breaks on Phala Cloud, and which limits break coding agents.

## What we did not reuse

**No code, no contracts, no images, no designs, no texts** from any previous project. This is a different product for a different user (a sealed skill store, and online agents under rules that you launch and manage from Claude Code, for developers), on a different chain (Hedera).

## When the work started

- Hacking opened on **Thursday, December 3, 2026, at 18:00 Paris time (12:00 EST)**.
- The repository was created on GitHub at **18:20 Paris time**: initial commit `d62d5e2` (an empty README).
- First content commit: `70d1e03`, at 18:30 Paris time.
- All code in this repository was written after that time.

## What we wrote before the event (plain text only: no code, no designs)

- **Specs and plans**, in [`specs/`](specs/README.md): written on December 1, 2026, and updated on December 2, 2026 for a team of five (that update added the spec of the agents panel in Claude Code, S7). They were committed here unchanged in `5b59318` and `892240a`. Their dates are proven by our private preparation repository (commits `9d7a38c`, December 1, 20:02 Paris, and `c6d5a6b`, December 2, 22:56 Paris).
- **Instructions for our overnight coding agents**, inside [`specs/plans/TASKS.md`](specs/plans/TASKS.md) § 3 (drafted December 1 and 2; re-read and re-dated before each run).
- **JB's original messages** (November 28 to December 2), in [`ai/messages-originaux-JB.md`](ai/messages-originaux-JB.md).
- **Name candidates**, and a dated shortlist of public repositories (for our measurement) and of openly licensed video clips (for the demo): added here when used, with their licenses and credits.
- Outside this repository, before Thursday: our test accounts. No content, no code.

**Our strategy notes** (AI-assisted research, simulated judging of candidate ideas, and our December 2 research on agent standards, agent types and the panel) are kept separately and labeled as such. They are not part of the product. Their status depends on ETHGlobal's answer to our question about them.

ETHGlobal's written answer about all this: to be added.

## Public libraries and services we build on

Pinned in each package manifest (versions in [`how-its-made.md`](how-its-made.md#tools-and-libraries)), and listed here at submission: Automata DCAP (route A only, not switched on: as written it would refuse Phala's machines ([`limits.md`](limits.md)); route C is in use), @phala/dstack-sdk, @phala/aci-verifier, @phala/dcap-qvl, @hiero-ledger/sdk, viem, the @x402 packages, with Blocky402 as the default facilitator (it settled every x402 payment of ours on testnet: test S5), @modelcontextprotocol/sdk, the Claude Code plugin and mod interface, HPKE (@hpke/core), Foundry, OpenZeppelin, ffmpeg, gitleaks, a vendored part of Hashgraph Online's standards SDK (Apache-2.0), the public ERC-8004 registries on Hedera testnet, SaucerSwap V1 and V2 on Hedera testnet, and the Chainlink and Supra price feeds on Hedera testnet (read only). The Hedera Agent Kit was planned in the specs and is not used.
