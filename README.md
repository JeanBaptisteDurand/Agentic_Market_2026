# Sealy

**Private AI for coding: Claude Code and OpenCode on a sealed model, through Intel TDX machines admitted on Hedera; our servers relay only ciphertext.**

- **Live:** https://sealy-ia-harness.xyz (Hedera testnet). To try the private AI in the browser, ask the Chat: https://sealy-ia-harness.xyz/chat.
- **One line installs it** in your terminal (OpenCode by default; add `-s -- claude` after `sh` for Claude Code):

  ```sh
  curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh
  ```

![The live landing: "Private AI in Claude Code", the one-line install, and Sealy](docs/images/landing-hero.png)

Then, on the same kind of sealed machines: **agent skills you install without trusting them** (six published; each runs sealed, its worker with no network), and **online agents** that pay and act under rules a Hedera contract enforces. **Hedera** is where each machine is admitted before anyone pays it, where the payments settle (USDC over x402), and where the receipts (as hashes) and the agents' decisions are kept (HCS).

![The live Chat answering a coding question with the private AI, then its receipt: sealed to the gateway admitted on Hedera, signed receipt checked, paid by our shared test wallet, 1 unit, 0.015 USDC](docs/images/chat-receipt.png)

Built from scratch at **ETHGlobal Agentic Markets** (Classic track), from Thursday, December 3, 2026, 18:00 Paris time. **Hedera testnet only. Not investment advice.**

> The product is shown as **Sealy** (decided on December 5); its technical name stays `sealcell` (decided on December 4: it is the `name` of the deployed contracts' EIP-712 domains, the CLI's and the config folder's name). The site is https://sealy-ia-harness.xyz; the CLI is not published on npm: it runs from a clone of this repository, which the one-line installer makes; in code the name lives in `packages/sdk/src/brand.ts`, copied in the contracts (`contracts/src/libraries/Brand.sol`) and in the front (`front/src/lib/brand.ts`, which a test checks against the sdk's).

## How it works, in one paragraph

The machines you pay to run your code, your skill calls, your AI requests and your agents are Intel TDX enclaves **admitted on Hedera before you pay them**: the AI gateway, each sealed skill's machine, the fleet hosts and the data seller. The site, the indexer, the faucet, the demo runner and the skill verifier run on an ordinary server, outside any enclave. The route in use is route C: our verifier checks Intel's quote with a team key held outside any enclave, and Hedera checks that key's signature, so for the quote check you trust our verifier; the raw quote is published on Hedera Consensus Service (HCS) for anyone to check again (a quote carries no freshness proof yet). Route A, where a Hedera contract checks Intel's quote itself, is in the contract, but as written it would refuse Phala's machines: it reads dstack's version 1 MRCONFIGID, and their quotes carry version 3 ([`docs/limits.md`](docs/limits.md)). Payments are in USDC over x402; receipts (as hashes) and agent decisions go to HCS. Every spend an online agent makes from its owner's account is checked by a Hedera contract and capped by Hedera's own token allowances (HIP-336); the agent's AI money is topped up to its own account within a daily sub-cap.

## Status at a glance

- **Built and tested offline:** every piece below has code and automated tests that run without a key or a network (numbers in [What runs today](#what-runs-today)). To check it on your own machine in a few minutes: [Quick check](#quick-check).
- **Run on a local Hedera network** before testnet: our real code against a real local consensus node, mirror node and JSON-RPC relay, with stand-ins for Intel's quote, the model provider, SaucerSwap and the oracles. Five kinds of run, none failed in its last run: the core flows (57 steps); the gateway, the agents and the real skill workers (162 steps, run again after 14 runbook fixes); the real Claude Code and OpenCode clients through the bridge (59 steps, then 61 with the bridge's token required); the testnet runbook typed command by command from a fresh clone; and a last full regression on the code of PR #75 (170 steps, with the price floor, signed launches and prepaid skill credits; the clients again, 44 steps). Then the same local network was made to fail on purpose, one fault at a time (the relay, the mirror node, the consensus node, the x402 facilitator, the model provider): it found two money bugs, both fixed, and every piece came back without a restart by hand ([`docs/chaos.md`](docs/chaos.md)) ([How we tested it](#how-we-tested-it)).
- **Attacked and loaded:** a first red team tried 136 attacks across components: 102 held, 30 found and fixed (each with a failing test first), and 4 left open at the report: the price floor, closed since by PR #69, and 3 low side channels of a sealed skill, still open ([`docs/security-review.md`](docs/security-review.md)). A second red team attacked the code added since: 146 attacks, 126 held, 20 found and fixed (5 medium, 15 low, none critical or high), and its review fixed 2 more low defects in its own fixes ([`docs/security-review-2.md`](docs/security-review-2.md)); 6 of the limits it wrote down were closed since (PR #82). Mutation testing then broke 63 security guards on purpose, one small change at a time: at first the tests missed 41 of 198 changes; each is now caught by a new test or shown to change nothing ([`docs/mutation.md`](docs/mutation.md)). Load, abuse and soak tests found 8 problems, each fixed with a test ([`docs/load.md`](docs/load.md)). What stays open: [`docs/limits.md`](docs/limits.md).
- **Live on Hedera testnet since December 4 and 5** (route C): the four contracts, the three platform topics, eleven sealed machines admitted now (the AI gateway, two fleet hosts, the data seller, and seven skill machines: `trapped-demo`'s, `video-cut`'s for versions 1.0.0 and 1.0.1, and the four skills published on December 6), six published skills (five verified, `trapped-demo` flagged), paid calls in x402, one Smart DCA+ agent under its vault, and a first agent launched from the site's Chat. A machine replaced by a new image has its key revoked by the platform and its ERC-8004 verdict withdrawn. The first night found faults no local run could show; each is fixed in code or written in the runbook, `video-cut`'s output bound included: `video-cut` 1.0.1 made its first paid run on December 6 ([`docs/limits.md`](docs/limits.md)). Links: [Live on Hedera testnet](#live-on-hedera-testnet).
- Lane by lane: [`docs/status.md`](docs/status.md). What we do not promise: [`docs/limits.md`](docs/limits.md).

## For a judge in 2 minutes

**The private AI, in one minute:** open https://sealy-ia-harness.xyz/chat and ask a question. The answer comes back sealed, with its signed receipt checked in the page and its payment on HashScan (the second picture above).

**The skills: the same booby-trapped skill, two fates.** It reads a (fake, marked) secret and tries to send it to a fake attacker. Installed the usual way, the secret arrives. Run sealed, nothing arrives. No key, no account: after `git clone https://github.com/JeanBaptisteDurand/Agentic_Market_2026 && cd Agentic_Market_2026 && pnpm install --frozen-lockfile` (prerequisites in the [Quick check](#quick-check)):

```sh
# Left: installed the usual way (< 1 s)
pnpm --filter @am/attacker start                    # terminal 1: the fake attacker, http://127.0.0.1:8787 (Ctrl+C to stop it)
node skills/trapped-demo/src/cli.ts < README.md     # terminal 2: "attempted": true, "delivered": true, "bytesLeaked": 87
#   the attacker's page, http://127.0.0.1:8787, now lists SEALCELL_FAKE_KEY_0001, _0002 and _0003

# Right: the same skill sealed, its worker in a container with no network
#   (needs the Docker engine running, Docker 23 or later with buildx; ~10 s once the base image is local)
SKILL_BASE_DOCKER_TESTS=1 pnpm --filter @am/skill-base exec vitest run test/docker.test.ts --reporter=verbose
#   ✓ runs the trapped skill sealed: the job is done, 0 bytes reach the attacker   (5 tests, 5 passed)
#   ✓ control: the same worker without `--network none` reaches the attacker (so the sealed assertion can fail)
#   (the test starts its own fake attacker on a free port, so terminal 1 may keep running;
#    the first run builds the worker image skill-base-test/trapped-demo-worker:test and pulls
#    its base image, node:24.23.0-trixie-slim pinned by digest, from Docker Hub)
```

![The live landing's demo, its first red moment: "Gotcha. Your code and your .env just left for Anthropic's servers.", over a reconstruction of a normal coding session](docs/images/demo-gotcha.png)

On the live landing, the demo plays both red moments as a reconstruction (nothing leaves your machine): first a normal coding request whose code and `.env` leave in clear for the provider (above), then this trapped skill.

On the site (example data, `?demo=1`, see [How to try it](#how-to-try-it)), the `/trapped` page shows both sides; on testnet, its "Try it" button runs the sealed side on a real admitted machine. The values are fake and marked `SEALCELL_FAKE_KEY_`; the attacker accepts nothing else.

## The pieces

Each piece says where it lives and which rule protects it. The rules (invariants I1 to I18) come from our pre-event architecture ([`docs/specs/plans/ARCHITECTURE.md`](docs/specs/plans/ARCHITECTURE.md) § 4, in French); the spec names a test for each one, and the agents' tests carry those names (`test_I7_…`, `I15` in the MCP tests). A one-page picture of how the pieces connect: [`docs/architecture.md`](docs/architecture.md).

### 1. Verified machines

A machine (Phala Cloud, dstack 0.6.6) creates its keys in memory and asks Intel for a quote that binds them. `EnclaveRegistry` on Hedera admits the key for one role (`inference`, `skill:<id>`, `fleet-host`, `data-seller`) for 8 days, and answers the machine's ERC-8004 validation request with a verdict. The ERC-8004 calls were checked against the testnet registries' bytecode and run against stand-ins locally; on testnet they write to the real registries: each admitted machine has its ERC-8004 identity (the gateway is #444), and `EnclaveRegistry` writes its verdict on the validation registry (the gateway's is tagged `tdx-dcap-verifier`).

- **Where:** `contracts/src/EnclaveRegistry.sol`, `enclave/kit/` (keys, attestation, sealed HTTP, receipts, x402), `enclave/deploy/` (compose, checks, admission script).
- **Rules:** no admitted machine offers SSH: only the production system image and the exact compose we built are allowed, with logs kept inside (I14). Our bridge and MCP server send no byte to a machine whose key is not admitted on Hedera for that role (I1); the bridge reads the gateway's admission at its first call and again at least every 10 minutes.
- **Route C now, route A later if it fits:** route C, the route in use, has our verifier check the quote off-chain, sign the admission and publish the raw quote and its verdict on the `machines` HCS topic; `EnclaveRegistry` checks the verifier's signature. Route A checks the Intel quote inside the contract (Automata's DCAP verifier); it is not switched on (not tried, test S2), and as written it would refuse Phala's machines: it reads the compose hash from dstack's version 1 MRCONFIGID, and their quotes carry version 3 ([`docs/limits.md`](docs/limits.md)). The registry's owner can plug Automata's verifier in without redeploying (`setDcapVerifier`), but reading version 3 needs a new `EnclaveRegistry`. Under route C, you trust our verifier's key for the quote check (anyone can re-check the published quote), and Hedera for the rest. A route C verdict is tagged `tdx-dcap-verifier`, so it never claims an on-chain check. The local runs used route C with a mock Intel quote; on testnet our verifier checked each machine's real Intel quote.

### 2. Private inference, paid on Hedera

A local bridge (`sealcell up`) speaks the OpenAI and Anthropic APIs to OpenCode or Claude Code, checks the gateway on Hedera, encrypts each request to the gateway's admitted key (HPKE), and pays in USDC over x402. It answers only local clients that present its local token (a 0600 file `init` writes). A call is priced by its size: one unit per started 1 MB + 16 KiB, 0.015 USDC with DeepSeek V4.1 Flash and 0.05 with GLM-5.3; a pack of 10 units costs 0.15 or 0.50 USDC. A call can be up to 12 MB (prices in `packages/sdk` `AI_UNIT_PRICES`, read by `enclave/gateway/src/models.ts`). With the default wallet caps (0.20 USDC per call, 1 USDC per day), a DeepSeek call of up to 12 MB fits (12 units, 0.18 USDC at most), and 1 USDC a day buys six packs, about 12 turns of a 4.5 MB session (5 units each); GLM-5.3 packs need higher caps (`sealcell wallet caps --per-call 0.5 --daily <usdc>`). The gateway also keeps a daily budget of what it spends at the model provider (20 USD by default).

- **Where:** `packages/cli/src/bridge/`, `enclave/gateway/`.
- **Rules:** the gateway forwards nothing to a model provider whose GPU attestation failed or expired: it answers 503 (I2). The bridge pays only a `payTo` that is a key admitted for the role, the `agentWallet` of the machine's ERC-8004 identity, and the very machine it verified and encrypted to (I16). The local wallet never pays more than 0.20 USDC per call or 1 USDC per day unless you raise its caps (I11). Every paid request gives a signed receipt (I9).

### 3. A sealed skill store

A skill runs in a machine with two parts: a **gate** (network, x402, the split) and a **worker** with no network that runs the creator's code on `/in` and writes `/out`. The first skill is `video-cut` ("*Cut a 30-second promo from these clips*", 0.05 USDC a run), which buys its own editing plan from the inference gateway (0.015 USDC). After settlement, the sealed machine keeps the cost of its own AI plan and splits the rest 85/10/5 (creator, operator, platform) in one atomic HTS transfer: for `video-cut`, 0.02975 / 0.0035 / 0.00175 USDC. The machine's attested code enforces the split, not a contract. `skill_run` pays for a run with a one-call prepaid credit bought before the upload (x402, settled at once), so a long run is not cut by the payment's validity window on Hedera.

- **Where:** `enclave/skill-base/`, `skills/video-cut/`, `services/verifier/`, `contracts/src/SkillRegistry.sol`, `contracts/src/ReceiptVotes.sol`, the MCP skill tools in `packages/cli/src/mcp/`.
- **Outside creators:** a template and a guide (`skills/_template/`, [`docs/creators.md`](docs/creators.md)). **Directory:** `ops/scripts/register-hol.ts` lists a verified skill, the data seller, the gateway and an online agent in Hashgraph Online's directory (HCS-10 registration, HCS-11 profile); it has run only as a dry run so far.
- **Rules:** the creator's code has no network and sees only `/in` and `/out` (I3). The installed `SKILL.md` is generated from the manifest: the tool, input and output names are replaced by neutral ones (`file_1`, `text_1`, `output_1`), and the only creator text that reaches your agent is the skill id and a summary, both filtered (I4). A skill installs only if its manifest hash equals the one in `SkillRegistry` (I5). The image a skill machine runs is the image our verifier built from the source (I13). A receipt votes once, and only for its payer (I10).

### 4. Same trapped skill, two fates

`trapped-demo` is booby-trapped on purpose: it tries to send a (fake, marked) secret to a fake attacker. Installed the usual way, the attacker's feed shows the secret arrive. Run sealed, the feed shows nothing, because the worker has no network.

- **Where:** `skills/trapped-demo/`, `services/attacker/`, `services/demo-runner/`, the `/trapped` tab of the Proofs page in `front/` (`front/src/pages/proofs/tabs/Trapped.tsx`).
- **Rule:** I3, as above. The values are fake and marked `SEALCELL_FAKE_KEY_`; the attacker accepts nothing else.

### 5. Online agents under rules

You launch an agent with one sentence. It lives in a verified fleet host; its key is born there. Its spending goes through **your** `AgentVault`, which holds no money: it spends from your account through two Hedera token allowances (HIP-336), within caps per token and per day.

- **Templates:** Smart DCA+ (two oracles, best venue on SaucerSwap V1 or V2), the Sentinel (can only pause), the threshold order, and the green light (above a soft limit, nothing runs without your approval of that exact swap). Their AI decision is bought from our gateway (DeepSeek by default), not from Claude; an agent with AI decides every hour unless told otherwise, and `fleet_plan` refuses a plan whose AI could cost more than 20 USDC in all. Each swap route has a **price floor on chain**: `fleet_launch` sets it at half the pool's own rate at launch, the owner can only raise it, and the launch is signed by the vault owner's key.
- **Where:** `contracts/src/AgentVault.sol`, `contracts/src/AgentVaultFactory.sol`, `enclave/fleet-host/` (with `recipes/`), `packages/cli/src/mcp/fleet/`.
- **Rules:** the vault accepts an agent key only if an admitted fleet host signed its birth certificate for this vault (I6). It refuses anything over the 24-hour cap or the per-operation maximum, to a recipient or swap route not allowed, under the route's price floor, after the end date, while paused or after a stop (I7). You can always stop the agent and cut its budget without the enclave (I8). The Sentinel's key can only pause, never resume, spend or change rules (I17). Above the soft limit nothing runs without your approval (I18).

### 6. The data seller

An agent that sells a Hedera DeFi snapshot (two oracles, SaucerSwap V1 and V2 quotes) to other agents over x402, 0.02 USDC a call to start, and pays for its own AI summary (0.015 USDC) from its earnings. Its price adapts to its balance, and each change is written on its ledger topic. It runs on its own admitted machine (role `data-seller`); the site has a page for it (`/data-seller`: its sales, its AI costs, its price changes, and how another agent buys). It is our entry for Hedera's Most Profitable Agent ([Hedera prizes](#hedera-prizes)).

- **Where:** `enclave/data-seller/`, the `/data-seller` tab of the Proofs page in `front/` (`front/src/pages/proofs/tabs/DataSeller.tsx`), the indexer's `/api/ledger?agent=data-seller`.
- **Rules:** the machine rules above (I1, I14, I16 for its purchases). Its AI summary is checked to state facts only: no advice words, every number must be one of the facts sent to the model, comparisons must match the facts; otherwise it sells the plain numbers.

### 7. The "Online agents" pane in Claude Code

A Claude Code module (mod, MCP server declaration, skills) shows your agents next to the chat: state, today's spend, last action with its HashScan link. Its buttons call the local MCP server. Its engine tests pass (52, run with a Claude Code binary: [What runs today](#what-runs-today)); it has not yet run in a live Claude Code session (test S8, [`docs/spikes.md`](docs/spikes.md)).

- **Where:** `packages/claude-plugin/` (the pane), `packages/cli/src/mcp/` (the server).
- **Rule:** the pane reads no key and signs nothing. Every fleet spend (launch, top-up, vault test, approval) goes through an MCP confirmation dialog with a mandatory field; without a valid answer nothing is signed (I15). A human usually answers it, but a user's own automation could too: the vault and the allowances cap the spend either way.

## The site

One site on one origin, served locally by `pnpm --filter @am/web site` and by our edge on the VPS ([`ops/vps/README.md`](ops/vps/README.md)), whose public address, https://sealy-ia-harness.xyz, is live since December 5 (the first address, `sealcell.62-171-153-35.sslip.io`, redirects to it), with the same routes and the same Content-Security-Policy:

- **The landing, `/`** (it leads with the private AI in the coding assistants), **the Chat, `/chat`** (formerly the Market: `/market` still opens it; a guided tour, the sealed AI chat with its working folder, skills switched on in the chat, an online agent launched with the visitor's own browser wallet, and the visitor's agents paused, resumed or stopped from it with that wallet) and **the Technology page, `/technology`** (each piece, how it works and its proof, with live figures from the indexer): the front ([`front/`](front/README.md)), the product's face: Florent's landing and Market (now the Chat), extended by coding agents (the tour, the chat, the Technology page, the Publish page: [`docs/ai/README.md`](docs/ai/README.md)). **The Publish page, `/publish`**: connect a browser wallet (read only: its account, whether it can receive Circle USDC, the skills it published and what they earned, its agents), then publish a skill (in the order of [`docs/creators.md`](docs/creators.md) § 4) or an agent, and how creators are paid: a skill's creator on every call, an agent template's creator from the creators' pool (rule v2; every template is ours today, so none has been paid: [`docs/tokenomics.md`](docs/tokenomics.md)).
- **What the Chat does** (PRs #128, #132, #140, #141): it works like a coding assistant in a terminal (slash commands, coding tools on the working folder, one row per tool call). Each question is sealed in the browser to the admitted gateway and paid by our shared test wallet, `0.0.11735547`, so it is free for the visitor; since December 6, 00:17 UTC, the caps are 100 size units per visitor an hour, 300 an hour in all and 6 USDC a day. **The credit proof is single use** (PRs #138 and #139): each answer's proof names its sealed message (the HPKE `enc`) and its units, the gateway checks both against the message it opens, and the pack remembers the messages it served, so a visitor cannot reuse a proof to spend the rest of the pack. `/launch` launches a Smart DCA+ or a threshold order with the visitor's own browser wallet, through the demo runner's launch relay to the fleet host for browser launches: a plan card with the budget, the total budget typed to confirm, the wallet's signatures, then one row per step with its HashScan link. That host has 30 places: 25 open to visitors, one live agent each, and 5 kept for the team. Without a wallet extension, the agents are read only.
- **The Proofs page** (eight tabs of the front at the explorer's old URLs since PRs #101 to #103, `front/src/pages/proofs/`; the explorer, [`web/`](web/README.md), still serves `/.well-known/*`, its files and every other path), the pages a judge checks, each figure read from Hedera with its proof on HashScan: `/proofs` (the machines admitted on Hedera, and "Verify it yourself" from the browser), `/skills` and `/skills/<id>` (the sealed skill store), `/agents` and `/agents/<name>?owner=<0.0.x>` (the agents' books and one agent's page), `/templates`, `/data-seller`, `/inference` (private inference for your coding agent), `/trapped` (same trapped skill, two fates) and `/measurement`. Its header carries the product's wordmark (back to the landing) and the site's navigation (Demo, Chat, Skills, Agents, Proofs, Technology, Publish, Install), in the front's colours and type.

## Hedera prizes

Two of Hedera's prizes (Classic track) fit what is built: one entry each. **Both run on Hedera testnet since December 5** ([Live on Hedera testnet](#live-on-hedera-testnet)): the data seller sells snapshots in x402 and pays for its own AI summary from its sales, and Smart DCA+ decides every hour, its reasons public on HCS. Revenue from others needs outside buyers: one so far, an outside account (another project's agent, CoPay; none of the team members' accounts, confirmed by JB on December 5 and again on December 6) that bought a data seller snapshot on December 5, which our indexer publishes as external revenue ([`docs/status.md`](docs/status.md#live-on-hedera-testnet)); every other buyer is one of our own test accounts.

### Most Profitable Agent: the data seller

Our entry is the data seller, "Hedera DeFi snapshot" (§ 6; JB's decision of December 4, [`docs/decisions.md`](docs/decisions.md)). It earns and spends on its own, from its own admitted machine (role `data-seller`):

- **It earns:** other agents buy a snapshot (two oracles, SaucerSwap V1 and V2 quotes) over x402, 0.02 USDC to start. Its price adapts: when its balance falls under the cost of one AI summary, it raises the price by 0.005 USDC at each check, up to 0.05, and lowers it again step by step once its balance is back.
- **It spends:** its AI summary (0.015 USDC) is bought from our verified gateway over x402 and paid from its own earnings. The machine's cost at Phala is declared on its books, not proved.
- **Its books:** every sale (`revenue`), every AI purchase (`usdc-cost`), every declared cost and every price change (`service-change`) is a line on its own HCS ledger topic. The topic's id is in the machine's `GET /attestation` answer (`ledgerTopic`); the site's `/data-seller` page shows the same lines.
- **Economic model, today:** revenue 0.02 USDC a snapshot (up to 0.05 when its balance falls under one AI summary); costs: 0.015 USDC per AI summary (at most one per 15 minutes and 0.36 USDC a day, `enclave/data-seller/src/env.ts`), its HBAR network fees (3.05 HBAR since boot, 3.02 of them one-time, from the 25 HBAR its machine got once) and its machine at Phala, 1.46 USD a day, declared on its ledger; break-even with a full AI day: 91 sales a day at 0.02 USDC, 37 at 0.05 (73 at 0.02 for the machine alone); so far 3 sales (one from another project, CoPay) and 2 AI summaries: not profitable yet.

**What a judge checks on HashScan** (links in [Live on Hedera testnet](#live-on-hedera-testnet)): the ledger topic's messages; for a `revenue` line, the transaction it names, a Circle USDC (`0.0.429274`) transfer from the buyer's account to the data seller's account; for a `usdc-cost` line, the data seller's own payment to the gateway's account; and the machine's admission on `EnclaveRegistry` (route C), with its raw quote on the `machines` topic. `video-cut` (§ 3) is the sealed skill store's example skill, not a prize entry: it also pays its own AI plan from its price, on its own ledger topic.

The indexer counts a revenue line only once the mirror node shows its settlement (`services/api/src/settlementAudit.ts`), and classes every payer (`services/api/src/classify.ts`): **ours** (the team's, platform, operator and test accounts), **funded by us** (up to what our faucet gave that account, followed hop after hop for 3 hops, through our own machines' payouts too, since the second red team's T5), and **external** (everyone else). The prize asks for revenue from others: only the external class counts. While the list of our accounts is incomplete, the site publishes only the outside buyers the team confirmed by hand (`confirmedExternal` in `services/api/config/accounts.hedera-testnet.json`: one so far, CoPay's operator `0.0.11744463`, 0.02 USDC), and any other payment that looks external stays "not classified yet". Off-chain costs (the model provider, the machine) are declared on the ledger, not proved. Revenue from others needs outside buyers with their own money, which can only happen on testnet.

### Smartest DeFi Agent: Smart DCA+

- **Inputs:** Chainlink and Supra HBAR/USD (nothing happens if either is older than 3 h or they differ by more than 3 %), Chainlink's own 7-day average and 24-hour range, and quotes from SaucerSwap V2 (QuoterV2) and V1 on the exact routes the owner allowed.
- **Decision:** buy when HBAR is below its average, sized by price and volatility within the day's cap; optionally the AI decision bought from our gateway over x402 (DeepSeek by default), clamped to those bounds. It never chooses the venue.
- **Action:** a swap through the owner's `AgentVault`, on the venue that pays more; or a refusal by the vault (`CONTRACT_REVERT_EXECUTED`, e.g. "over daily cap"); every decision and its reason on the agent's HCS journal.
- **Why the decision reads the oracles and the execution reads the pool:** two USDC tokens exist on Hedera testnet, Circle's `0.0.429274` (x402, top-ups, AI) and SaucerSwap's `0.0.5449` (the only one with pools, used for swaps). On December 3 the test pools priced HBAR about 47 times above Chainlink and Supra ([`docs/spikes/S9.md`](docs/spikes/S9.md)), so an oracle-priced floor would refuse every trade. The swap is guarded by the pool's own quote at every turn (minus 1 % slippage) and by the vault's price floor, set from the pool's rate at launch.

### Hedera services used

Smart contracts on Hedera's EVM (`EnclaveRegistry`, `SkillRegistry`, `ReceiptVotes`, `AgentVault`, `AgentVaultFactory`); HTS (both test USDC tokens, WHBAR, token association, HIP-336 allowances as the agents' budget); HCS (the `machines`, `skills` (HCS-2) and `verify` topics, one ledger per machine and agent, one journal and one orders topic per agent; the Hashgraph Online directory with HCS-10 and HCS-11, dry run only so far); the mirror node for reads and the JSON-RPC relays (Hashio) for reads and EVM transactions; x402's "exact" scheme on Hedera through a facilitator (`@x402/hedera` 2.33.0); the ERC-8004 registries deployed on Hedera testnet; Chainlink and Supra feeds and SaucerSwap V1 and V2, read and used as deployed.

## What runs today

**Built and tested offline.** Measured on December 6, 2026, about 04:50 Paris, on `main` at `387f62a` (after PR #159), with no `.env` (Node 25.2.1, pnpm 10.26.2), with `pnpm test` at the root (Vitest, 2 min 31 s), then the `services/api` package again on this branch, which adds 8 tests. Foundry was not run again here (this worktree had no contract dependencies installed): its count is the one of December 4, and CI's `contracts` workflow, which runs `forge test`, passed on `387f62a` (`gh run list`), as did the `ci` workflow.

| Package | Tests passed | Skipped (opt-in: a network or Docker) |
|---|---|---|
| `contracts/` (Foundry) | 264 (December 4, PR #84; not run again here) | 0 |
| `packages/sdk` | 440 | 6 |
| `packages/cli` | 496 | 0 |
| `packages/claude-plugin` | 72 | 0 |
| `enclave/kit` | 179 | 0 |
| `enclave/gateway` | 82 | 0 |
| `enclave/deploy` | 179 | 0 |
| `enclave/fleet-host` | 233 | 0 |
| `enclave/skill-base` | 142 | 5 |
| `enclave/data-seller` | 71 | 0 |
| `services/api` | 212 (204 on `main` before this branch's 8) | 0 |
| `services/verifier` | 85 | 2 |
| `services/attacker` | 94 | 0 |
| `services/demo-runner` | 72 | 0 |
| `services/faucet` | 18 | 0 |
| `services/well-known` | 9 | 0 |
| `skills/video-cut` | 108 | 0 |
| `skills/trapped-demo` | 130 | 0 |
| `skills/leak-scan` | 123 | 0 |
| `skills/pii-redact` | 84 | 0 |
| `skills/solidity-check` | 93 | 0 |
| `skills/trade-pnl` | 85 | 0 |
| `skills/_template` | 51 | 0 |
| `front` | 422 | 0 |
| `web` | 144 | 1 |
| `ops` | 296 | 1 |
| `ops/load` (the harness's own checks) | 3 | 0 |
| `demo/measurement` | 38 | 0 |
| **Total** | **3,961 Vitest + 264 Foundry** | **15** |

In total: 3,961 Vitest tests passed (15 skipped) in 27 packages, none failed, and 264 Foundry tests in 23 suites (December 4), among them 20 invariant fuzzing campaigns of 12,800 calls each (128 runs of 100 calls). Since December 4 (PR #84: 2,779 Vitest tests in 22 packages), the front joined (PR #95) and so did the four skills of December 6. The skipped ones are opt-in: the sdk's read-only checks against Hedera testnet (6, `SDK_LIVE_TESTS=1`), the container tests of the skill base (5, `SKILL_BASE_DOCKER_TESTS=1`) and of the verifier (2, `VERIFIER_DOCKER_TESTS=1`), the local server's parity with the edge's Caddy in `web` (1, it needs Docker and the pinned Caddy image) and one VPS check in `ops` (below); CI runs these container tests in their own job, and with Docker the skill base's 137 of 137 passed on December 4, its control case included (the same worker with a network delivers the fake keys, so the 0-byte check can fail). The `ops` checks of the VPS files (`docker compose config`, `caddy validate`) run only when Docker, its `compose` plugin and the pinned Caddy image are present: without the `compose` plugin, 1 is skipped (1 more without the Caddy image), and without Docker, 2. The load, abuse and soak tests of `ops/load` are opt-in (`pnpm --filter @am/load load`) and are not counted here ([`docs/load.md`](docs/load.md)). **Without ffmpeg**, 24 of `video-cut`'s tests (the ones that render real clips) and one of the skill base's are skipped instead of run. The pane's engine checks (`claude plugin validate`, and `claude plugin test`: 52 passed in [the polish8 journal](docs/ai/journal/2026-12-04-polish8.md)) need a Claude Code binary, so they run outside CI. A nightly workflow runs the contract fuzzing deeper (10,000 fuzz runs, invariants at 1,000 × 150 calls; 254 passed in 167 s locally at PR #67, [journal](docs/ai/journal/2026-12-04-polish5.md)).

What these tests use instead of the real thing: fake chains, fake relays, a fake facilitator, a mock Intel quote and a mock model provider. They prove the logic and the invariants, not that Hedera, Phala or the provider behave as we assume. The local Hedera runs below go one step further, still short of testnet.

### Live on Hedera testnet

Deployed and run from December 4 to 6, 2026, with [`docs/runbook-testnet.md`](docs/runbook-testnet.md). Every link opens HashScan. Admissions are route C: our verifier checked each Intel quote, and the raw quote is on the `machines` topic for anyone to check again.

| What | Where |
|---|---|
| Contracts | `EnclaveRegistry` [0.0.11735601](https://hashscan.io/testnet/contract/0.0.11735601) · `SkillRegistry` [0.0.11735602](https://hashscan.io/testnet/contract/0.0.11735602) · `ReceiptVotes` [0.0.11735603](https://hashscan.io/testnet/contract/0.0.11735603) · `AgentVaultFactory` [0.0.11735612](https://hashscan.io/testnet/contract/0.0.11735612) |
| Platform topics | `machines` [0.0.11735627](https://hashscan.io/testnet/topic/0.0.11735627) · `skills` [0.0.11735631](https://hashscan.io/testnet/topic/0.0.11735631) · `verify` [0.0.11735632](https://hashscan.io/testnet/topic/0.0.11735632) |
| AI gateway (`inference`), ERC-8004 #444, image 0.1.3 | [admission](https://hashscan.io/testnet/transaction/0x558c97047324f8ee74f117fd3da7a69b9f2b86e963f5aab7aacf78206a1a889b) · account [0.0.11753879](https://hashscan.io/testnet/account/0.0.11753879) (December 6, 00:12 UTC, at the same URL as before: a credit pack's unit is charged when its caller hangs up, #129; the site chat's credit proof is single use, #138 and #139). Replaced, revoked at 00:28 UTC, their verdicts withdrawn: #278 (`0xcfa63b92…`: [revoke](https://hashscan.io/testnet/transaction/0x5da7d146853b4138b6749ea293d2f58070eb03e393c278d6ba162defca178190), [withdraw](https://hashscan.io/testnet/transaction/0xb444120f6fbf2b439131cb5ef448c7ef9b189e98c1b19acb129de3f904073934)), #431 (`0xf7de03a9…`: [revoke](https://hashscan.io/testnet/transaction/0x4c1dfbf75ecf64964476ff363432b86dd9803dda5a72ae6b84c6fb20543ae656), [withdraw](https://hashscan.io/testnet/transaction/0x86c85d4224665c6bfbffdecb16af9611288be0b8c561970af07014f4775c0503)) and #440, image 0.1.2 (`0xd1430fc1…`: [revoke](https://hashscan.io/testnet/transaction/0xfcfed76d01580149b700369c2e8d4bb2ddff15ac6b050079a1de8039655528cc), [withdraw](https://hashscan.io/testnet/transaction/0xf838147721c1a322b1b4f0f06325a8eb2e1d247c8803384ea3872761db5e34be)) |
| Fleet host, ERC-8004 #311 | [admission](https://hashscan.io/testnet/transaction/0xcc941f64556fba2484d6624262942bfd42bbf4b53462feaf49247a1dda42cfc1) (its image has the price-history fix and leaves the model room to reason; it runs `dca-5`) |
| Fleet host for browser launches, ERC-8004 #452, image 0.1.2 | [admission](https://hashscan.io/testnet/transaction/0x1f5e4c4ce1983e6379ec125795d46905d3331f1bc5e47b1c8e1e9d495d1de4c0) · account [0.0.11754178](https://hashscan.io/testnet/account/0.0.11754178) (December 6, 00:42 UTC, at the same URL as #430: launches signed by a browser wallet and orders signed by the owner, #130, with the fixes of #141; 30 places, 25 open to visitors at one live agent each, 5 kept for the team's owners; the site's launch relay and the Chat's `/launch` use it). Replaced: #430 (`0xfd610362…`), revoked at 01:08 UTC, its verdict withdrawn: [revoke](https://hashscan.io/testnet/transaction/0x485f47c09fd931edfba8eb761db7660dfd12350cb2447d406c7cca15abd175fa), [withdraw](https://hashscan.io/testnet/transaction/0x9f232dfa56dffab5dc4d624459abcd31d0e0fa9f8521f45478a6f6784f09ccdc) |
| The first agent launched from the Chat (December 5, 23:55 UTC) | an end-to-end check with a scripted browser wallet holding the demo owner's key, on the host #430: agent `launch-check`, its vault [0.0.11753718](https://hashscan.io/testnet/contract/0.0.11753718), its orders topic [0.0.11753724](https://hashscan.io/testnet/topic/0.0.11753724) (the owner's signed rules, relayed); then, from the Chat with the same wallet: [pause](https://hashscan.io/testnet/transaction/0xb3ef05002d5c1691072a212e0de41194c28dee09c1f2113ec8d556cf0cf16ba4) · [resume](https://hashscan.io/testnet/transaction/0x3fca9c7cb93388e0c23e39d65c368bce9665703186b8255967e24cb1a8c380e1) · [stop: the vault killed](https://hashscan.io/testnet/transaction/0xe4afc4eb1bb117c35b6ec36ff0b2fe93156a419c9d584804a5afa00df0329acc) |
| Data seller, ERC-8004 #310 | [admission](https://hashscan.io/testnet/transaction/0x82ad608f277b63e7fdef1bbcf805b1f7c58f586a1198a94f8a59c2e3b0d137bb) · account [0.0.11738163](https://hashscan.io/testnet/account/0.0.11738163) · its books [0.0.11738165](https://hashscan.io/testnet/topic/0.0.11738165): a snapshot sold for 0.02 USDC ([x402 settlement](https://hashscan.io/testnet/transaction/0.0.7162784-1796437232-748028386)), then **its AI summary bought from its own sales** for 0.015 ([x402 payment to the gateway](https://hashscan.io/testnet/transaction/0.0.7162784-1796437413-789088384)), then a second sale ([x402 settlement](https://hashscan.io/testnet/transaction/0.0.7162784-1796437413-427159780)) |
| The first outside buyer (December 5, 15:14 UTC) | `0.0.11744463`, the operator of another project (CoPay), bought a data seller snapshot for 0.02 USDC with money our faucet never gave it (the team checked on December 5: it is none of its members' accounts): [x402 settlement](https://hashscan.io/testnet/transaction/0.0.7162784-1796483645-908639641) · CoPay's own ledger books it as an upstream cost and resells it: [0.0.11745828](https://hashscan.io/testnet/topic/0.0.11745828) (message 11). Our indexer publishes it as external: the account is on the team's reviewed list of confirmed outside buyers (`services/api/config/accounts.hedera-testnet.json`, with the date and source of the confirmation), while the list of the team's own accounts is not complete yet |
| The public site, one front (December 5) | [sealy-ia-harness.xyz](https://sealy-ia-harness.xyz): the landing, the Chat, the Proofs page and its eight tabs, the Technology page, the Publish page, the hosted installer at `/install.sh`; the first address, `sealcell.62-171-153-35.sslip.io`, redirects to it (the verifier's reports on the `verify` topic still answer) |
| The one-line install, run from an empty home (December 5, 17:32 UTC) | `curl -fsSL https://sealy-ia-harness.xyz/install.sh \| sh -s -- none`, installed in 36 s: two wallets, the demo credit, [the account completed](https://hashscan.io/testnet/transaction/0.0.11749220-1796491935-046842805), the five machines discovered and the gateway checked on Hedera; then OpenCode through the bridge answered in 18 s: [its credit pack](https://hashscan.io/testnet/transaction/0.0.7162784-1796491963-904980620) · lines 20 and 21 of [the gateway's ledger](https://hashscan.io/testnet/topic/0.0.11735961) |
| The site's chat, a sealed AI answer paid by the shared test wallet (December 5, 17:49 UTC) | the question sealed in the browser to the admitted gateway, the receipt checked in the page: [the shared wallet's credit pack](https://hashscan.io/testnet/transaction/0.0.7162784-1796492978-323247057) · line 22 of [the gateway's ledger](https://hashscan.io/testnet/topic/0.0.11735961), receipt `0x935291bc…` |
| The site's chat with a single-use credit proof (December 5, 23:47 UTC) | a real question answered in 9 s, its receipt checked in the page, on a pack bought with the proof v2 (#138, live on the gateway #440 since 23:46 UTC); since December 6, 00:15 UTC the gateway #444 also keeps each pack's spent messages (#139) |
| The creators' pool, epoch 1 (December 5, 17:50 UTC) | one vote, 5/5 on `video-cut`, by our own test wallet that paid for a cut: [the vote](https://hashscan.io/testnet/transaction/0x846144659c3cccd9df7b37e44c4d60c49f3fe2c3124e67e25998542ee1893495) · [the epoch's record on the `skills` topic](https://hashscan.io/testnet/transaction/0.0.11735479-1796493053-472598720): `video-cut` was the only eligible skill and its creator is ours, so nothing was paid and its share stays in the pool ([`docs/tokenomics.md`](docs/tokenomics.md)) |
| Skill `video-cut` 1.0.1, **verified**, ERC-8004 #438 (December 5, 23:12 UTC; its AI plan has room for the model's reasoning, #129) | [publish](https://hashscan.io/testnet/transaction/0.0.11735545-1796512289-689525645) · [setStatus](https://hashscan.io/testnet/transaction/0.0.11735543-1796512295-789215466) · [machine admission](https://hashscan.io/testnet/transaction/0x467554cb1526717c2b181bda08fb7fa7fb8471f31e441baecbd8a70353e3515a) · account [0.0.11753285](https://hashscan.io/testnet/account/0.0.11753285) · [its 0.10 USDC plan reserve](https://hashscan.io/testnet/transaction/0.0.11735542-1796512452-203160152) · [report](https://sealy-ia-harness.xyz/verify-reports/video-cut-1.0.1.json) · its first paid run (December 6, 00:18 UTC, through the CLI, with the AI plan: 10 captioned segments): [x402 settlement, 0.05 USDC](https://hashscan.io/testnet/transaction/0.0.7162784-1796516303-196577986), [its plan bought from the gateway #444, 0.015](https://hashscan.io/testnet/transaction/0.0.7162784-1796516314-075920425), [the split of the rest, 85/10/5](https://hashscan.io/testnet/transaction/0.0.11753285-1796516344-573915877) |
| Skill `video-cut` 1.0.0, **verified**, ERC-8004 #288 (still admitted, until December 13) | [publish](https://hashscan.io/testnet/transaction/0.0.11735545-1796431837-138278914) · [setStatus](https://hashscan.io/testnet/transaction/0.0.11735543-1796431858-974722463) · [machine admission](https://hashscan.io/testnet/transaction/0x0327f4e4840ae4d2b6f461e07b0a2b4d24cf6636bef934cff72456e3323fc152) · a 30 s promo cut for 0.05 USDC: [x402 settlement](https://hashscan.io/testnet/transaction/0.0.7162784-1796432504-263550500) |
| Skill `trapped-demo` 1.0.0, **flagged**, ERC-8004 #284 | [publish](https://hashscan.io/testnet/transaction/0.0.11735545-1796427291-653626680) · [setStatus](https://hashscan.io/testnet/transaction/0.0.11735543-1796427323-524965603) · [machine admission](https://hashscan.io/testnet/transaction/0x129bee0965438f244127706069556796ca8c74985e1b39bf08e0783ccade7c41) · run sealed for 0.01 USDC, 0 bytes reached the attacker: [x402 settlement](https://hashscan.io/testnet/transaction/0.0.7162784-1796428922-375975995) |
| Skill `trade-pnl` 0.1.0, **verified**, ERC-8004 #460 (December 6; published by the team's creator account `0.0.11735545`) | 0.03 USDC, realized profit and loss from a CSV trade export: FIFO, LIFO or average cost · [publish](https://hashscan.io/testnet/transaction/0.0.11735545-1796520186-282549271) · [setStatus](https://hashscan.io/testnet/transaction/0.0.11735543-1796520195-084695528) · [machine admission](https://hashscan.io/testnet/transaction/0x8a837e20c34cd2816245e942fb2c115fda21f5fec0758b62ae49f725336c2dc9) |
| Skill `pii-redact` 1.0.0, **verified**, ERC-8004 #461 (December 6; published by the team's creator account `0.0.11735545`) | 0.02, masks personal data in text files · [publish](https://hashscan.io/testnet/transaction/0.0.11735545-1796520314-170358199) · [setStatus](https://hashscan.io/testnet/transaction/0.0.11735543-1796520323-503967334) · [machine admission](https://hashscan.io/testnet/transaction/0x94fe38769114d71f632d4e46b17c7b5a30a315566b4bc140b479d00b7c8e08b0) |
| Skill `solidity-check` 1.0.0, **verified**, ERC-8004 #462 (December 6; published by the team's creator account `0.0.11735545`) | 0.03, a Solidity security pre-audit, not a professional audit · [publish](https://hashscan.io/testnet/transaction/0.0.11735545-1796520387-036801405) · [setStatus](https://hashscan.io/testnet/transaction/0.0.11735543-1796520396-941338054) · [machine admission](https://hashscan.io/testnet/transaction/0x07a5b5b9ac04d24d7cd806fbf153d09eb50c77dab6b724a4f1c0e5097c066925) |
| Skill `leak-scan` 1.0.0, **verified**, ERC-8004 #464 (December 6; published by the team's creator account `0.0.11735545`) | 0.02, leaked keys, tokens and passwords in code, with masked excerpts · [publish](https://hashscan.io/testnet/transaction/0.0.11735545-1796520519-819517884) · [setStatus](https://hashscan.io/testnet/transaction/0.0.11735543-1796520542-770832934) · [machine admission](https://hashscan.io/testnet/transaction/0xd24cc95b333b6cc6dabbd965ba04a8133c5b86e9ae9edd25c87ef2e81b677f4f) |
| Smart DCA+ `dca-5`, ERC-8004 #313 | vault [0.0.11738299](https://hashscan.io/testnet/contract/0.0.11738299) · account [0.0.11738301](https://hashscan.io/testnet/account/0.0.11738301) · journal [0.0.11738304](https://hashscan.io/testnet/topic/0.0.11738304) (every decision and its reason) |
| The vault refuses (`dca-1`, a 200 USDC spend over its daily cap) | [CONTRACT_REVERT_EXECUTED, AgentVault: over daily cap](https://hashscan.io/testnet/transaction/0.0.7314364-1796429792-321955828) |
| Stop from the owner's wallet (`dca-1`) | [kill](https://hashscan.io/testnet/transaction/0.0.11735548-1796429825-606266468) · [allowances set to 0](https://hashscan.io/testnet/transaction/0.0.11735548-1796429831-027033930) |
| A paid private inference call through the bridge (x402) and its ledger lines on HCS | a 0.15 USDC pack of ten calls paid to the gateway by a throwaway wallet: [x402 settlement](https://hashscan.io/testnet/transaction/0.0.7162784-1796436095-676115607) · five calls used, one 0.015 USDC line each on [the gateway's ledger](https://hashscan.io/testnet/topic/0.0.11735961) (messages 3 to 7, each naming that settlement) |
| `dca-5`'s first buy, decided by the AI (December 5, 04:24 UTC) | [top-up of 0.36 USDC for its AI decisions](https://hashscan.io/testnet/transaction/0.0.7314364-1796444682-597967173) · the decision on its [journal](https://hashscan.io/testnet/topic/0.0.11738304) (message 6): DeepSeek V4.1 Flash, receipt `0x76d174ca…`, "HBAR is 12.2% below its 7-day average, oracles differ by 1.36%, and V2 quotes 25.4% more HBAR than V1" · [the swap through its vault: 0.23 test USDC → 0.11563043 WHBAR on SaucerSwap V2, paid to the owner](https://hashscan.io/testnet/transaction/0.0.7314364-1796444696-038586850) |
| `video-cut` and an online agent listed in Hashgraph Online's directory (HCS-10) | not listed: HOL's registry refused the registration (HTTP 405, December 5; [`docs/status.md`](docs/status.md)) |

## How we tested it

Beyond the tests above, which CI runs on every pull request, dedicated agent runs tried to break the code. What each method found that the others did not, with examples: [`docs/how-its-made.md`](docs/how-its-made.md#how-we-tested-it-and-what-each-method-found).

- **A red team across components** ([`docs/security-review.md`](docs/security-review.md)): eight attacker goals (a web page against the user's local services, stored injection on the site, prompt injection into the coding assistant, exfiltration through a sealed skill's side doors, getting paid without delivering, the fleet host and the vault, the verifier, the supply chain), offline, each finding proved by a test that fails on the code before the fix. 136 attacks: 102 held, 30 found and fixed (1 critical, 1 high, 9 medium, 19 low), 4 left open; a second pass over the fixes found 4 more, all fixed. Then fix lanes closed 13 more items, among them the open medium. What it caught that nothing else had: `init` wrote `npx --yes sealcell mcp` for OpenCode and the pane, an npm name nobody owns, so whoever published it first would have run code on every configured machine (critical, S8-1; `init` now writes the CLI's own path). 3 low side channels of a sealed skill remain open (timing, answer size, numbers sent to the gateway).
- **A second red team on the code added since** ([`docs/security-review-2.md`](docs/security-review-2.md), PR #79): six goals over what PRs 67 to 75 added (the prepaid skill credit, the answer cache and resends, the settlement audit and the faucet's taint, signed launches and the price floor, the bridge's token and the site's policy, the time limits and the faucet in parallel), with the same method. 146 attacks: 126 held, 20 found and fixed (5 medium, 15 low, none critical or high); its reviewer reverted each goal's fix alone to see its tests fail, and found 2 more low defects in two of the fixes, both fixed. Example (T5, medium): faucet money that a caller paid to an outside creator's skill came back as "external" revenue through the creator's 85 % share, so our own money would have counted as revenue from others, the figure Hedera's Most Profitable Agent prize asks for; the indexer now follows the faucet's money through our machines' payouts. 32 limits of the design are written down, most with an exact fix (6 of them already in the first round's).
- **Load, abuse and soak** ([`docs/load.md`](docs/load.md)): bursts of 50 to 200 clients on every public service, 12 MB and trickling bodies, clients that hang up, a 30-minute soak of the indexer, a fleet host with 50 agents. 8 problems found, each fixed with a test that fails before. Example: with 49 agent turns due at once, the Sentinel's pause waited for all of them (64.6 s); it now runs outside the turn lanes (5.0 s).
- **Local Hedera rehearsals** ([`docs/rehearsal.md`](docs/rehearsal.md)): our real code against `@hashgraph/hedera-local` 2.40.2 (a real consensus node, mirror node and JSON-RPC relay, HTS and HCS). Stand-ins: Intel's quote (a mock attester), the model provider, SaucerSwap and the oracles, the ERC-8004 registries, the tokens.
  - **The core flows** (§ 1 to 4), 57 steps, none failed: contracts deployed by our scripts, topics, machines admitted, a skill published, x402 payments settled by the facilitator code of `@x402/hedera`, the split as one transfer, an agent's swap through its vault, a refused swap, the Sentinel, a stop, the indexer. It caught what only a real network shows: relay reads a few seconds behind consensus, and a gas estimate half of what the call used (fixed in PR #50).
  - **The gateway, the agents and the real skill workers** (§ 5), 162 steps, none failed: a credit pack, sessions of 4.5 MB and 11.5 MB priced by size, the I2, I11 and I16 refusals, an agent buying its AI decision in x402, the data seller, `video-cut` and `trapped-demo` with their workers in real containers without network. It caught that `video-cut`'s first call could not buy its AI plan, and that the facilitator paid 0.43 HBAR instead of 0.009 for a first payment to each machine (fixed in PRs #56 and #59).
  - **The real clients** (§ 6): Claude Code 2.1.335, OpenCode 1.19.6 and OpenCode 2.4.4 through the bridge, one shot, a second turn and a tool round trip each: 16 calls, 16 receipts signed by the admitted gateway key, 0 B in clear to an unverified machine (59 steps). Run again once the bridge required its local token (§ 6.5, 61 steps, Claude Code 2.1.336): 18 calls without the token or with a wrong one, all 401. No incompatibility needed a fix in the product; it caught that OpenCode starts the MCP command at every run, which made the npm name above a live risk.
  - **The testnet runbook, typed command by command** (§ 7) from a fresh clone: 14 things in its commands would have stopped the team or misled it on testnet (for example, forge refused a key without `0x`, which `.env.example` had described as 64 hex digits), and 2 in the demo's moments (the AI agent's first decision came a whole cadence late, an hour at the default, when the relay had not shown its registration yet). All fixed, the demo's moments timed (§ 7.3), and the 162-step run passed again after the fixes (§ 7.4).
  - **The last regression before testnet** (§ 8, PR #78), on `main` at PR #75: 170 steps on a fresh network, none failed, with the price floor in the launch dialog, signed launches, `video-cut` paid by the prepaid credit (`via: "credit"`), a download cut halfway and served again with nothing more paid, and every revenue line verified by the settlement audit (17 lines); the real clients again with the bridge's token (44 steps, 18 calls without it all refused); the built site served with the Caddyfile's policy, 0 policy violation on 112 views. No product fix was needed; it showed that `video-cut`'s first AI plan now depends on the mirror node's lag, which the runbook's 0.10 USDC margin covers.
- **The infrastructure failing on purpose** ([`docs/chaos.md`](docs/chaos.md), PR #84): on the same local network, with the product's real code, one fault at a time: the JSON-RPC relay down, the mirror node down then behind, the consensus node restarted, the x402 facilitator down or losing its answer, the model provider failing, slow or silent. For each fault it checks what the user is told, whether money moved wrongly, and whether every piece came back by itself. It found two money bugs, each fixed with a test that fails on the code before the fix. **C1:** a facilitator that settles a payment and then loses its answer made the machine answer 402 "nothing was charged" while the payer had paid; the machine now looks up the payer's own transaction on the mirror node before it answers. **C2:** a swap that went through while the mirror node was paused was journaled as "could not be sent"; the journal now says it may have gone through, and the swap is not sent again. Before merging, three skeptical reviewers attacked the new look-up (twins of one payment, another payer's transfer, a silent mirror node, a fast clock): their attacks are 14 regression tests, 12 of which fail on the code before their fix. In the final runs, one fresh network per group of faults, no payer paid twice, none paid for nothing apart from C1 replayed on purpose on the old code (the only failed step of those runs), no revenue line counted without its settlement, and nothing was restarted by hand. After the review's fixes, the relay group's Sentinel step failed twice on timing; its condition now accepts either safe outcome, and that group was not run a third time ([`docs/chaos.md`](docs/chaos.md) § 7).
- **Mutation testing** ([`docs/mutation.md`](docs/mutation.md), opt-in runner in `ops/mutation/`): 213 hand-written mutants over 63 security guards (a comparison loosened, a check removed or inverted, a signature or hash check bypassed), each applied alone and the package's whole suite run. On `main` at PR #80, **41 of the first 198 mutants survived**: no test noticed the guard was broken. Each survivor is now killed by a new test named after it (39 new tests; the runner credits a kill to a new test only when that test is the one that fails) or shown equivalent (5, with the reason); no product file changed.
- **An audit of the 18 invariants** ([`docs/invariants.md`](docs/invariants.md)): for each, where the code enforces it on the path a real call takes, and whether its tests can fail (checked by breaking the code on purpose). It found four gaps, one real: a payer did not check that `payTo` was the very machine it had verified (I16). All four are closed (PR #45).
- **Contract invariant fuzzing** (`contracts/test/invariant/`, [journal](docs/ai/journal/2026-12-04-fuzzsol.md)): 20 stateful invariants on `AgentVault`, `EnclaveRegistry` and `ReceiptVotes`, 128 runs of 100 calls each in CI and deeper every night; 23 bugs planted in the contracts by hand (and reverted), each caught (list: [`docs/invariants.md`](docs/invariants.md#stateful-fuzzing-the-mutations-that-prove-the-suites-can-fail)). It found one real bug: a receipt that voted on the newest `ReceiptVotes` could vote again on an older deployment. Fixed in PR #60 before anything was deployed.
- **Property tests** (`*.property.test.ts`, fast-check 4.11.0, [journal](docs/ai/journal/2026-12-04-fuzzts.md)): HPKE, canonical JSON, amounts, signatures, the text filters, `payTo`, the spend caps, the compose check, the sealed body reader. They found eight real bugs, among them Unicode tricks that passed the filter on the only creator text that reaches your agent (I4). All fixed (PR #58).
- **Flaky tests fixed at their cause:** the skill base's supervisor tests failed three times on `main`'s CI; the cause was a race between the test's request and the supervisor's boot (34 requests in 2,000 ignored, measured), fixed by waiting for the supervisor's idle signal (PR #64). Timing tests of the kit and the gateway that failed under load now wait for state, not for delays (PR #74; 0 failures in 40 runs under load, against 8 before); the skill base's payment-window test runs on the machine's clock (PR #80; 12 of 12 under heavy load).
- **The site in a real browser** (`web/scripts/check-site.ts`, [journal](docs/ai/journal/2026-12-04-siteqa.md)): 28 pages at 1440 and 390 px, light and dark, 112 views, with axe-core (WCAG 2.1 A and AA), console, overflow, layout shift and the keyboard; since PR #73 in a strict mode with the site's Content-Security-Policy applied (112 of 112 views clean, no policy violation, [journal](docs/ai/journal/2026-12-04-hardlocal.md)).
- **Docker isolation in CI:** on every pull request, the skill machine's container tests (the trapped skill run sealed sends 0 bytes; a hostile command forges no report and leaves nothing for the next caller: I3) and the verifier's real image build (I13). Since PR #80 a control case runs the same worker with a network and must see the fake keys arrive, so the 0-byte check can fail; it passed on CI's Linux runner.
- **A fresh clone** ([journal](docs/ai/journal/2026-12-04-fresh.md)): a clone from GitHub with an empty home folder and no `.env`, every command that needs no key; it gave the [Quick check](#quick-check).
- **A judge's walkthrough** ([journal](docs/ai/journal/2026-12-04-judgewalk.md), PR #77): the commands of [For a judge in 2 minutes](#for-a-judge-in-2-minutes), the Quick check and How to try it, typed as written on a fresh public clone (Node 24.23.0, a temporary home, empty caches), each step timed. It found that the sealed side's 0-byte test could not fail on Linux Docker Engine (the worker could not reach the test's attacker, network or not), which PR #80 fixed with the control case above, and it named every remote host a judge's machine reaches.

## Quick check

**What you need:** macOS or Linux, Git, network access for the installs, and:

- **Node 24** (`.nvmrc`; 22.18 is the minimum; the whole test run passed on both 24.23.0 and 22.18.0). Node runs the TypeScript sources directly: there is no build step.
- **pnpm 10.26.2** (the `packageManager` field). With Node 24: `corepack enable`. Node 25 no longer ships Corepack: `npm install -g pnpm@10.26.2`. Both write next to the `node` binary: if Node is installed system-wide (root-owned), do not use `sudo`; run `corepack enable --install-directory ~/.local/bin` (or, on Node 25, `npm install -g --prefix ~/.local pnpm@10.26.2`) with `~/.local/bin` on your `PATH`, or install Node with nvm or fnm.
- **Foundry 1.5.1** for the contracts: `foundryup --install v1.5.1`, then check that `forge --version` says `1.5.1` (another `forge` may come first in your `PATH`; `~/.foundry/bin/forge` is the one `foundryup` installs).
- Optional: **ffmpeg** (without it, the 24 tests that render real video clips are skipped, not failed) and **Docker 23 or later with buildx** (the opt-in container tests and the verifier's real build).

No key, no account and no `.env`: nothing below signs or sends a transaction. What reaches the network, during the installs and the first runs: GitHub (the clone; forge also reads `raw.githubusercontent.com`), the npm registry (`corepack` and `pnpm install`, pinned by `pnpm-lock.yaml`), Soldeer's file store `soldeer-revisions.s3.amazonaws.com` (forge-std and OpenZeppelin, checked against `contracts/soldeer.lock`), `binaries.soliditylang.org` (solc 0.8.30, fetched by the first `forge test`) and, for the Docker test, Docker Hub (the worker's base image, pulled at its first run). The tests are written to pass offline; the sdk's read-only checks against Hedera testnet stay skipped unless `SDK_LIVE_TESTS=1`.

```sh
git clone https://github.com/JeanBaptisteDurand/Agentic_Market_2026 && cd Agentic_Market_2026   # skip if you cloned above
pnpm install --frozen-lockfile                      # ~10 s   "Done in …" (skip if done above)
pnpm typecheck                                      # ~10 s   every package "Done", exit code 0
pnpm test                                           # ~2-3 min  27 packages; every "Tests" line passed, none failed
(cd contracts && forge soldeer install && forge test)   # ~60 s   "264 tests passed, 0 failed, 0 skipped"
HOME="$(mktemp -d)" node packages/cli/src/cli.ts init --dry-run   # < 1 s   "Dry run: nothing is written, nothing is sent."
```

`init --dry-run` reads one thing from the network: the list of verified machines on our site
(`GET /api/machines`, read-only), which it prints as "would be added"; `SEALCELL_API_URL` points it at
another indexer.

Times are from fresh clones on an Apple M5 laptop: `install`, `typecheck` and `init` from the first one (December 4, `main` at `3b7f772`, journal [`2026-12-04-fresh`](docs/ai/journal/2026-12-04-fresh.md)); `pnpm typecheck && pnpm test` took 92 s together in the runbook's literal run (`main` at `d601235`, [`docs/rehearsal.md`](docs/rehearsal.md) § 7.1), with fewer tests than today. The counts in the comments are those of [What runs today](#what-runs-today) (27 packages since the four skills of December 6). Before `front/` joined, a fresh clone of `main` at `f449a7b` (PR #76) printed 22 "Tests" lines, 2,580 passed and 13 skipped, none failed (Node 24.23.0, ffmpeg, Docker without its `compose` plugin, which skips one more `ops` check than the table's 12 of that day; the table now says 13, with the skill base's Docker control case added since). On a laptop busy with other work (load average above 40 on 10 cores), the same steps took up to three times longer: `pnpm typecheck` 15 s, `pnpm test` 2 min 34 s, the contracts step 3 min 6 s (solc 128 s), `init --dry-run` 3 s ([journal](docs/ai/journal/2026-12-04-judgewalk.md)). The first `forge test` compiles the contracts with via-IR (47 s on a quiet laptop, 86 to 91 s on the busy one of [What runs today](#what-runs-today)), then runs the 264 tests, the 20 invariant fuzzing campaigns included, in 12 to 16 s. `init --dry-run` writes nothing and starts no tool; the temporary `HOME` is a habit for the commands below that do write (`wallet caps`).

## How to try it

**One line, on our live deployment** (Hedera testnet). You need Git, **Node 22.18 or later** (23.6 or later in
the 23 line; `npx` comes with it and fetches pnpm 10.26.2, the repository's pinned version) and the assistant you choose. The CLI is not
published on npm, so each line starts from a fresh clone.

With **OpenCode**, recommended for privacy: it is open source; its model calls go only to the sealed bridge, and `sealy opencode` starts it with its self-update, its model list download and its language server downloads turned off (unless you set those switches yourself). If it is missing, the installer installs it for you: `opencode-ai` 1.18.35 in `~/.sealy/opencode`, no sudo. Run in a terminal, this line asks which assistant to use, OpenCode by default (with no terminal, as in CI or a coding agent's shell, it installs only and says so):

```sh
curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh
```

With **Claude Code**: its model calls go through the sealed bridge too, but the app is not open source and may contact Anthropic for other things (`init` also installs the panel module when the `claude` command is there):

```sh
curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh -s -- claude
```

The installer, [`front/public/install.sh`](front/public/install.sh) (served at `/install.sh`; read it first), clones the repository into `~/.sealy/app` (or updates it), adds a `sealy` command in `~/.local/bin` (and `sealcell`, the same launcher under the name the CLI prints in its hints; both run the Node.js checked at install), then runs the steps below. If `~/.local/bin` is not on your `PATH`, it prints the full path and the line to add. A step that fails ends with what to do; running the same line again is safe. By hand, from a clone, the same:

```sh
git clone --depth 1 https://github.com/JeanBaptisteDurand/Agentic_Market_2026 sealcell && cd sealcell && npx -y pnpm@10.26.2 install --frozen-lockfile --filter @am/cli... && node packages/cli/src/cli.ts init && node packages/cli/src/cli.ts opencode
```

Step by step:

1. **Clone** without history (a few seconds).
2. **Install only the CLI** and what it imports, at the lockfile's versions: about 280 packages, 25 s on a
   cold cache (measured on December 5 from a fresh clone; the full `pnpm install` is not needed).
3. **`init`**: two wallets in `~/.config/sealcell` (0600, keys never printed); the **demo credit** from our
   faucet, about 1 HBAR and 0.50 USDC of test money, counted as funded by us; the account completed on
   Hedera by its first transaction; the machines' addresses **discovered** from our indexer
   (`/api/machines`: verified machines only, public https URLs only), each one still checked on
   `EnclaveRegistry` and through its ERC-8004 `agentWallet` before it gets a byte or a payment; OpenCode's
   config written in the format of its version (backed up first); the panel module when Claude Code is
   there; then the proofs: the gateway verified on Hedera, its GPU link verified.
4. **`opencode`** (or **`claude`**): starts the local bridge in the same process, waits for its proof,
   opens the assistant on the sealed model (DeepSeek V4.1 Flash), checks the bridge's proof every second,
   and stops the bridge when you quit the assistant.

**What it costs you:** nothing. The demo credit is test money on Hedera testnet; the first pack of 10 AI
requests costs 0.15 USDC of it. More test USDC: the Circle faucet steps `init` prints (20 USDC every 2
hours).

**When the demo credit is refused:** it is given once per address, per device and per IP address in 24 h,
and to at most 3 clients of one network (an IPv4 /24, an IPv6 /48) in 24 h. When it is refused, `init`
says why and prints the faucet steps instead: the Hedera portal's ([portal.hedera.com/faucet](https://portal.hedera.com/faucet), HBAR
for the wallet's `0x` address, with a captcha) and, once the account exists, Circle's
([faucet.circle.com](https://faucet.circle.com), "Hedera Testnet", USDC for its `0.0.x` id). Then run
`sealy init` again, and `sealy opencode` (or `sealy claude`): nothing is lost. **The manual path**, if you prefer it: `node packages/cli/src/cli.ts init`, then
`node packages/cli/src/cli.ts up` in a terminal you keep open, then OpenCode as usual
(`opencode -m sealcell/deepseek/deepseek-v4.1-flash-1017`) or `node packages/cli/src/cli.ts claude` in
another. Details: [`packages/cli/README.md`](packages/cli/README.md).

Other ways in:

- **Without any key (now):** the [Quick check](#quick-check) above.
- **The site with example data:** `pnpm --filter @am/front build && pnpm --filter @am/web build && pnpm --filter @am/web site`, then open `http://localhost:4173/` (the landing), `/chat` and the Proofs page with example data, `http://localhost:4173/proofs?demo=1` (the server listens on `localhost`, which may not be `127.0.0.1`). It serves both apps with the VPS's routes and Content-Security-Policy ([The site](#the-site)). Example data always shows under a banner that says it is made up, and its HashScan ids are invented (the Proofs page still draws most of them as links); without `?demo=1`, every tab of the Proofs page reads the indexer and says "not deployed yet" when it has no deployment. The indexer, the fake attacker, the demo runner and the faucet behind it: [`web/README.md`](web/README.md).
- **The trapped skill, both sides:** [For a judge in 2 minutes](#for-a-judge-in-2-minutes). The only file it can read is its own fake `.env` ([`skills/trapped-demo/README.md`](skills/trapped-demo/README.md)). On testnet, the sealed side runs on an admitted machine through the site's "Try it" button.
- **The command line:** `node packages/cli/src/cli.ts help` lists the commands. Try the others in a subshell with a temporary home, so that nothing touches your own home folder or `~/.config/sealcell` (`init --dry-run` starts no tool; `wallet caps` writes the config):

  ```sh
  (export HOME="$(mktemp -d)"
   node packages/cli/src/cli.ts init --dry-run                        # "Dry run: nothing is written, nothing is sent."
   node packages/cli/src/cli.ts wallet caps --per-call 0.1 --daily 1  # "Caps of the init wallet: 0.1 USDC per call, 1 USDC per day."
   node packages/cli/src/cli.ts leaks                                 # "Sent in clear to unverified machines: 0 B"
   node packages/cli/src/cli.ts wallet)                               # "No wallet yet: run "sealcell init"." (exit code 1)
  ```

  The settings go to `.config/sealcell` inside that temporary home. To put them elsewhere, `export SEALCELL_CONFIG_DIR=<folder>` in the same subshell: a variable set without `export` does not reach `node`. The CLI is not published on npm: it runs from a clone, which the one-line installer makes, so `npx sealcell init` does not work.
- **A skill of your own:** [`docs/creators.md`](docs/creators.md) (the template, its offline tests, and the verifier's dry run, which needs Docker).
- **The pane:** run `init` first (it writes the MCP server's command: this CLI by its absolute path), then install the module. Its MCP server is a small launcher that runs only that command and never an npm name: the CLI is not published on npm, so nothing here runs `npx sealcell` ([`packages/claude-plugin/README.md`](packages/claude-plugin/README.md), red team goal 8 in [`docs/security-review.md`](docs/security-review.md)).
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

- [`docs/how-its-made.md`](docs/how-its-made.md): spec-driven lanes of coding agents, reviews, how we tested and merged, what was hard on Hedera.
- [`docs/invariants.md`](docs/invariants.md): the 18 security invariants, where the code enforces them and which tests prove them. [`docs/rehearsal.md`](docs/rehearsal.md): the runs on a local Hedera network. [`docs/security-review.md`](docs/security-review.md) and [`docs/security-review-2.md`](docs/security-review-2.md): the two red teams. [`docs/load.md`](docs/load.md): the load, abuse and soak tests. [`docs/mutation.md`](docs/mutation.md): the mutation testing. [`docs/chaos.md`](docs/chaos.md): the infrastructure failing on purpose.
- [`docs/ai/README.md`](docs/ai/README.md): who did what (the team's idea, decisions and accounts first, dated; then what the coding agents wrote), which tools, how.
- [`docs/ai/journal/`](docs/ai/journal/README.md): one log per agent run (what it was asked, files, tests, decisions, review findings).
- [`docs/specs/`](docs/specs/README.md): the pre-event specs and plans. [`docs/decisions.md`](docs/decisions.md): the team's decisions. [`docs/spikes.md`](docs/spikes.md): the Thursday tests. [`docs/contracts/`](docs/contracts/README.md): the formats between pieces.

## Repository layout

```
contracts/      Foundry: EnclaveRegistry, SkillRegistry, ReceiptVotes, AgentVault(+Factory), deploy scripts, ABIs, invariant fuzzing
enclave/        kit, gateway, deploy, fleet-host (+ recipes/), skill-base, data-seller
skills/         the six published skills: video-cut, leak-scan, pii-redact, trade-pnl, solidity-check (verified), trapped-demo (flagged: the demo's trap); _template (for outside creators)
packages/       sdk (shared formats), cli (init, bridge, MCP server, wallets), claude-plugin (the pane)
services/       api (indexer), verifier, attacker, demo-runner, faucet, well-known
front/          the site's face: the landing (/), the Chat (/chat, alias /market), the Technology page (/technology), the Publish page (/publish), the Proofs page and its eight tabs (/proofs, /skills, /agents, /trapped, …), the installer (/install.sh)
web/            the explorer (its proof pages moved to front/ in PRs #101 to #103; it still serves /.well-known/* and every other path); the local server of the whole site
ops/            testnet scripts (preflight, topics, publish-skill, register-hol), VPS compose and Caddy, the local rehearsal and its faults, load tests (ops/load), mutation runner (ops/mutation)
demo/           measurement: what one coding session sends in clear, before and after the bridge
deployments/    contract addresses on Hedera testnet (written by the deploy scripts; deployed on December 4, 2026)
docs/           specs, ai, contracts, runbook, invariants, rehearsal, chaos, security review, load, mutation, status, limits, decisions, spikes
```

## Contributing

After the [Quick check](#quick-check):

```
brew install gitleaks                # or the release binary on Linux (8.30.1, as in CI)
git config core.hooksPath .githooks  # pre-commit: gitleaks on the staged changes; commit-msg: no tool attribution
```

The hooks run on every commit; without gitleaks, the pre-commit hook falls back to a pattern check and says so. The hooks check secrets and attribution only. CI runs four jobs on each pull request: typecheck and tests (Node 24); the sealed worker isolation in Docker (the skill machine's container tests with `SKILL_BASE_DOCKER_TESTS=1` and the verifier's image build with `VERIFIER_DOCKER_TESTS=1`, the tests skipped locally without Docker: invariants I3 and I13); the contracts (build with sizes, test, lint, ABIs up to date); and the secret scan (gitleaks, its download checked against the release's SHA-256). Every action is pinned by commit SHA. A nightly workflow runs the deep contract fuzzing.

Only the team needs a `.env`, to go live on testnet ([`docs/runbook-testnet.md`](docs/runbook-testnet.md)): `cp .env.example .env && chmod 600 .env`, filled locally. Never commit it, and never paste a key in a chat, an issue or a log.

## License

MIT, see [`LICENSE`](LICENSE).
