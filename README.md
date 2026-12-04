# sealcell (working name)

**Install agent skills and run online agents without trusting them.**

Every machine that touches your code, your keys or your money is an Intel TDX enclave that **Hedera checked before you pay it**. Payments are in USDC over x402, receipts and decisions go to Hedera Consensus Service (HCS), and an online agent spends only within rules that a Hedera contract and Hedera's own token allowances enforce.

Built from scratch at **ETHGlobal Agentic Markets** (Classic track), from Thursday, December 3, 2026, 18:00 Paris time. **Hedera testnet only. Not investment advice.**

> `sealcell` is a placeholder. The final name, domain and npm package are not chosen yet; in code the name lives in one constant (`packages/sdk/src/brand.ts`).

## Status at a glance

- **Built and tested offline:** every piece below has code and automated tests that run without a key or a network (numbers in [What runs today](#what-runs-today)).
- **Not on Hedera testnet yet.** No contract is deployed, no machine is admitted, no agent has run. The team's accounts and keys are not set up. The way there is [`docs/runbook-testnet.md`](docs/runbook-testnet.md). Live proofs will be listed in [Live on Hedera testnet](#live-on-hedera-testnet) once they exist.
- Lane by lane: [`docs/status.md`](docs/status.md). What we do not promise: [`docs/limits.md`](docs/limits.md).

## The pieces

Each piece says where it lives and which rule protects it. The rules (invariants I1 to I18) come from our pre-event architecture ([`docs/specs/plans/ARCHITECTURE.md`](docs/specs/plans/ARCHITECTURE.md) § 4, in French); the spec names a test for each one, and the agents' tests carry those names (`test_I7_…`, `I15` in the MCP tests). A one-page picture of how the pieces connect: [`docs/architecture.md`](docs/architecture.md).

### 1. Verified machines

A machine (Phala Cloud, dstack 0.6.6) creates its keys in memory and asks Intel for a quote that binds them. `EnclaveRegistry` on Hedera admits the key for one role (`inference`, `skill:<id>`, `fleet-host`, `data-seller`) for 8 days, and writes an ERC-8004 validation verdict.

- **Where:** `contracts/src/EnclaveRegistry.sol`, `enclave/kit/` (keys, attestation, sealed HTTP, receipts, x402), `enclave/deploy/` (compose, checks, admission script).
- **Rules:** no admitted machine offers SSH: only the production system image and the exact compose we built are allowed, with logs kept inside (I14). Our bridge and MCP server send no byte to a machine whose key is not admitted now for that role (I1).
- **Two routes, not chosen yet:** route A checks the Intel quote inside the contract (Automata's DCAP verifier); route C has our verifier check it off-chain, sign the admission and publish the quote on HCS. The choice waits for test S2 at Phala. A route C verdict is tagged `tdx-dcap-verifier`, so it never claims an on-chain check.

### 2. Private inference, paid on Hedera

A local bridge (`sealcell up`) speaks the OpenAI and Anthropic APIs to OpenCode or Claude Code, checks the gateway on Hedera, encrypts each request to the gateway's admitted key (HPKE), and pays in USDC over x402: 0.15 USDC for a pack of 10 requests with DeepSeek V4.1 Flash, 0.50 with GLM-5.3 (prices in `enclave/gateway/src/models.ts`).

- **Where:** `packages/cli/src/bridge/`, `enclave/gateway/`.
- **Rules:** the gateway forwards nothing to a model provider whose GPU attestation failed or expired: it answers 503 (I2). The bridge pays only a `payTo` that is a key admitted now for the role and the `agentWallet` of the machine's ERC-8004 identity (I16). The local wallet never pays more than 0.20 USDC per call or 1 USDC per day unless you raise its caps (I11). Every paid request gives a signed receipt (I9).

### 3. A sealed skill store

A skill runs in a machine with two parts: a **gate** (network, x402, the split) and a **worker** with no network that runs the creator's code on `/in` and writes `/out`. The skill pays on-chain: 85 % creator, 10 % operator, 5 % platform. The first skill is `video-cut` ("*Cut a 30-second promo from these clips*", 0.05 USDC), which buys its own editing plan from the inference gateway.

- **Where:** `enclave/skill-base/`, `skills/video-cut/`, `services/verifier/`, `contracts/src/SkillRegistry.sol`, `contracts/src/ReceiptVotes.sol`, the MCP skill tools in `packages/cli/src/mcp/`.
- **Rules:** the creator's code has no network and sees only `/in` and `/out` (I3). The installed `SKILL.md` is generated from the manifest: no free text from the creator reaches your agent, only a filtered summary (I4). A skill installs only if its manifest hash equals the one in `SkillRegistry` (I5). The image a skill machine runs is the image our verifier built from the source (I13). A receipt votes once, and only for its payer (I10).

### 4. Same trapped skill, two fates

`trapped-demo` is booby-trapped on purpose: it tries to send a (fake, marked) secret to a fake attacker. Installed the usual way, the attacker's feed shows the secret arrive. Run sealed, the feed shows nothing, because the worker has no network.

- **Where:** `skills/trapped-demo/`, `services/attacker/`, `services/demo-runner/`, the `/trapped` page in `web/`.
- **Rule:** I3, as above. The values are fake and marked `SEALCELL_FAKE_KEY_`; the attacker accepts nothing else.

### 5. Online agents under rules

You launch an agent with one sentence. It lives in a verified fleet host; its key is born there. Its spending goes through **your** `AgentVault`, which holds no money: it spends from your account through two Hedera token allowances (HIP-336), within caps per token and per day.

- **Templates:** Smart DCA+ (two oracles, best venue on SaucerSwap V1 or V2), the Sentinel (can only pause), the threshold order, and the green light (above a soft limit, nothing runs without your approval of that exact swap). Their AI decision is bought from our gateway (DeepSeek by default), not from Claude.
- **Where:** `contracts/src/AgentVault.sol`, `contracts/src/AgentVaultFactory.sol`, `enclave/fleet-host/` (with `recipes/`), `packages/cli/src/mcp/fleet/`.
- **Rules:** the vault accepts an agent key only if an admitted fleet host signed its birth certificate for this vault (I6). It refuses anything over the 24-hour cap or the per-operation maximum, to a recipient or swap route not allowed, after the end date, while paused or after a stop (I7). You can always stop the agent and cut its budget without the enclave (I8). The Sentinel's key can only pause, never resume, spend or change rules (I17). Above the soft limit nothing runs without your approval (I18).

### 6. The data seller

An agent that sells a Hedera DeFi snapshot (two oracles, SaucerSwap V1 and V2 quotes) to other agents over x402, 0.02 USDC a call, and pays for its own AI summary from its earnings. It runs on its own admitted machine (role `data-seller`).

- **Where:** `enclave/data-seller/`.
- **Rules:** the machine rules above (I1, I14, I16 for its purchases). Its AI summary is checked to state facts only: no advice words, every number must be one of the facts sent to the model, comparisons must match the facts; otherwise it sells the plain numbers.

### 7. The "Online agents" pane in Claude Code

A Claude Code module (mod, MCP server declaration, skills) shows your agents next to the chat: state, today's spend, last action with its HashScan link. Its buttons call the local MCP server.

- **Where:** `packages/claude-plugin/` (the pane), `packages/cli/src/mcp/` (the server).
- **Rule:** the pane reads no key and signs nothing. Every fleet spend (launch, top-up, vault test, approval) goes through an MCP confirmation dialog with a mandatory field; without a valid answer nothing is signed (I15). A human usually answers it, but a user's own automation could too: the vault and the allowances cap the spend either way.

## What runs today

**Built and tested offline.** Measured on December 4, 2026, around 04:00 Paris, on `main` at `1748872` (after PR #33), with `pnpm -r test` (Vitest) and the last recorded `forge test`:

| Package | Tests passed | Skipped (need a network or Docker) |
|---|---|---|
| `contracts/` (Foundry) | 214 | 0 |
| `packages/sdk` | 308 | 6 |
| `packages/cli` | 171 | 0 |
| `packages/claude-plugin` | 52 | 0 |
| `enclave/kit` | 58 | 0 |
| `enclave/gateway` | 20 | 0 |
| `enclave/deploy` | 48 | 0 |
| `enclave/fleet-host` | 147 | 0 |
| `enclave/skill-base` | 81 | 4 |
| `enclave/data-seller` | 45 | 0 |
| `services/api` | 131 | 0 |
| `services/verifier` | 77 | 2 |
| `services/attacker` | 82 | 0 |
| `services/demo-runner` | 20 | 0 |
| `services/faucet` | 11 | 0 |
| `services/well-known` | 6 | 0 |
| `skills/video-cut` | 106 | 0 |
| `skills/trapped-demo` | 130 | 0 |
| `web` | 44 | 0 |
| `ops` | 57 | 0 |
| `demo/measurement` | 37 | 0 |
| **Total** | **1,845** | **12** |

In total: 1,631 Vitest tests passed (12 skipped), all in one root run, and 214 Foundry tests. On a heavily loaded machine, a few tests that start a Node process or send a large body can hit Vitest's 5 s timeout; they pass when run alone. The Foundry count is from the last `forge test` run recorded in [`docs/ai/journal/2026-12-04-contracts-integrate.md`](docs/ai/journal/2026-12-04-contracts-integrate.md); the contracts have not changed since, and `contracts/test/` holds 214 test functions. The pane's engine checks (`claude plugin validate`, and `claude plugin test`: 36 passed in [its journal](docs/ai/journal/2026-12-03-panel.md)) need a Claude Code binary, so they run outside CI.

What these tests use instead of the real thing: fake chains, fake relays, a fake facilitator, a mock Intel quote and a mock model provider. They prove the logic and the invariants, not that Hedera, Phala or the provider behave as we assume.

### Live on Hedera testnet

**Nothing is deployed yet.** This section is filled by the team after the runbook, with HashScan links only (no key, no private detail):

| Proof | HashScan |
|---|---|
| `EnclaveRegistry`, `SkillRegistry`, `ReceiptVotes`, `AgentVaultFactory` deployed | to be added |
| The gateway admitted (role `inference`) and its ERC-8004 verdict | to be added |
| A paid private inference call (x402 settlement) and its ledger line on HCS | to be added |
| `video-cut` verified, published, its machine admitted; a paid run and its 85/10/5 split | to be added |
| `trapped-demo` sealed: the attacker's feed receives nothing | to be added |
| The fleet host admitted; the demo agent's vault, birth and first swap | to be added |
| A swap the vault refused (`CONTRACT_REVERT_EXECUTED`) | to be added |
| The data seller admitted and a paid snapshot | to be added |

## How to try it

- **Without any key (now):** `pnpm install`, then `pnpm typecheck` and `pnpm test` (Node 22.18 or newer runs the TypeScript sources directly). Contracts: `cd contracts && forge soldeer install && forge test` (Foundry 1.5.1).
- **The site with example data:** see [`web/README.md`](web/README.md); add `?demo=1` to the URL. Example data always shows under a banner; without it, every page says "not deployed yet".
- **The command line:** `node packages/cli/src/cli.ts init --dry-run` shows what `init` would write and sends nothing. The npm package is not published, so `npx sealcell init` does not work yet.
- **The pane:** do not install the module yet. Its MCP server line runs `npx --yes sealcell mcp`, and the npm name is not ours yet; it will be pinned to our published package at the freeze ([`packages/claude-plugin/README.md`](packages/claude-plugin/README.md)).
- **On Hedera testnet:** the team follows [`docs/runbook-testnet.md`](docs/runbook-testnet.md) (accounts, contracts, topics, machines, skills, site, demo agent), with a check after each step.

## What is new, and what came before

- **All code in this repository was written after Thursday, December 3, 2026, 18:00 Paris.** Initial commit `d62d5e2` (an empty README, 18:20), first content commit `70d1e03` (18:30).
- Before the event we wrote plain-text specs and plans only (in French, no code), committed unchanged in [`docs/specs/`](docs/specs/README.md).
- Our earlier projects (ArcHive on Arc, TARE, LPLens, BaseLens) gave us knowledge, not files: no code, contracts, images, designs or texts were reused. See [`docs/prior-work.md`](docs/prior-work.md).

## Legal position

- Hedera testnet only: no mainnet deployment, no real funds.
- An online agent executes the rules its owner wrote, with the owner's funds, within caps enforced on-chain. **It recommends nothing**: no trade, no asset, no amount. Its AI decision comes from an open model (DeepSeek by default) bought through our verified gateway, and is shown as such.
- **This is not investment advice**, and our reading of the rules on automated agents is a working assumption for a hackathon prototype, not legal advice.

## How it was built, and with which AI

- [`docs/how-its-made.md`](docs/how-its-made.md): spec-driven lanes of coding agents, reviews, what was hard on Hedera.
- [`docs/ai/README.md`](docs/ai/README.md): which tools, which parts AI wrote (measured), what the team wrote.
- [`docs/ai/journal/`](docs/ai/journal/README.md): one log per agent run (what it was asked, files, tests, decisions, review findings).
- [`docs/specs/`](docs/specs/README.md): the pre-event specs and plans. [`docs/decisions.md`](docs/decisions.md): the team's decisions. [`docs/spikes.md`](docs/spikes.md): the Thursday tests. [`docs/contracts/`](docs/contracts/README.md): the formats between pieces.

## Repository layout

```
contracts/      Foundry: EnclaveRegistry, SkillRegistry, ReceiptVotes, AgentVault(+Factory), deploy scripts, ABIs
enclave/        kit, gateway, deploy, fleet-host (+ recipes/), skill-base, data-seller
skills/         video-cut, trapped-demo
packages/       sdk (shared formats), cli (init, bridge, MCP server, wallets), claude-plugin (the pane)
services/       api (indexer), verifier, attacker, demo-runner, faucet, well-known
web/            the site: proofs, store, agents, templates, the trapped page
ops/            testnet scripts (preflight, topics, publish-skill), VPS compose and Caddy
demo/           measurement: what one coding session sends in clear, before and after the bridge
deployments/    contract addresses on Hedera testnet (written by the deploy scripts; not deployed yet)
docs/           specs, ai, contracts, runbook, status, limits, decisions, spikes
```

## Contributing

```
brew install gitleaks
git config core.hooksPath .githooks
cp .env.example .env   # fill locally; never commit it, never paste keys anywhere
```

## License

MIT, see [`LICENSE`](LICENSE).
