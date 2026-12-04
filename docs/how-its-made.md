# How it's made

How the team builds this project at ETHGlobal Agentic Markets with coding agents, from specs written before the event. Every number below comes from the git history or from the agents' journals in [`ai/journal/`](ai/journal/README.md); the place is named next to it. Last update: Friday, December 4, 2026, about 04:00 Paris, on `main` at `1748872` (PR #33).

## Timeline

| When (Paris) | What | Source |
|---|---|---|
| Dec 1 and 2 | Plain-text specs and plans, in French, no code: seven specs (S1 to S7), the architecture with flows F1 to F10 and invariants I1 to I18, the build plan, the Thursday tests, the task list | [`specs/README.md`](specs/README.md), [`prior-work.md`](prior-work.md) |
| Dec 3, 18:00 | Hacking opens | ETHGlobal |
| Dec 3, 18:20 to 18:41 | Repository, guards, specs copied unchanged, monorepo, two read-only tests on testnet (S9 oracles and venues, S7 ERC-8004) | PRs #1 to #6 |
| Dec 3, 19:21 to 20:07 | The pane, the contracts, the CLI skeleton, the shared formats (sdk), the read-only part of test S1 (both test USDC tokens) | PRs #7 to #11 |
| Dec 3, 23:38 to Dec 4, 01:26 | The trapped demo, `video-cut`, the bridge and MCP server, the fleet host, the site and indexer, the enclave kit and gateway, the contracts review, the demo services, the skill base, the first integration | PRs #12 to #23 |
| Dec 4, 01:42 to 03:49 | Indexer follow-up, skills end to end, testnet scripts and runbook, the threshold order and green light, fixes before testnet, the data seller, CI hardening, the leak measurement tooling | PRs #24 to #33 |
| From Dec 4 | Going live on Hedera testnet (waits for the team's accounts), then measurement, video and submission | [`status.md`](status.md) |

At this point: 33 pull requests merged, 447 commits (388 without merges), all with a team member as author (`git log`). The event ends on Sunday, December 6, 18:00 Paris.

## The method

1. **Specs first.** The pre-event specs fix what each piece must do, its rules and its tests, and which lane owns which folder (`specs/plans/ARCHITECTURE.md` § 6). The 18 invariants each name the test that proves them; the agents name their tests after them (`test_I7_…`, `I15` in the MCP tests).
2. **Lanes.** Five lanes, A to E: machines and trust, site and indexer, online agents, the workstation (CLI, sdk, pane), skills and services. Each coding agent works in its **own git worktree and branch** (a lane may run two agents on separate folders), with a written brief: the spec sections, the folders it may write, the shared data formats it must follow exactly, and a definition of done. Common rules apply to every agent: no key ever, tests offline, exact dependency versions, no AI name in commits.
3. **Builder, reviewer, fixer.** After the builder, an independent reviewer agent reads the branch against the spec and the invariants, and tries to break it with its own probe scripts. A third run applies the findings: it reproduces each one first, then makes one fix with one test that fails on the old code. It writes the result in the journal's "Review" section: applied, rejected (with the reason), still open.
4. **Journals.** Each run writes [`ai/journal/<date>-<agent>.md`](ai/journal/README.md): what it was asked, files, test results, libraries, **decisions to check** (choices the spec left open), **requests to the lead** (changes outside its folders) and blockers. The lead turns the requests into small "lead requests" PRs (#16, #21, #25) or into the next agent's brief.
5. **Merges.** The lead coding agent merges each pull request into `main` locally, under a team member's git identity, once CI is green (`typecheck`, every package's tests, a `gitleaks` scan). Two git hooks run on every commit: a secret scan, and a check that refuses AI co-author lines (what AI wrote is recorded in [`ai/README.md`](ai/README.md) instead).
6. **Integration runs.** When lanes meet, a dedicated run wires them and fixes what breaks: the contracts' consumers after the review (`2026-12-04-contracts-integrate`), the fleet host on the enclave kit and its AI purchases (`2026-12-04-integration`), the skill machine with the verifier's image (`2026-12-04-skillse2e`), the testnet scripts (`2026-12-04-testnet`), small fixes before testnet (`2026-12-04-polish1`).

## What the reviewers caught

Counted from the "Review" sections of the journals (and, for the contracts, from the first audit's findings list). Severity is the reviewer's label; "not labeled" means the journal gives none.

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
| these documents ([docs](ai/journal/2026-12-04-docs.md)) | 6 | 0 | 0 (6 "minor") | 0 |
| **Total** | **121** | **7** | **22** | **7** |

The first runs of the fleet, workstation, pane and sdk lanes have no "Review" section in their journals; their code was reviewed again when later runs changed it (integration, contracts-integrate, recipes2, polish1).

Three examples:

- **A dev machine could pass as ours (enclave, blocker).** In route C, the compose hash the verifier signed was read from the served file, not tied to the Intel quote. A VM that booted with an SSH container but served our clean compose could have been admitted. Now the verifier replays the event log to the quote's RTMR3 and takes the compose hash from that measured log; the test VM that measured a `dev-box` compose is refused.
- **A skill's code could fake its own result and read the next caller's input (skill base, two blockers).** The worker's command ran as the same user as its supervisor and could write the "done" report itself. It could also leave the caller's files in `/dev/shm`, `/tmp` or System V shared memory for the next caller. Now the supervisor keeps only three capabilities, runs each command as another user, and writes its reports to a folder the command cannot touch. A cleaner empties every shared place between calls. Both cases are tested in a real container.
- **The verifier built what the creator wrote (verifier, blocker; then skills end to end, blocker).** A creator's Dockerfile could use parser directives or networked build steps. The verifier now builds only a Dockerfile it regenerates from its own parse: every `RUN` without network except one allowed `apt-get install` step, and an allow-list of base images and apt packages. A second review found that `useradd` options in the final stage could plant a file at the supervisor's path (the fixer reproduced it: the image printed `EVIL`); the final stage's set-up commands are now checked option by option.

## Tools and libraries

Exact versions, from the `package.json` files, `contracts/foundry.toml`, `contracts/soldeer.lock` and the journals:

- **Coding agents:** Claude Code (team members' accounts). **Clients:** OpenCode 1.x and 2.x config formats (checked against a fake `opencode` binary in `init`'s tests; the real client is test S4, pending), Claude Code 2.1.335 (`claude plugin validate` and `claude plugin test`, run outside CI).
- **Language and tests:** TypeScript 7.0.2 (type checking only; Node 22.18 or newer runs the sources by type stripping; CI on Node 24), Vitest 5.1.2, pnpm 10.26.2.
- **Contracts:** Foundry 1.5.1, solc 0.8.30 (`evm_version = cancun`, `via_ir = true`), forge-std 1.12.0, OpenZeppelin Contracts 5.5.0.
- **Hedera and payments:** `@hiero-ledger/sdk` 2.91.0, `viem` 2.58.8, `@x402/core`, `@x402/hedera`, `@x402/fetch` and `@x402/extensions` 2.33.0.
- **Enclaves:** `@phala/dstack-sdk` 0.6.0, `@phala/aci-verifier` 0.11.1, `@phala/dcap-qvl` 0.7.3, `@hpke/core` 1.10.1, `@msgpack/msgpack` 3.1.3; Phala Cloud CLI 1.2.9 (called by the deploy script, not a dependency); base image `node:24.23.0`.
- **Servers and data:** `hono` 4.13.23, `@hono/node-server` 2.1.11, `@modelcontextprotocol/sdk` 1.32.2, `zod` 4.6.7, `yaml` 2.9.1.
- **Site:** React 19.3.1, Vite 8.4.1, Tailwind CSS 4.3.5, happy-dom 21.0.4, Testing Library (React 16.3.3, DOM 10.4.2), Atkinson Hyperlegible fonts 5.3.0.
- **Other tools:** ffmpeg 7.1.5 (in the `video-cut` worker image, per its journal), gitleaks 8.30.1, Docker 29.1.3 (opt-in container tests).
- **Read, not copied:** Automata's DCAP attestation v1.2.0 (output layout and a public sample quote for a parser test), dstack's `verifier-v0.6.6` sources (how the compose hash is measured).
- **Planned in the specs, not used:** the Hedera Agent Kit. The fleet host signs with `@hiero-ledger/sdk` and `viem` directly.

## What was hard on Hedera

- **HTS tokens inside contracts.** A contract must be associated with a token before it can hold it, through the HTS system contract at `0x167`, which Foundry's local EVM does not have. So association is its own step (`associateTokens()` after `createVault`), and the script runs it without simulation. Circle's test USDC on Hedera has neither `permit` nor EIP-3009, so every spend goes through an allowance. (contracts journal, decision 17)
- **HIP-336 allowances as the budget.** The vault holds no money. It spends from the owner's account with `transferFrom` within the owner's allowance, so the network itself refuses anything above the budget, and setting the allowance to 0 stops everything without the enclave (I8). Two tokens means two allowances: Circle USDC for x402, top-ups and AI, and SaucerSwap's own test USDC for swaps (no pool holds Circle USDC). The fleet host also caps a top-up at the smaller of the allowance and the owner's balance (integration journal, finding 3).
- **The 24 KB contract size limit.** `AgentVaultFactory` carries the vault's creation code. After the review added exact swap routes, it reached 27.4 KB. The rules moved from the constructor to `initialize`, and `via_ir` was turned on: 24,122 bytes now, a 454-byte margin. Every later vault change must be measured with `forge build --sizes`. (contracts-review and contracts-integrate journals)
- **Hollow accounts and EVM aliases.** An account created by a transfer to its EVM address is "hollow" until its first transaction, and it cannot pay in x402 before then. `init` completes it with a 1-tinybar transfer. An account created without an EVM alias appears to contracts as its long-zero address, which breaks every `msg.sender` check. The preflight now blocks such accounts, and an existing account cannot get an alias later. (local journal, decision 11; testnet journal, review 1)
- **A testnet pool about 47 times off the oracles.** On December 3, the SaucerSwap test pools priced HBAR at 2.34 to 2.52 USDC against 0.0504 USD on Chainlink and Supra (46.6× on V2, 50× on V1, [`spikes/S9.md`](spikes/S9.md)). A guard "pool against oracle" would refuse every trade. So the agents compare the two oracles with each other and the pool with itself. The vault's per-route minimum rate stays 0 on testnet. The protection is a non-zero minimum output from the quoter minus 1 % slippage, within the caps.
- **x402 on Hedera has one recipient and a fixed price.** A skill cannot be paid to three parties at once, so the machine is paid and then splits 85/10/5 itself in one multi-party transfer. The facilitator's rate (about 50 paid calls a minute for a whole gateway, COMPUTED in our pre-event notes) is why inference is sold in packs of 10.

## What is not done

- **Nothing on Hedera testnet yet:** contracts, topics, machines, skills, the site on the server and the demo agent wait for the team's accounts ([`runbook-testnet.md`](runbook-testnet.md)).
- **Thursday tests still open:** S2 (DCAP on Hedera: route A or C), S3 (a fresh Phala VM on dstack 0.6.6), S4 (model provider and clients), S5 (x402 on Hedera), S8 (the pane in a real session); S1 and S7 have only their read-only parts ([`spikes.md`](spikes.md)).
- **The measurement** ("before and after" on public repositories): the tooling is merged (`demo/measurement/`, PR #33, [`measurement.md`](measurement.md)); no run yet, and its repositories, task and model wait for the team's confirmation (measure journal).
- **`store_publish`** answers `not-supported`; skills are published by the team's script (`ops/scripts/publish-skill.ts`). No outside creator's skill yet.
- **The OpenCode 2 plugin** for the pane (P2), chunked uploads for large skill inputs, and the pane's line for the bridge's counters.
- **The product name, domain and npm package.**
- The full list of limits: [`limits.md`](limits.md).
