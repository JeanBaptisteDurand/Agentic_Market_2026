# Prior work, and what is new

## Who we are

Five people, with their lanes in this repository:

| Who | Lane |
|---|---|
| JB | the machines and their admission, the contracts, the requirements and decisions, the README, the testnet accounts |
| Florent | the landing and the Chat, the indexer, the site check, the outside-revenue classes |
| Shakti | the vault and its factory, the fleet host, Smart DCA+, the Sentinel, the threshold order and the green light |
| Ethan | `init`, the bridge, the MCP server, the pane and its confirmation dialog, the one-line installer |
| Ashley | the sealed skills, the verifier, the measurement, the creators' guide and the external-revenue audit |

Before this hackathon, JB and Florent built:
- **ArcHive** (University Blockchain Conference 2026, Austin; winner of the "Agentic Payments & AI" track): a network of Intel TDX enclaves verified on-chain on Arc testnet and paid in USDC. Open source: https://github.com/JeanBaptisteDurand/UBC_2026
- **TARE**: ETHOnline 2026 finalist, and the Uniswap Foundation prize.
- **LPLens**: ETHGlobal Open Agents 2026 finalist.
- **BaseLens**: MBC 2025, Base track winner.

**Each of the five brings no file from any previous project, their own included.**

## What we reused

**Knowledge only.** We know how to admit an Intel TDX machine from its attestation, what breaks on Phala Cloud, and which limits break coding agents.

**Where the first idea came from.** The private AI for coding assistants, the product's first part, grew from the last feature JB had added to ArcHive: its enclave AI, usable from OpenCode (JB's message of November 28, 15:43, word for word in [`ai/messages-originaux-JB.md`](ai/messages-originaux-JB.md)). The idea came along; no ArcHive code, contract, image or text did.

## What we did not reuse

**No code, no contracts, no images, no designs, no texts** from any previous project. This is a different product for a different user (a sealed skill store, and online agents under rules that you launch and manage from Claude Code, for developers), on a different chain (Hedera).

## When the work started

- Hacking opened on **Thursday, December 3, 2026, at 18:00 Paris time (12:00 EST)**.
- The repository was created on GitHub at **18:20 Paris time**: initial commit `d62d5e2` (an empty README).
- First content commit: `70d1e03`, at 18:30 Paris time.
- All code in this repository was written after that time. Two public third-party logos in the front were downloaded before it: see [Third-party files, and the 3D seal](#third-party-files-and-the-3d-seal).

## What we wrote before the event (plain text only: no code, no designs)

- **Specs and plans**, in [`specs/`](specs/README.md): written on December 1, 2026, and updated on December 2, 2026 for a team of five (that update added the spec of the agents panel in Claude Code, S7). They were committed here unchanged in `5b59318` and `892240a`. Their dates are proven by our private preparation repository (commits `9d7a38c`, December 1, 20:02 Paris, and `c6d5a6b`, December 2, 22:56 Paris).
- **Instructions for our overnight coding agents**, inside [`specs/plans/TASKS.md`](specs/plans/TASKS.md) § 3 (drafted December 1 and 2; re-read and re-dated before each run).
- **JB's original messages** (November 28 to December 2), in [`ai/messages-originaux-JB.md`](ai/messages-originaux-JB.md).
- **Name candidates**, and a dated shortlist of public repositories (for our measurement) and of openly licensed video clips (for the demo): added here when used, with their licenses and credits.
- Outside this repository, before Thursday: our test accounts, and the two logos below (downloaded on December 2, added to the repository on December 5). No other content, no code.

**Our strategy notes** (AI-assisted research, simulated judging of candidate ideas, and our December 2 research on agent standards, agent types and the panel) are kept separately, labelled as such, outside the product.

## Third-party files, and the 3D seal

What the review of the repository before the submission found (December 6), said as the files and the git history say it:

- **Two logos downloaded before the start.** `front/src/assets/logos/SOURCES.md` (lines 14 and 15) records `usdc.svg`, from Circle's official brand kit (https://www.circle.com/pressroom, under Circle's brand use policy), and `x402-wordmark.svg`, from the `coinbase/x402` repository (Apache-2.0), as **downloaded on December 2, 2026**, before the start. They are public brand assets of third parties, not our work, shown only to name the technologies the site cites (no partnership). They entered this repository on December 5 at 03:46 Paris, in commit `a0aa0fc` (Florent), with their sources in `4169240` (03:49). The five other logos come from the `simple-icons` npm package (CC0); `SOURCES.md` gives no download date for them.
- **The 3D seal.** `front/public/phoque.glb`, the 3D model of Sealy, was added by Florent on December 5, 2026, at 02:10 Paris, in commit `c29abfb` ("Seal - modèle 3D du phoque": the 3D model of the seal). Its pictures followed: `front/public/seal/favicon.png` in `f208b46` (01:24), the still silhouettes for browsers without WebGL in `c60d944` (02:13) and again, regenerated, in `99d5a19` (06:59), and `front/public/water-still.png` in `0af138c` (07:00). The history does not say how the model was made or where it comes from: **Florent made it.**

## Public libraries and services we build on

Pinned in each package manifest (versions in [`how-its-made.md`](how-its-made.md#tools-and-libraries)), and listed here at submission: Automata DCAP (the route A parser, ready to plug; route C is the live route ([`guarantees.md`](guarantees.md))), @phala/dstack-sdk, @phala/aci-verifier, @phala/dcap-qvl, @hiero-ledger/sdk, viem, the @x402 packages, with Blocky402 as the default facilitator (it settled every x402 payment of ours on testnet: test S5), @modelcontextprotocol/sdk, the Claude Code plugin and mod interface, HPKE (@hpke/core), Foundry, OpenZeppelin, ffmpeg, gitleaks, a vendored part of Hashgraph Online's standards SDK (Apache-2.0), the public ERC-8004 registries on Hedera testnet, SaucerSwap V1 and V2 on Hedera testnet, and the Chainlink and Supra price feeds on Hedera testnet (read only). The Hedera Agent Kit was planned in the specs and is not used.
