# How it's made

How the team builds this project at ETHGlobal Agentic Markets with coding agents, from specs written before the event. Every number below comes from the git history or from the agents' journals in [`ai/journal/`](ai/journal/README.md); the place is named next to it. Last update: Friday, December 4, 2026, about 10:45 Paris, on `main` at `f2df388` (PR #60).

## Timeline

| When (Paris) | What | Source |
|---|---|---|
| Dec 1 and 2 | Plain-text specs and plans, in French, no code: seven specs (S1 to S7), the architecture with flows F1 to F10 and invariants I1 to I18, the build plan, the Thursday tests, the task list | [`specs/README.md`](specs/README.md), [`prior-work.md`](prior-work.md) |
| Dec 3, 18:00 | Hacking opens | ETHGlobal |
| Dec 3, 18:20 to 18:41 | Repository, guards, specs copied unchanged, monorepo, two read-only tests on testnet (S9 oracles and venues, S7 ERC-8004) | PRs #1 to #6 |
| Dec 3, 19:21 to 20:07 | The pane, the contracts, the CLI skeleton, the shared formats (sdk), the read-only part of test S1 (both test USDC tokens) | PRs #7 to #11 |
| Dec 3, 23:38 to Dec 4, 01:26 | The trapped demo, `video-cut`, the bridge and MCP server, the fleet host, the site and indexer, the enclave kit and gateway, the contracts review, the demo services, the skill base, the first integration | PRs #12 to #23 |
| Dec 4, 01:42 to 03:49 | Indexer follow-up, skills end to end, testnet scripts and runbook, the threshold order and green light, fixes before testnet, the data seller, CI hardening, the leak measurement tooling | PRs #24 to #33 |
| Dec 4, 04:02 to 05:05 | The judges' documents (first version), the outside creator's kit, long coding sessions through the bridge, invariant I4 for skill names | PRs #34 to #38 |
| Dec 4, 05:52 to 07:31 | Neutral names in `SKILL.md` (I4 by construction), price by size and a daily provider budget, the audit of the 18 invariants and its four gaps closed, engine tests of the pane, Docker isolation tests in CI, the data seller on the site, loose ends | PRs #39 to #48 |
| Dec 4, 08:01 to 08:51 | A fresh-clone Quick check, the first local Hedera rehearsal (57 steps), operator tool fixes, the site checked in a real browser, the Hashgraph Online directory listing | PRs #49 to #54 |
| Dec 4, 09:51 to 10:32 | Property tests, the second local Hedera rehearsal (162 steps), contract invariant fuzzing, then the fixes for what they found (Unicode-proof filters, receipts that never throw; the demo-readiness fixes; `ReceiptVotes` retired across deployments) | PRs #55 to #60 |
| From Dec 4 | Going live on Hedera testnet (waits for the team's accounts), then measurement, video and submission | [`status.md`](status.md) |

At this point: 60 pull requests merged, 502 commits (416 without merges), all with a team member as author (`git log main`). The event ends on Sunday, December 6, 18:00 Paris.

## The method

1. **Specs first.** The pre-event specs fix what each piece must do, its rules and its tests, and which lane owns which folder (`specs/plans/ARCHITECTURE.md` § 6). The 18 invariants each name the test that proves them; the agents name their tests after them (`test_I7_…`, `I15` in the MCP tests).
2. **Lanes.** Five lanes, A to E: machines and trust, site and indexer, online agents, the workstation (CLI, sdk, pane), skills and services. Each coding agent works in its **own git worktree and branch** (a lane may run two agents on separate folders), with a written brief: the spec sections, the folders it may write, the shared data formats it must follow exactly, and a definition of done. Common rules apply to every agent: no key ever, tests offline, exact dependency versions, no AI name in commits. Every brief is published in [`ai/prompts/`](ai/prompts/README.md).
3. **Builder, reviewer, fixer.** After the builder, an independent reviewer agent reads the branch against the spec and the invariants, and tries to break it with its own probe scripts. A third run applies the findings: it reproduces each one first, then makes one fix with one test that fails on the old code. It writes the result in the journal's "Review" section: applied, rejected (with the reason), still open.
4. **Journals.** Each run writes [`ai/journal/<date>-<agent>.md`](ai/journal/README.md): what it was asked, files, test results, libraries, **decisions to check** (choices the spec left open), **requests to the lead** (changes outside its folders) and blockers. The lead turns the requests into small "lead requests" PRs (#16, #21, #25, #40, #42) or into the next agent's brief.
5. **Testing lanes.** From December 4, after PR #38 (05:05), part of the budget went to lanes whose job is to find what the builders missed: an audit of the invariants, two runs on a local Hedera network, contract fuzzing, property tests, a browser check of the site, a fresh clone. The audit, the property tests and the fuzzing only add tests: a real bug they find stays as a documented expected failure with its exact fix, and a separate fix lane closes it (PRs #45, #58 and #60). The local runs and the site check fixed what they found themselves, each with a test. What each found is below.
6. **Merges.** See [How we merge](#how-we-merge).
7. **Integration runs.** When lanes meet, a dedicated run wires them and fixes what breaks: the contracts' consumers after the review (`2026-12-04-contracts-integrate`), the fleet host on the enclave kit and its AI purchases (`2026-12-04-integration`), the skill machine with the verifier's image (`2026-12-04-skillse2e`), the testnet scripts (`2026-12-04-testnet`), small fixes before testnet (`polish1` to `polish3`, `loose`).

## How we tested it, and what each method found

Each method below found something the others did not. Unit and integration tests run on every pull request; the others were run once or twice by a dedicated lane, and their scripts stay in the repository.

| Method | What it is | What only it found |
|---|---|---|
| **Unit and integration tests** (every PR) | Vitest and Foundry, offline, with fake chains, relays, facilitator, Intel quote and model provider; counts in the [README](../README.md#what-runs-today) | the everyday regressions, before each merge |
| **Invariant audit** ([`invariants.md`](invariants.md), PR #43; gaps closed in PR #45) | For each of the 18 invariants: where the code enforces it on the path a real call takes, and whether its tests go through that path and can fail (checked by breaking the code on purpose) | **H4 (I16), a real gap:** the payer checked that `payTo` was an admitted machine and its ERC-8004 wallet, but not that it was the machine it had verified and encrypted to. A machine could name another admitted machine's identity and have the payment sent there. Now every payment is bound to the verified machine's key (`payee`). Also H1: the compose check of the gateway, fleet host and data seller was a list of refusals, now an allowlist; its review then found that a YAML `!reset` tag, which Docker Compose applies and our parser ignored, removed `no-new-privileges` from a compose that passed the check |
| **Local Hedera rehearsal 1** ([`rehearsal.md`](rehearsal.md) § 1 to 4, PR #50) | The real code (contracts and their deploy scripts, topics, machines admitted by route C, a skill published, x402 with the facilitator code of `@x402/hedera` 2.33.0, the 85/10/5 split, a Smart DCA+ agent and a real swap, refusals, the Sentinel, stop, the indexer) on `@hashgraph/hedera-local` 2.40.2. 57 steps, none failed | **B2:** the relay's gas estimate runs on the mirror node's lagging state: the same call was estimated 80,749 and 38,287 gas in turn, for 73,461 used, so a transaction sent with the estimate failed (`INSUFFICIENT_GAS`). Now twice the estimate, at least 100,000. **B1:** a skill was published, then its HCS-2 announcement refused, because the relay read the chain a few seconds behind. **B4:** an agent's ERC-8004 registration used 994,410 of its 1.2 M gas limit (now 3 M). **B10:** the consensus node no longer answers `AccountBalanceQuery` |
| **Local Hedera rehearsal 2** ([`rehearsal.md`](rehearsal.md) § 5, PR #56) | What the first run stubbed: the gateway and the bridge (packs, 4.5 MB and 11.5 MB sessions, I2, I11, I16 refusals), an agent buying its AI decision, the data seller, `video-cut` and `trapped-demo` with their workers in real containers without network. 162 steps, none failed | **B15:** `video-cut`'s machine holds no USDC on its first call, so its AI plan purchase failed and the demo would have shown the fallback plan; and since it then shared the whole price, it never kept the 0.015 a plan costs. **B14:** the facilitator paid 0.4256 HBAR for the first payment to each machine (the USDC auto-association), 0.0089 after. **B13:** a second workstation named its agent `dca-1` again, and the site then hid the older one. **B12:** the bridge offered a model the gateway does not price. **B20:** the fleet host read a new vault through the relay before the relay saw it. B12 and B20 were fixed in PR #56, B13 to B15 in PR #59 |
| **Contract invariant fuzzing** (`contracts/test/invariant/`, PR #57, [journal](ai/journal/2026-12-04-fuzzsol.md)) | 18 stateful invariants on `AgentVault`, `EnclaveRegistry` and `ReceiptVotes`, with handlers that reach the hard states (approvals, kills, expired admissions, a router that takes less). CI: 128 runs × 100 calls each; deep run: 1,000 × 150, about 2.7 M calls in all, 18 of 18 held. 17 mutations planted in the contracts, each caught | **I10 across deployments:** a receipt that voted on the newest `ReceiptVotes` could still vote on an older deployment, whose own tally then counted it twice. The API was not affected (it keeps a receipt's first vote), but an on-chain reader of the old deployment was. Kept as two skipped `KNOWN_BUG` tests with the exact fix, then fixed in PR #60 ([journal](ai/journal/2026-12-04-retire.md)): the deployer retires an old deployment to the one that replaces it, a retired deployment refuses every vote, and a new one takes no vote until its predecessor is retired to it. Its reviewer found that the first version left a window between the deploy and the retirement; the contract now closes it. 20 invariants since then, 6 more mutations (R1 to R6), each caught by a test (R6 by a unit test only) |
| **Property tests** (`*.property.test.ts`, PR #55, [journal](ai/journal/2026-12-04-fuzzts.md); fixes in PR #58) | fast-check 4.11.0 on the security-critical pure code: HPKE, canonical JSON, amounts, receipt and birth-certificate signatures, the text filters, `payTo`, the spend caps, the compose check, the sealed body reader, the bridge's Host and Origin checks. 71 tests in 10 files at PR #55 (62 passing, 9 kept as expected failures); 81 after PR #58, all passing (counted in the files). 37 bugs planted in the code, each caught (removing only one of the two redundant port-22 checks is not, on purpose) | **The summary filter (I4) could be passed with Unicode:** full-width or mathematical letters (`ｉｇｎｏｒｅ`), a soft hyphen or a combining mark inside a word, two spaces or a tab inside a phrase. **Skill names:** `video-ruN` passed (a capital split `run`), and `ja11break` passed (a `1` read as `i` and `l` in one word). **Receipts:** an amount of 2^256 made `verifyReceipt` throw instead of refusing. All eight bugs fixed in PR #58; the new filter was compared with the old one on 420,966 dictionary words and refuses none the old one accepted |
| **The site in a real browser** (`web/scripts/check-site.ts`, PR #52, [journal](ai/journal/2026-12-04-siteqa.md)) | 28 pages × 2 widths (1440 and 390 px) × 2 themes = 112 views, before deployment and with example data: console, other-origin requests, overflow, axe-core 4.11.0 (WCAG 2.1 A and AA), layout shift, every tab stop | the "verified" badge's contrast (4.29:1, AA needs 4.5:1), a 420 px page on a 390 px phone, a pending approval at the bottom of the page, layout jumps of up to 0.14. 112 of 112 views clean on the first full run after the fixes; the reviewer then made the check stricter (the tab walk had stopped early on some pages), and the result of the stricter re-run was not recorded |
| **Docker isolation in CI** (PR #46) | The skill machine's container tests and the verifier's real image build, on every pull request | that the trapped skill run sealed sends 0 bytes, and that a hostile command forges no report and leaves nothing for the next caller, in a real container and not only in fakes |
| **Fresh clone** ([journal](ai/journal/2026-12-04-fresh.md), PR #49) | A clone from GitHub with an empty home folder and no `.env`, every documented command that needs no key | 15 frictions: no prerequisites listed, test counts from 14 PRs earlier, a compose file the READMEs used but the repository does not hold, a verifier that called a missing Docker "rejected", a stack trace on a config left with a `TODO`, `npx sealcell init` offered on the site's home page although the package is not published. Fixed in the docs, PR #51 and PR #53; the README's [Quick check](../README.md#quick-check) comes from it |
| **Engine tests of the pane** ([journal](ai/journal/2026-12-04-panel2.md), PR #44) | `claude plugin test` on four surfaces with Claude Code 2.1.335: 47 tests (outside CI: they need the binary) | an Approve button drawn on executed and expired requests; a refused tool shown as raw JSON; an allowance the indexer could not read shown as "0.00 USDC" |

## What the reviewers caught

Counted from the "Review" sections of the journals (and, for the contracts, from the first audit's findings list). Severity is the reviewer's label; "not labeled" means the journal gives none.

Up to PR #33:

| Run (journal) | Findings | Blockers | Majors | Rejected or left, with a reason |
|---|---|---|---|---|
| contracts, first audit ([contracts-review](ai/journal/2026-12-03-contracts-review.md)) | 16 | 0 | 0 (3 "medium", the rest not labeled) | 0 |
| contracts, second pass ([contracts-integrate](ai/journal/2026-12-04-contracts-integrate.md)) | 6 | 1 | 1 | 0 |
| enclave kit and gateway ([enclave](ai/journal/2026-12-03-enclave.md)) | 8 | 1 | 5 | 0 |
| site and indexer ([site](ai/journal/2026-12-03-site.md)) | 9 | 0 | 3 | 1 |
| trapped demo and attacker ([trapped](ai/journal/2026-12-03-trapped.md)) | 10 | not labeled | not labeled | 1 |
| video-cut ([videocut](ai/journal/2026-12-03-videocut.md)) | 5 | 0 | 2 | 0 (one part of a finding) |
| skill base ([skillbase](ai/journal/2026-12-04-skillbase.md)) | 8 | 2 | 3 | 0 |
| verifier and demo services ([services](ai/journal/2026-12-04-services.md)) | 12 | 1 | 2 | 2 |
| integration ([integration](ai/journal/2026-12-04-integration.md)) | 7 | 0 | 1 (6 not labeled) | 0 |
| indexer follow-up ([indexer2](ai/journal/2026-12-04-indexer2.md)) | 4 | 1 | 1 | 0 |
| skills end to end ([skillse2e](ai/journal/2026-12-04-skillse2e.md)) | 3 | 1 | 0 | 0 |
| testnet scripts ([testnet](ai/journal/2026-12-04-testnet.md)) | 5 | 0 | 0 | 0 |
| threshold order ([recipes2](ai/journal/2026-12-04-recipes2.md)) | 4 | not labeled | not labeled | 0 |
| fixes before testnet ([polish1](ai/journal/2026-12-04-polish1.md)) | 4 | 0 | 1 | 0 |
| data seller ([dataseller](ai/journal/2026-12-04-dataseller.md)) | 6 | 0 | 1 | 2 |
| measurement ([measure](ai/journal/2026-12-04-measure.md)) | 8 | 0 | 2 | 1 (left to the lead; done in #33) |
| the judges' documents ([docs](ai/journal/2026-12-04-docs.md)) | 6 | 0 | 0 (6 "minor") | 0 |
| **Total** | **121** | **7** | **22** | **7** |

PR #35 to #59:

| Run (journal) | Findings | Blockers | Majors | Rejected or left, with a reason |
|---|---|---|---|---|
| creator's kit ([creator](ai/journal/2026-12-04-creator.md)) | 6 | 0 | 1 | 0 |
| long sessions ([polish2](ai/journal/2026-12-04-polish2.md)) | 4 | 0 | 1 | 2 left (the cost by size, then done in #41; the large-call pool) |
| I4 for names ([i4names](ai/journal/2026-12-04-i4names.md)) | 4 | 1 | 1 | 0 |
| neutral names ([aliases](ai/journal/2026-12-04-aliases.md)) | 3 | 0 | 0 (3 minor) | 0 |
| price by size ([sizeprice](ai/journal/2026-12-04-sizeprice.md)) | 9 | 1 | 2 | 1 (its test belongs to other lanes) |
| invariant audit ([invariants](ai/journal/2026-12-04-invariants.md)) | 4 | 0 | 1 | 0 |
| invariant gaps ([gaps](ai/journal/2026-12-04-gaps.md)) | 2 | 0 | 1 | 0 |
| pane engine tests ([panel2](ai/journal/2026-12-04-panel2.md)) | 1 | 0 | 0 (1 minor) | 0 |
| data seller on the site ([indexer3](ai/journal/2026-12-04-indexer3.md)) | 5 | 0 | 1 | 1 left (a panel sentence, for the lead) |
| loose ends ([loose](ai/journal/2026-12-04-loose.md)) | 4 | not labeled | not labeled | 0 |
| fresh clone ([fresh](ai/journal/2026-12-04-fresh.md)) | 2 | not labeled | not labeled | 0 |
| operator tools ([polish3](ai/journal/2026-12-04-polish3.md)) | 2 | not labeled | not labeled | 0 |
| site in a browser ([siteqa](ai/journal/2026-12-04-siteqa.md)) | 4 | not labeled | not labeled | 0 |
| rehearsal 1 ([rehearsal](ai/journal/2026-12-04-rehearsal.md)) | 6 | 0 | 2 | 0 |
| rehearsal 2 ([rehearsal2](ai/journal/2026-12-04-rehearsal2.md)) | 5 | not labeled | not labeled | 0 |
| HOL directory ([hol](ai/journal/2026-12-04-hol.md)) | 5 | 0 | 1 | 1 (left to the lead; done: the HOL SDK dropped) |
| property tests ([fuzzts](ai/journal/2026-12-04-fuzzts.md)) | 4 | 1 | 1 | 0 |
| contract fuzzing ([fuzzsol](ai/journal/2026-12-04-fuzzsol.md)) | 4 | 0 | 1 | 0 |
| filter fixes ([filterfix](ai/journal/2026-12-04-filterfix.md)) | 4 | 0 | 2 | 0 |
| demo readiness ([demofix](ai/journal/2026-12-04-demofix.md)) | 6 | 0 | 2 | 0 |
| **Total** | **84** | **3** | **17** | **5** |

The first runs of the fleet, workstation, pane and sdk lanes have no "Review" section in their journals; their code was reviewed again when later runs changed it (integration, contracts-integrate, recipes2, polish1), and by the testing lanes above.

Examples:

- **A dev machine could pass as ours (enclave, blocker).** In route C, the compose hash the verifier signed was read from the served file, not tied to the Intel quote. A VM that booted with an SSH container but served our clean compose could have been admitted. Now the verifier replays the event log to the quote's RTMR3 and takes the compose hash from that measured log; the test VM that measured a `dev-box` compose is refused.
- **A skill's code could fake its own result and read the next caller's input (skill base, two blockers).** The worker's command ran as the same user as its supervisor and could write the "done" report itself. It could also leave the caller's files in `/dev/shm`, `/tmp` or System V shared memory for the next caller. Now the supervisor keeps only three capabilities, runs each command as another user, and writes its reports to a folder the command cannot touch. A cleaner empties every shared place between calls. Both cases are tested in a real container.
- **The provider budget gave back money it may have spent (price by size, blocker).** When a call to the model provider failed after the request was sent, the gateway's daily budget released its hold, although the provider may have billed it. Now only a connection that never opened, or a 4xx, releases it; every other failure counts its estimate.
- **The first version of the contract fuzzing called the votes bug a limit (contract fuzzing, major).** The reviewer showed it was a bug of the contract, not a property to document; the suite stated the right invariant and kept it as a known bug until PR #60 fixed the contract.

## How we merge

- **The lead coding agent merges** each pull request into `main` locally with `git merge --no-ff`, under a team member's git identity, once CI is green. CI runs four jobs: typecheck and tests (Node 24); the sealed worker's isolation in Docker; the contracts (build with sizes, test, lint, ABIs up to date); a `gitleaks` secret scan. Two git hooks run on every commit: a secret scan, and a check that refuses AI co-author lines (what AI wrote is recorded in [`ai/README.md`](ai/README.md) instead).
- **One commit per pull request since December 4, about 02:20.** JB asked for "about ten times fewer commits". Since then the merge helper squashes each agent branch into a single commit before it is first pushed (it checks that the squashed tree is identical to the branch's), and each agent makes 1 to 3 commits. On `main` that is two commits per PR, the change and its merge: PRs #30 to #60 each brought one commit, except #42 (two) (`git rev-list` between each merge's parents).
- **The incident.** Around 02:20, the merge helper merged PRs #27 and #28 before GitHub had started their CI jobs: `gh pr checks` answered "no checks reported", and the helper read that as green. `main` stayed red for about 40 minutes: a test of `enclave/deploy` expected five workspace folders where there were now six, and a test that was sensitive to the machine's load failed. PR #29 fixed both tests. The helper now waits until GitHub lists the CI jobs (up to about 7 minutes), then watches them and refuses to merge on any failed or cancelled job; it also takes a lock so two merges cannot race on `main`. In the same hour, the ffmpeg install on GitHub's runner hung for 18 minutes; that step is now limited to 4 minutes and may fail without failing the job (PR #32).
- **Red runs on `main` since then:** four runs of the "ci" workflow on `main` failed after a merge whose PR was green: after #36 (a verifier test over Vitest's 5 s timeout), then after #42, #53 and #59. Those three are the same skill-base supervisor tests (`enclave/skill-base/test/supervisor.test.ts`: "kills a worker at its time limit, with its children" after #42 and #59, "never takes a done report the command wrote" after #53), in the tests job after #42 and in the Docker job after #53 and #59. They are not timeouts: the supervisor answered `no-answer` where the test expected a worker killed at its time limit, so the 30 s that PR #42 gave every test does not help. Each of the four next merges passed (#37, #43, #54, #60). These tests are still flaky and not fixed yet ([`limits.md`](limits.md#skills)). The red run after #59 is on `c393f1d`, where an earlier draft of these documents measured its counts; the README's counts are now measured at `f2df388`, whose CI passed. Sources: `gh run list --branch main` and `gh run view --log-failed`.

## Tools and libraries

Exact versions, from the `package.json` files, `contracts/foundry.toml`, `contracts/soldeer.lock` and the journals:

- **Coding agents:** Claude Code (team members' accounts). **Clients:** OpenCode 1.x and 2.x config formats (checked against a fake `opencode` binary in `init`'s tests; the real client is test S4, pending), Claude Code 2.1.335 (`claude plugin validate` and `claude plugin test`, run outside CI).
- **Language and tests:** TypeScript 7.0.2 (type checking only; Node 22.18 or newer runs the sources by type stripping; CI on Node 24), Vitest 5.1.2, fast-check 4.11.0 (property tests, dev dependency), pnpm 10.26.2.
- **Contracts:** Foundry 1.5.1, solc 0.8.30 (`evm_version = cancun`, `via_ir = true`), forge-std 1.12.0, OpenZeppelin Contracts 5.5.0.
- **Hedera and payments:** `@hiero-ledger/sdk` 2.91.0, `viem` 2.58.8, `@x402/core`, `@x402/hedera`, `@x402/fetch` and `@x402/extensions` 2.33.0.
- **Enclaves:** `@phala/dstack-sdk` 0.6.0, `@phala/aci-verifier` 0.11.1, `@phala/dcap-qvl` 0.7.3, `@hpke/core` 1.10.1, `@msgpack/msgpack` 3.1.3; Phala Cloud CLI 1.2.9 (called by the deploy script, not a dependency); base image `node:24.23.0`.
- **Servers and data:** `hono` 4.13.23, `@hono/node-server` 2.1.11, `@modelcontextprotocol/sdk` 1.32.2, `zod` 4.6.7, `yaml` 2.9.1.
- **Site:** React 19.3.1, Vite 8.4.1, Tailwind CSS 4.3.5, happy-dom 21.0.4, Testing Library (React 16.3.3, DOM 10.4.2), Atkinson Hyperlegible fonts 5.3.0.
- **Test tools, not dependencies:** `@hashgraph/hedera-local` 2.40.2 (consensus node 0.72.0, mirror node 0.151.0, JSON-RPC relay 0.75.0) for the rehearsals; `playwright-core` 1.63.0 and `axe-core` 4.11.0 for the site check.
- **Other tools:** ffmpeg 7.1.5 (in the `video-cut` worker image, per its journal), gitleaks 8.30.1, Docker 29.1.3 (opt-in container tests).
- **Read, not copied:** Automata's DCAP attestation v1.2.0 (output layout and a public sample quote for a parser test), dstack's `verifier-v0.6.6` sources (how the compose hash is measured).
- **Vendored with its license:** a small subset of `@hashgraphonline/standards-sdk` 0.1.192 (Apache-2.0): the HCS-11 AI-agent profile schema and the HCS-14 identifier, in `ops/src/hol/vendor/`, with a NOTICE in `ops/src/hol/README.md`. The SDK itself is not a dependency: it brought about 660 packages and changed the lockfile entries of the enclave images.
- **Planned in the specs, not used:** the Hedera Agent Kit. The fleet host signs with `@hiero-ledger/sdk` and `viem` directly.

## What was hard on Hedera

- **HTS tokens inside contracts.** A contract must be associated with a token before it can hold it, through the HTS system contract at `0x167`, which Foundry's local EVM does not have. So association is its own step (`associateTokens()` after `createVault`), and the script runs it without simulation. Circle's test USDC on Hedera has neither `permit` nor EIP-3009, so every spend goes through an allowance. (contracts journal, decision 17)
- **HIP-336 allowances as the budget.** The vault holds no money. It spends from the owner's account with `transferFrom` within the owner's allowance, so the network itself refuses anything above the budget, and setting the allowance to 0 stops everything without the enclave (I8). Two tokens means two allowances: Circle USDC for x402, top-ups and AI, and SaucerSwap's own test USDC for swaps (no pool holds Circle USDC). The fleet host also caps a top-up at the smaller of the allowance and the owner's balance (integration journal, finding 3).
- **The 24 KB contract size limit.** `AgentVaultFactory` carries the vault's creation code. After the review added exact swap routes, it reached 27.4 KB. The rules moved from the constructor to `initialize`, and `via_ir` was turned on: 24,122 bytes now, a 454-byte margin. Every later vault change must be measured with `forge build --sizes`. (contracts-review and contracts-integrate journals)
- **Hollow accounts and EVM aliases.** An account created by a transfer to its EVM address is "hollow" until its first transaction, and it cannot pay in x402 before then. `init` completes it with a 1-tinybar transfer. An account created without an EVM alias appears to contracts as its long-zero address, which breaks every `msg.sender` check. The preflight now blocks such accounts, and an existing account cannot get an alias later. (local journal, decision 11; testnet journal, review 1)
- **The relay reads the past.** On Hedera, the JSON-RPC relay answers `eth_call` and `eth_estimateGas` from the mirror node, a few seconds behind consensus. On the local network this showed up four times: a publish not seen yet (B1), a gas estimate too low by half (B2), a new vault not readable yet (B20), a balance read just after a sale (B17). Our code now reads again until a deadline, and doubles the gas estimate (Hedera charges the gas used, not the limit). ([`rehearsal.md`](rehearsal.md) § 2 and § 5.2)
- **Two EVM addresses for one contract.** The HTS `approve` refused the long-zero address of a contract created by an EVM `CREATE` and accepted its other EVM address (B3). SaucerSwap's routers were created by Hedera's `ContractCreate`, so their long-zero address is right; for our own contracts, the address to use as an HTS spender is the mirror node's `evm_address`. ([`rehearsal.md`](rehearsal.md) § 2)
- **A testnet pool about 47 times off the oracles.** On December 3, the SaucerSwap test pools priced HBAR at 2.34 to 2.52 USDC against 0.0504 USD on Chainlink and Supra (46.6× on V2, 50× on V1, [`spikes/S9.md`](spikes/S9.md)). A guard "pool against oracle" would refuse every trade. So the agents compare the two oracles with each other and the pool with itself. The vault's per-route minimum rate stays 0 on testnet. The protection is a non-zero minimum output from the quoter minus 1 % slippage, within the caps.
- **x402 on Hedera has one recipient and a fixed price.** A skill cannot be paid to three parties at once, so the machine is paid and then splits 85/10/5 itself in one multi-party transfer. The facilitator's rate (about 50 paid calls a minute for a whole gateway, COMPUTED in our pre-event notes) is why inference is sold in packs of 10. The first payment to an account not yet associated with the token costs the facilitator about 48 times more (0.4256 HBAR against 0.0089, measured locally), so our machines now associate Circle USDC themselves at boot (PR #59).

## What is not done

- **Nothing on Hedera testnet yet:** contracts, topics, machines, skills, the site on the server, the directory listing and the demo agent wait for the team's accounts ([`runbook-testnet.md`](runbook-testnet.md)).
- **Thursday tests still open:** S2 (DCAP on Hedera: route A or C), S3 (a fresh Phala VM on dstack 0.6.6), S4 (model provider and clients), S5 (x402 on Hedera), S8 (the pane in a real session); S1 and S7 have only their read-only parts ([`spikes.md`](spikes.md)).
- **The measurement** ("before and after" on public repositories): the tooling is merged (`demo/measurement/`, PR #33, [`measurement.md`](measurement.md)); no run yet, and its repositories, task and model wait for the team's confirmation (measure journal).
- **`store_publish`** answers `not-supported`; skills are published by the team's script (`ops/scripts/publish-skill.ts`, which now has a creator-only mode). No outside creator's skill yet.
- **The OpenCode 2 plugin** for the pane (P2), chunked uploads for large skill inputs, and the pane's line for the bridge's counters.
- **The product name, domain and npm package.**
- The full list of limits: [`limits.md`](limits.md).
