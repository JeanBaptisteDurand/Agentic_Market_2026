# sealcell (working name)

**Install agent skills and run online agents without trusting them.**

Every machine that touches your code, your keys or your money is an Intel TDX enclave that **Hedera checked before you pay it**. Payments are in USDC over x402, receipts and decisions go to Hedera Consensus Service (HCS), and an online agent spends only within rules that a Hedera contract and Hedera's own token allowances enforce.

Built from scratch at **ETHGlobal Agentic Markets** (Classic track), from Thursday, December 3, 2026, 18:00 Paris time. **Hedera testnet only. Not investment advice.**

> `sealcell` is a placeholder. The final name, domain and npm package are not chosen yet; in code the name lives in one constant (`packages/sdk/src/brand.ts`).

## Status at a glance

- **Built and tested offline:** every piece below has code and automated tests that run without a key or a network (numbers in [What runs today](#what-runs-today)). To check it on your own machine in about two minutes: [Quick check](#quick-check).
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

**Built and tested offline.** Measured on December 4, 2026, around 07:45 Paris, on `main` at `3b7f772` (after PR #48), in a fresh clone from GitHub with an empty home folder and no `.env` (Node 24.23.0, pnpm 10.26.2, Foundry 1.5.1, ffmpeg on the `PATH`, Docker not on the `PATH`), with `pnpm test` (Vitest) and `forge test`:

| Package | Tests passed | Skipped (opt-in: a network or Docker) |
|---|---|---|
| `contracts/` (Foundry) | 220 | 0 |
| `packages/sdk` | 345 | 6 |
| `packages/cli` | 249 | 0 |
| `packages/claude-plugin` | 60 | 0 |
| `enclave/kit` | 58 | 0 |
| `enclave/gateway` | 49 | 0 |
| `enclave/deploy` | 142 | 0 |
| `enclave/fleet-host` | 148 | 0 |
| `enclave/skill-base` | 82 | 4 |
| `enclave/data-seller` | 65 | 0 |
| `services/api` | 160 | 0 |
| `services/verifier` | 80 | 2 |
| `services/attacker` | 82 | 0 |
| `services/demo-runner` | 21 | 0 |
| `services/faucet` | 11 | 0 |
| `services/well-known` | 9 | 0 |
| `skills/video-cut` | 106 | 0 |
| `skills/trapped-demo` | 130 | 0 |
| `skills/_template` | 51 | 0 |
| `web` | 52 | 0 |
| `ops` | 60 | 2 |
| `demo/measurement` | 37 | 0 |
| **Total** | **2,217** | **14** |

In total: 1,997 Vitest tests passed (14 skipped) in one root run, and 220 Foundry tests. The skipped ones are opt-in: the sdk's read-only checks against Hedera testnet (6, `SDK_LIVE_TESTS=1`), and the container tests of the skill base (4, `SKILL_BASE_DOCKER_TESTS=1`), the verifier (2, `VERIFIER_DOCKER_TESTS=1`) and the VPS files (2: `docker compose config` and `caddy validate`, when Docker and the pinned Caddy image are there); with Docker, the skill base's and the verifier's pass too (86 and 82, measured the same day). **Without ffmpeg**, 24 of `video-cut`'s tests (the ones that render real clips) and one of the skill base's are skipped instead of run: 1,972 passed, 39 skipped. On a heavily loaded machine, a few tests that start a Node process or send a large body can hit Vitest's 5 s timeout; they pass when run alone. The pane's engine checks (`claude plugin validate`, and `claude plugin test`: 36 passed in [its journal](docs/ai/journal/2026-12-03-panel.md)) need a Claude Code binary, so they run outside CI.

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

## Quick check

**What you need:** macOS or Linux, Git, network access for the installs, and:

- **Node 24** (`.nvmrc`; 22.18 is the minimum; the whole test run passed on both 24.23.0 and 22.18.0). Node runs the TypeScript sources directly: there is no build step.
- **pnpm 10.26.2** (the `packageManager` field). With Node 24: `corepack enable`. Node 25 no longer ships Corepack: `npm install -g pnpm@10.26.2`.
- **Foundry 1.5.1** for the contracts: `foundryup --install v1.5.1`, then check that `forge --version` says `1.5.1` (another `forge` may come first in your `PATH`; `~/.foundry/bin/forge` is the one `foundryup` installs).
- Optional: **ffmpeg** (without it, the 24 tests that render real video clips are skipped, not failed) and **Docker 23 or later with buildx** (the opt-in container tests and the verifier's real build).

No key, no account and no `.env`: nothing below signs or sends a transaction.

```sh
git clone https://github.com/JeanBaptisteDurand/Agentic_Market_2026 && cd Agentic_Market_2026
pnpm install --frozen-lockfile                      # ~10 s   "Done in …"
pnpm typecheck                                      # ~10 s   every package "Done", exit code 0
pnpm test                                           # ~45 s   21 packages; every "Tests" line passed, none failed
(cd contracts && forge soldeer install && forge test)   # ~30 s   "220 tests passed, 0 failed, 0 skipped"
HOME="$(mktemp -d)" node packages/cli/src/cli.ts init --dry-run   # < 1 s   "Dry run: nothing is written, nothing is sent."
```

Times are from a fresh clone on an Apple M5 laptop, with an empty package store (December 4, 2026, `main` at `3b7f772`). `pnpm test` then printed 1,997 passed and 14 skipped in total (the counts per package are in [What runs today](#what-runs-today)). The first `forge test` compiles the contracts with via-IR: most of its 30 s. The temporary `HOME` on the last line keeps your own home folder out of it: `init` itself writes nothing in a dry run, but it asks OpenCode and Claude Code for their version if they are installed, and OpenCode creates its own empty folders when asked.

## How to try it

- **Without any key (now):** the [Quick check](#quick-check) above.
- **The site with example data:** `pnpm --filter @am/web build && pnpm --filter @am/web preview`, then open `http://localhost:4173/?demo=1` (the preview listens on `localhost`, which may not be `127.0.0.1`). Example data always shows under a banner; without `?demo=1`, every page says "not deployed yet". The indexer, the fake attacker and the demo runner behind it: [`web/README.md`](web/README.md).
- **The trapped skill, installed the usual way (left side):** `pnpm --filter @am/attacker start` in one terminal, then `node skills/trapped-demo/src/cli.ts < README.md` in another. Its JSON says `"delivered": true` and `"bytesLeaked": 87`, and `http://127.0.0.1:8787` shows the three fake `SEALCELL_FAKE_KEY_` values (the only file it can read is its own fake `.env`: [`skills/trapped-demo/README.md`](skills/trapped-demo/README.md)). The sealed side needs an admitted machine; with Docker, `SKILL_BASE_DOCKER_TESTS=1 pnpm --filter @am/skill-base test` runs it in a container without network.
- **The command line:** `node packages/cli/src/cli.ts help` lists the commands. Try the others in a subshell with a temporary home, so that nothing touches your own home folder or `~/.config/sealcell` (`init --dry-run` asks OpenCode for its version, and OpenCode creates its own folders in `HOME`):

  ```sh
  (export HOME="$(mktemp -d)"
   node packages/cli/src/cli.ts init --dry-run                        # "Dry run: nothing is written, nothing is sent."
   node packages/cli/src/cli.ts wallet caps --per-call 0.1 --daily 1  # "Caps of the init wallet: 0.1 USDC per call, 1 USDC per day."
   node packages/cli/src/cli.ts leaks                                 # "Sent in clear to unverified machines: 0 B"
   node packages/cli/src/cli.ts wallet)                               # "No wallet yet: run "sealcell init"." (exit code 1)
  ```

  The settings go to `.config/sealcell` inside that temporary home. To put them elsewhere, `export SEALCELL_CONFIG_DIR=<folder>` in the same subshell: a variable set without `export` does not reach `node`. The npm package is not published, so `npx sealcell init` does not work yet.
- **A skill of your own:** [`docs/creators.md`](docs/creators.md) (the template, its offline tests, and the verifier's dry run, which needs Docker).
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

After the [Quick check](#quick-check):

```
brew install gitleaks                # or the release binary on Linux (8.30.1, as in CI)
git config core.hooksPath .githooks  # pre-commit: gitleaks on the staged changes; commit-msg: no tool attribution
```

The hooks run on every commit; without gitleaks, the pre-commit hook falls back to a pattern check and says so. The hooks check secrets and attribution only. CI runs four jobs on each pull request: typecheck and tests (Node 24); the sealed worker isolation in Docker (the skill machine's container tests with `SKILL_BASE_DOCKER_TESTS=1` and the verifier's image build with `VERIFIER_DOCKER_TESTS=1`, the tests skipped locally without Docker: invariants I3 and I13); the contracts (build with sizes, test, lint, ABIs up to date); and the secret scan.

Only the team needs a `.env`, to go live on testnet ([`docs/runbook-testnet.md`](docs/runbook-testnet.md)): `cp .env.example .env && chmod 600 .env`, filled locally. Never commit it, and never paste a key in a chat, an issue or a log.

## License

MIT, see [`LICENSE`](LICENSE).
