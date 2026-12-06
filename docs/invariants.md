# The 18 security invariants: where they are enforced, what proves them

Mutation testing of these guards (213 mutants over 63 guards, each survivor killed by a new test or shown equivalent): [`docs/mutation.md`](mutation.md).

Audit of `docs/specs/plans/ARCHITECTURE.md` § 4 (I1 to I18) against the code on `main` at `a349f2f`
(December 4, 2026). One row per invariant: the rule in one sentence, where the code enforces it,
the tests that prove it (file paths; every test named here was run and is green, or is the opt-in
Docker test of I3), and what only a live network can prove. Journal of this audit:
[`ai/journal/2026-12-04-invariants.md`](ai/journal/2026-12-04-invariants.md). The four gaps it
found (H1 to H4) are closed since (December 4, branch `fix/invariant-gaps`; journal
[`ai/journal/2026-12-04-gaps.md`](ai/journal/2026-12-04-gaps.md)): their `it.fails` are now
plain tests, green.

The contract invariants (I6, I7, I8, I10, I14, I17, I18) are also checked by **stateful fuzzing**
(`contracts/test/invariant/*.invariants.t.sol`, journal
[`ai/journal/2026-12-04-fuzzsol.md`](ai/journal/2026-12-04-fuzzsol.md)): after every call of a
random sequence of handler actions, in CI (128 runs × 100 calls per invariant) and in the deep
profile (1,000 × 150). Each suite has a reach test that fails if its handler stops reaching the
states that matter, and every invariant was shown able to fail by a mutation of the contract
([table below](#stateful-fuzzing-the-mutations-that-prove-the-suites-can-fail)). The fuzzing found
one real bug, I10 across `ReceiptVotes` deployments, fixed since (December 4, branch
`fix/receipt-votes-retire`, journal [`ai/journal/2026-12-04-retire.md`](ai/journal/2026-12-04-retire.md)).

**Since this audit** (up to PR #75, `main` at `7fbc988`: 2,567 TypeScript tests in 22 packages and
260 Foundry tests, [README](../README.md#what-runs-today)): the red team attacked the invariants
across components ([`security-review.md`](security-review.md)); the fleet hardening added two checks
around I6 and I7, the host's launch signature and the vault's price floor ([below](#two-checks-around-i6-and-i7-fleet-hardening-december-4));
and CI runs I3's container tests on every pull request (since PR #46). The rows below keep the
audit's wording, with these updates where a row had become stale.

## Method

1. Read § 4 and the flows F1 to F10 of the architecture; state each invariant in one sentence.
2. Find the code on the path a real call takes (not a helper beside it): the bridge runtime
   (`createBridgeRuntime`), the MCP server (`createMcpServer` with a real MCP client in memory),
   the enclave kit's machine, the gateway's front door, the contracts.
3. Run the existing tests (all green at the start of this audit, `main` at `ae31fd7`: 1,737
   TypeScript tests in 21 packages, 12 skipped because opt-in or live; 214 Foundry tests)
   and judge each one: does it go through that path, and can it fail? A test of a pure helper
   counts only when the real path calls that helper unconditionally.
4. Write the missing tests, through the same paths with the repository's own fakes
   (`packages/cli/test/fakes.ts`, the kit's test machine, `VaultFixture`). Four of the new tests
   (the HPKE key from the chain, the expired admission, the two run-time I5 cases) were checked by
   breaking the code they guard on purpose (the HPKE key taken from the machine, the expiry check
   removed, the run-time manifest and status checks removed): each turned red, then the code was
   restored. The Solidity tests assert the exact revert reason (an access check,
   not any revert), except the two malleated signatures, which may revert for either reason.
5. Note what fakes cannot prove: the relays, HTS, HCS, Phala, Intel, RedPill, the hosts' dialogs.

"End to end" below means: through the real runtime or server and the real check, with only the
network edges faked. "Unit" means: the real check function, called directly.

## The table

| # | The rule, in one sentence | Where it is enforced | Tests that prove it | Only a live network can prove |
|---|---|---|---|---|
| **I1** | The bridge and the MCP send no content to a machine whose key is not admitted on Hedera for the expected role (the bridge reads the gateway's admission at its first call and again at least every 10 minutes, `REVERIFY_MS`; see [`guarantees.md`](guarantees.md)); the HPKE key used is the one on chain. | `packages/cli/src/machine.ts` `verifyMachine` (called by `bridge/gateway.ts` `ensureVerified`, `mcp/skills.ts` `skillRun`, `mcp/fleet/hostClient.ts`); the machines' own purchases: `enclave/fleet-host/src/host/gatewayAi.ts`, `enclave/skill-base/src/chain.ts`, `enclave/data-seller/src/runtime.ts`, `services/demo-runner/src/sealed.ts`. | End to end: `packages/cli/test/bridge.test.ts` ("I1: a gateway that is not admitted gets nothing", 4 tests); `packages/cli/test/skills.test.ts` ("I1: a skill machine that is not admitted gets nothing"); `enclave/fleet-host/test/gatewayAi.test.ts` ("I1: a gateway not admitted now…"). **New:** `packages/cli/test/invariants.test.ts` (the HPKE key comes from the chain even when `/attestation` names another key; a key admitted for another role, for the bridge and for `skill_run`; a relay that says "admitted" with an expired admission). | The real `EnclaveRegistry.isAdmitted` / `admissionOf` through Hashio; an admitted gateway answering. |
| **I2** | The gateway forwards nothing to the model provider unless the provider's GPU attestation verified and has not expired. | `enclave/gateway/src/provider.ts` `ProviderGuard.ensure` (every paid route, `/v1/credits` and `/model-attestation` in `gateway.ts`), `createAciVerifier` (`@phala/aci-verifier` 0.11.1); the bridge re-checks the signed `/model-attestation` (`machine.ts` `verifyModelAttestation`). | End to end: `enclave/gateway/test/gateway.test.ts` ("I2: no verified provider, nothing forwarded", 3 tests, fake verifier); `packages/cli/test/bridge.test.ts` ("refuses when the GPU link is not verified"). **New:** `enclave/gateway/test/aciVerifier.test.ts` (the real wrapper, library mocked: what it asks for, every failure is "not verified", a failed refresh reconnects; H2 closed: id-1 to id-4 must each be an explicit `pass`, so a "PARTIAL" verdict, and each of the four checks skipped, informational, failed or missing, are refused). | RedPill's live ACI report, Intel and NVIDIA roots, the TLS pin; an expired attestation in real time. |
| **I3** | The creator's code runs without any network and sees only `/in` and `/out`. | `enclave/skill-base/src/compose.ts` (worker `network_mode: none`, tmpfs volumes), `enclave/deploy/src/skillComposeCheck.ts` (an allowlist of the worker's settings), `enclave/skill-base/worker/supervisor.ts`. | Static: `enclave/skill-base/test/compose.test.ts` ("the skill machine compose (I3, I13, I14)"), `enclave/deploy/test/compose.test.ts` ("refuses a skill whose worker has a network"). Real containers, **opt-in** locally: `enclave/skill-base/test/docker.test.ts` (`SKILL_BASE_DOCKER_TESTS=1`, Docker), run by CI's "sealed worker isolation (Docker)" job on every pull request since PR #46. Run 3 times for this audit: "runs the trapped skill sealed: … 0 bytes reach the attacker" and "a hostile command can neither forge its report nor carry one call's inputs" passed every time; the two `docker exec` probes (no network; cannot write `/in`, `/ctl`) failed 5 times out of 6 with exit 137/128, a race with the supervisor's boot sweep, not a breach (gap H3). **H3 closed:** the supervisor prints `{"event":"supervisor.idle"}` after its boot clean-up and the test waits for it before its first probe; run 3 times after the fix (machine load about 45): 4 of 4 green each time. The no-network probe, run by hand with the worker's settings, printed `{"names":["lo"],"dns":false,"fetch":false}` (journal). | The same on the TDX VM at Phala (`curl` from the worker fails; reading the gate's `/etc/hostname` fails). |
| **I4** | The installed `SKILL.md` is generated by us; no creator text reaches the local agent except the filtered summary. | `packages/cli/src/mcp/skillMd.ts` `generateSkillMd`, `mcp/neutralNames.ts` (names of ours), `mcp/skills.ts` (`skill_add`, `skill_search`); `packages/sdk/src/textFilter.ts`, `contracts/skillManifest.ts` (strict schema); `services/verifier/src/verify.ts`. | End to end: `packages/cli/test/skills.test.ts` ("skill_add (I5, I4)", 8 tests on I4); unit: `packages/sdk/test/textFilter.test.ts`, `skillNames.test.ts`; `services/verifier/test/verify.test.ts` (2 tests). **New:** `packages/cli/test/invariants.test.ts` (the image reference, the creator's address, the tool, input and output names never appear in the written `SKILL.md`). | None beyond the tests; whether Claude Code or OpenCode obey the text is outside our control. |
| **I5** | A skill installs, and runs, only if its manifest's keccak256 equals the hash in `SkillRegistry`. | `packages/cli/src/mcp/skills.ts` `skillAdd` (hash of the served bytes) and `skillRun` (hash of the installed bytes, against the chain and the install record); the gate: `enclave/skill-base/src/gate.ts`. | End to end: `packages/cli/test/skills.test.ts` ("refuses a manifest changed by one byte (I5)"); `enclave/skill-base/test/gate.test.ts` ("does not serve … whose manifest differs on chain (I5)"). **New:** `packages/cli/test/invariants.test.ts` (an installed manifest edited on disk afterwards, and a skill revoked after its install: `skill_run` contacts no machine and signs nothing). | The store and `SkillRegistry` live. |
| **I6** | The vault accepts an agent key only with a birth certificate signed by a key admitted for `fleet-host` that cites this vault (its owner and rules too). | `contracts/src/AgentVault.sol` `registerAgent`, `_onlyActiveAgent`; `packages/sdk/src/birthCertificate.ts`. | `contracts/test/AgentVault.t.sol` (`test_I6_*`, 10 tests: non-admitted signer, other role, expired host, other vault, other owner or rules, tampered, only the owner, unborn key, revoked host); `packages/sdk/test/birthCertificate.test.ts`; `enclave/fleet-host/test/e2e.test.ts` (launch in seven steps). **Fuzzing:** `contracts/test/invariant/AgentVault.invariants.t.sol` (`invariant_I6_onlyTheCurrentAgentSpends`; mutation M17). | `registerAgent` on Hedera with a certificate from the admitted fleet host (EIP-712 with chain id 296). |
| **I7** | For each token, the vault refuses a spend over the 24 h cap, over the per-operation maximum, to a recipient not allowed, at or after the end date, while paused or after kill. | `AgentVault.sol` `_spend`, `pay`, `topUp`, `swap` (`_checkSwap`), `_onlyActiveAgent`. | `contracts/test/AgentVault.t.sol` (`test_I7_*`: the 5 cases × 2 tokens, the token outside the rules, one token's cap not blocking the other; `testFuzz_I7_rollingWindowNeverExceedsTheCap`); `AgentVaultSwap.t.sol`. **Fuzzing:** `contracts/test/invariant/AgentVault.invariants.t.sol` (`invariant_I7_neverOverTheDailyCapInAnyRolling24h`, `invariant_I7_noOperationOverItsMaximum`, `invariant_I7_onlyAllowedRecipientsAndRoutes`, and `invariant_noCustody`; mutations M1, M5, M6, M16). | HTS tokens through HIP-336 allowances (the tests use an ERC-20 stand-in, `MockHtsToken`); the demo refusal `CONTRACT_REVERT_EXECUTED` on HashScan. |
| **I8** | The owner can always stop the agent and cut its budget without the enclave: `kill`, and allowances at 0. | `AgentVault.sol` `kill`, `pause` (no registry call); `packages/cli/src/mcp/fleet/tools.ts` `fleet_stop` (`zeroAllowances`). | `contracts/test/AgentVault.t.sol` (`test_I8_killWorksWithoutTheEnclaveOrTheRegistry`, `test_I8_allowancesAtZeroStopEveryTransferFrom`, `test_I8_allowanceSmallerThanTheCapStillBounds`); `packages/cli/src/mcp/fleet/test/tools.test.ts` ("stop kills the vault and, when asked, sets both allowances to 0"). **New:** `contracts/test/Invariants.t.sol` (`test_I8_theOwnerKillsAfterTheGuardianPaused`). **Fuzzing:** `contracts/test/invariant/AgentVault.invariants.t.sol` (`invariant_I8_nothingSpentAfterKill`, `invariant_I8_theOwnerCanAlwaysStopAndLowerCaps`; mutation M4). | That HTS refuses `transferFrom` at the network level once the allowance is 0 (only a live `AccountAllowanceApproveTransaction` shows it). |
| **I9** | Each payment and each served request gives a signed receipt, and each receipt is one line (its hash) of the machine's `ledger-<agent>` HCS topic. | `enclave/kit/src/receipts.ts`, `ledger.ts`, `machine.ts`; `packages/sdk/src/ledger.ts`. | End to end: `enclave/gateway/test/gateway.test.ts` ("I9: 10 requests on one pack": 1 purchase, 10 signed receipts, 10 ledger lines with the receipts' hashes); `enclave/kit/test/machine.test.ts` ("…a receipt and a ledger line (I9)"); `enclave/skill-base/test/gate.test.ts` (round trip with receipt, revenue and split lines); unit `packages/sdk/test/ledger.test.ts`. | The 10 lines on the mirror node and the one purchase on HashScan. |
| **I10** | A receipt votes once, and only for its payer, across every deployment of `ReceiptVotes` (now holds across deployments: an older deployment is retired when a newer one replaces it, and the newer one takes no vote before that). | `contracts/src/ReceiptVotes.sol` `vote`, `_useReceipt` (used set keyed by the EIP-712 digest; OpenZeppelin's `tryRecover` refuses high-s and 64-byte forms); across deployments: `isUsed` (a new deployment asks the ones it replaces, `previous`) and `retire` (the deployer retires the old one, once, to a successor that names it; a retired one refuses every vote, and a new one refuses every vote until its `previous` is retired to it, so one deployment is open at a time), called by `contracts/script/DeployPlatform.s.sol` right after the deploy (two transactions, no double vote in between). | `contracts/test/ReceiptVotes.t.sol` (`test_I10_sameReceiptTwiceRefused`, `test_I10_otherCallerRefused`, `REST4` across redeployments, `REST5`; **across deployments:** `test_I10_anOlderDeploymentRefusesAReceiptThatVotedOnANewerOne`, `test_I10_retirementKeepsTheVotesAndTheReads`, `test_I10_aNewDeploymentIsClosedUntilThePreviousIsRetiredToIt`, `test_retire_onlyTheDeployer`, `test_retire_onlyOnce`, `test_retire_onlyToASuccessorThatNamesThisOne`, `test_retire_aStrangersSuccessorCannotBlockTheNewest`); `contracts/test/DeployScripts.t.sol` (`test_deployPlatform_aRedeployRetiresThePreviousReceiptVotes`, `test_deployPlatform_refusesAPreviousItCannotRetire`). **New:** `contracts/test/Invariants.t.sol` (`ReceiptOnceTest`: the malleated `(r, n−s, v^1)` form and the EIP-2098 form of a used receipt's signature are refused; a raised amount breaks the signature). **Fuzzing:** `contracts/test/invariant/ReceiptVotes.invariants.t.sol` over up to three deployments, the move done during the run (deploy the next, votes tried on it while pending, retire the open one to it; `invariant_I10_oncePerDeploymentAndNeverOnANewerOne`, `invariant_I10_aReceiptVotesAtMostOnceAcrossDeployments`, `invariant_I10_aVoteWeighsTheReceiptAmount`, `invariant_I10_onlyAdmittedMachinesReceiptsCount`, `invariant_I10_onlyTheDeployerRetiresOnceToItsSuccessor`; mutations M11 to M13, R1 to R6). | A live vote; a live redeploy (the retirement right after the deploy). |
| **I11** | The init wallet pays at most 0.20 USDC per call (a pack included) and 1 USDC per UTC day, across the bridge and the MCP, and the `fleet_*` tools never sign with it. | `packages/sdk/src/caps.ts` `decideSpend`; `packages/cli/src/spend.ts` (file lock shared by both processes); `payments.ts` (hook before signing); `mcp/fleet/files.ts`, `ownerChain.ts` (owner wallet only). | Unit on the real payer: `packages/cli/test/payments.test.ts` ("I11: the init wallet's caps", 6 tests); `packages/cli/test/fileLock.test.ts`; `packages/cli/src/mcp/fleet/test/tools.test.ts` ("never signs with the init wallet…"); `packages/cli/test/wallets.test.ts`. **New:** `packages/cli/test/invariants.test.ts` (through the bridge: a 2 USDC pack is not signed; 1 USDC reserved by the other process stops the bridge's next pack). | A real x402 settlement through Blocky402. |
| **I12** | The demo credit is limited per device and per IP, the online demo cannot be drained, and every served address is recorded and never counted as external revenue. Since the second red team, the faucet's money is also followed through our machines' payouts, in time order (grants first, then by amount), and the settlement audit counts a payer's debit once across ledgers (`services/api/src/faucetFollow.ts`, `settlementAudit.ts`). | `services/faucet/src/app.ts`, `store.ts`, `clientKey.ts`; `services/demo-runner/src/budget.ts`, `app.ts`; `services/api/src/classify.ts`, `faucetServed.ts`. | `services/faucet/test/faucet.test.ts` ("I12: three fast requests give one grant", per IP / address / device, IPv6 /64, global cap, restart); `services/demo-runner/test/demoRunner.test.ts` (2 USDC total across restarts, 3 clicks give 1 run); `services/api/test/classify.test.ts`, `faucetServed.test.ts`, `guardianTakeover.test.ts`, `confirmedExternal.test.ts` (only the buyers the team confirmed as outside are published as external before our list is complete). | The faucet behind the real proxy (`X-Forwarded-For`); the classification on real mirror data. |
| **I13** | The image admitted for `skill:<id>` is the one the verifier built from source. | `contracts/src/SkillRegistry.sol` `setStatus` (measured = published, or no `verified`/`flagged`); `EnclaveRegistry.sol` `allowImage` (skill roles need an image the skill registry approves); `services/verifier/src/verify.ts`, `onchain.ts`. | `contracts/test/SkillRegistry.t.sol` (`test_I13_*`, 3 tests); `contracts/test/EnclaveRegistry.t.sol` (`test_I13_allowImage_*`, 2 tests); `contracts/test/SkillAdmission.t.sol` (`REST1`); `services/verifier/test/verify.test.ts` ("I13: the image admitted is the one built here"), `i13.test.ts`; `enclave/deploy/test/admission.test.ts` (the skill machine's admission). | A reproducible build by the verifier, `setStatus` and `allowImage` on chain. |
| **I14** | No admitted machine offers SSH: only dstack 0.6.6 production images and the exact hash of the compose we built are allowed, with no dev-box mark and private logs and sysinfo. | `contracts/src/EnclaveRegistry.sol` `allowOs`, `allowImage`, `admit`, `admitAttested`; `enclave/deploy/src/compose.ts`, `composeCheck.ts` (an allowlist of keys and values for every machine service but the skill worker, which has its own; H1), `phala.ts`, `admission.ts`. | `contracts/test/EnclaveRegistry.t.sol` (`test_I14_*`, 4 tests: dev system image refused by `allowImage` and `admit`, dev-box compose refused, image on a disallowed system image); `enclave/deploy/test/compose.test.ts` ("I14: the compose we build", "a compose that is never allowed"), `phala.test.ts` (dstack 0.6.6 pinned, `--dev-os` refused), `admission.test.ts`. **New:** `enclave/deploy/test/composeHardening.test.ts` and `enclave/data-seller/test/composeHardening.test.ts` (H1 closed: the composes we build pass; on the gateway, the fleet host, the data seller and a skill's gate, `cap_add`, host devices, `device_cgroup_rules`, `userns_mode`, `cgroup`, `cgroup_parent`, `volumes_from`, `runtime`, any other `security_opt`, any `network_mode` but `none`, `privileged` other than `false`, host bind mounts in short and long form, a remote log driver and unknown keys are refused, through `checkDockerCompose` and `checkAppCompose`; so are the bypasses of a key list: a YAML merge key at any depth, an alias, another letter case, a duplicated key, a top-level network or a volume bound to the host by its driver options, `include`, an explicit tag such as `!reset` (on a setting, a whole service or the skill worker's `network_mode`), a `%YAML` or `%TAG` directive, a second document, and a port list other than `"<n>:<n>"` strings without port 22). **Fuzzing (the registry half):** `contracts/test/invariant/EnclaveRegistry.invariants.t.sol` (`invariant_isAdmittedFollowsRevocationsAndDisallows`: no admission on an image or system image not allowed, and none survives a disallow; `invariant_aQuoteAdmitsAtMostOnce`, `invariant_anAdmissionNeverReplacesALaterOne`, `invariant_onlyThePlatformTheKeyOrItsOperatorRevoke`; mutations M7 to M10). **Red team goal 7** ([`security-review.md`](security-review.md)): `enclave/deploy/test/redteamI14.test.ts` (Docker Compose interpolates `$NAME` too: a `$` anywhere but a whole `${NAME}` environment value is refused, so is an environment entry without a value or in list form, and a key written twice by its text, `1` and `"1"`) and `enclave/skill-base/test/compose.test.ts` ("red team goal 7": a worker setting `$HEDERA_JSON_RPC_BACKUP_URL` refused, sizes of zero refused, the verifier's machine template never written for a compose that fails the checks). | A real Phala deploy: measured RTMRs, DCAP on Hedera (route A gas), no port 22 reachable on the CVM. |
| **I15** | The panel reads no key and signs nothing; every fleet spend (launch, top-up, test of the vault, green light), and since 4/12 a resume (it lets an agent spend again), goes through the MCP's dialog with a mandatory field, and a host that cannot show it gets a refusal. | `packages/cli/src/mcp/confirm.ts` `createConfirmer`; `mcp/fleet/tools.ts` `confirmSpend`; `packages/claude-plugin/hooks/*` (calls the MCP with ids only). | End to end: `packages/cli/test/mcpFleetConfirm.test.ts` (real server and client: declined, cancelled, accepted without the field, wrong budget, no dialog → nothing signed); `packages/cli/test/confirm.test.ts` (8 tests); `packages/cli/src/mcp/fleet/test/tools.test.ts` ("I15: every spending tool refuses…", the four tools); `enclave/fleet-host/test/e2e.test.ts` (green light under I15); `packages/cli/test/redteamPromptInjection.test.ts` (P1: a resume declined or without a dialog signs nothing). The panel half: `packages/claude-plugin/unit/module.spec.ts` ("rule I15, in the source": a **source scan**, not a run of the mod). | The dialogs of Claude Code, OpenCode 2.x and 1.19.6 (bug 63463); `claude plugin validate` listing no file read. |
| **I16** | The bridge, the MCP and our machines pay only a `payTo` that is a key admitted now for the expected role and the `agentWallet` of the machine's ERC-8004 identity. | `packages/sdk/src/payTo.ts` `checkPayTo`, then the payee binding (the `payTo` resolves to exactly the key verified on chain and sealed to: `PaymentExpectation.payee`, required), both in the payer hook (`packages/cli/src/payments.ts`) before any reservation or signature, used by the bridge (packs and per-call payments), `skill_run`, the fleet host (`enclave/fleet-host/src/host/gatewayAi.ts`) and the demo runner (`services/demo-runner/src/sealed.ts`); `enclave/skill-base/src/plan.ts` (`payTo.address !== gateway.address`), used by the skill machines and the data seller (`enclave/data-seller/src/summary.ts`). | Unit: `packages/sdk/test/payTo.test.ts` (7 tests); on the real payer: `packages/cli/test/payments.test.ts` ("I16: the payTo check", 4 tests); end to end: `packages/cli/test/skills.test.ts` ("I16: a payTo changed by one character…"), `enclave/fleet-host/test/gatewayAi.test.ts`, `enclave/data-seller/test/summary.test.ts`, `enclave/skill-base/test/plan.test.ts`. **New:** `packages/cli/test/invariants.test.ts` (through the bridge, with a gateway honest about its identity: a pack whose `payTo` is another admitted inference machine is refused by the wallet check itself, nothing signed). **H4 closed:** a machine that names another admitted machine's identity (and account) in the clear gets nothing signed, on every payment path: `invariants.test.ts` (the bridge's pack, `skill_run`), `payments.test.ts` (the payer: account id and EVM forms, a malformed payee refused, any letter case of the verified key accepted), `gatewayAi.test.ts`, `plan.test.ts`, `services/demo-runner/test/demoRunner.test.ts`; each turned red with the binding removed. | ERC-8004 `getAgentWallet` on the live proxy; the mirror node's `evm_address`. |
| **I17** (proposed) | A vault's `guardian` can only pause it. | `AgentVault.sol` `pause` (owner or guardian), every other function owner-only or agent-only; `enclave/fleet-host/recipes/sentinel.ts`. | `contracts/test/AgentVault.t.sol` (`test_I17_*`, 5 tests); `enclave/fleet-host/test/sentinel.test.ts` ("may call only pause (I17)"). **New:** `contracts/test/Invariants.t.sol` (`test_I17_theGuardianCanCallNothingButPause`: all 21 other non-view functions refused; a guardian that is the agent key cannot resume) and the tripwire `packages/cli/test/invariantsAbi.test.ts` (reads the ABI and the Solidity test's body: fails if a non-view function of `AgentVault` is not called as `vault.<name>(` between `vm.startPrank(sentinel)` and `vm.stopPrank()`, a new function or a removed call). **Fuzzing:** `contracts/test/invariant/AgentVault.invariants.t.sol` (`invariant_I17_theGuardianOnlyPauses`; mutation M2). | A live Sentinel pause. |
| **I18** (P2) | Above a token's soft limit, nothing runs without the owner's `approve` of that exact request, within its window. | `AgentVault.sol` `requestLarge`, `requestLargeSwap`, `approve`, `_useApprovalIfLarge`; `fleet_approve` (under I15). | `contracts/test/AgentVaultApproval.t.sol` (`test_I18_*`, 12 tests, and `VAULT2/4/6`); `enclave/fleet-host/test/e2e.test.ts` ("the green light on a threshold order"). **Fuzzing:** `contracts/test/invariant/AgentVault.invariants.t.sol` (`invariant_I18_anApprovalIsUsedOnceForItsExactTerms`; mutations M3, M14, M15). | A live approval. |

## Two checks around I6 and I7 (fleet hardening, December 4)

Not new invariants of the architecture, but checks the fleet now relies on, added by the red
team's goal 6 (branch `fix/harden-fleet`, journal
[`ai/journal/2026-12-04-hardfleet.md`](ai/journal/2026-12-04-hardfleet.md);
[`security-review.md`](security-review.md), goal 6, H1 and H3). The first comes **before** I6: the
host refuses to start a birth the vault's owner did not sign; I6 (the vault's own check of the
birth certificate) still decides on chain. The second narrows I7's swap rule: the vault holds a
price floor per route, whatever minimum the host sends.

| Check | The rule, in one sentence | Where it is enforced | Tests that prove it | Only a live network can prove |
|---|---|---|---|---|
| **Launch signature** (host gate, before I6) | The fleet host starts a launch only when the vault's owner account signed it with the key the mirror node shows for that account, for this host, unexpired (10 minutes at most), used once, from an owner on the allowlist when the host has one, within the owner's cap of live agents; then the vault's `owner()` must be that account. | `enclave/fleet-host/src/host/launchAuth.ts`, `src/host/fleetHost.ts` `launch()` (no-read checks, then `auth`, the owner key, the signature, then the counts and the one-use mark with no await between, then the chain reads); `src/boot.ts` (always required: no setting turns it off); the MCP signs: `packages/cli/src/mcp/fleet/launchAuth.ts` `signLaunch`, `ownerChain.ts` `ownerSigner`. The allowlist and the cap (`OWNER_ALLOWLIST`, `MAX_AGENTS_PER_OWNER`) are measured in the host's compose only: `enclave/deploy/src/compose.ts` `fleetHostCompose` refuses them encrypted or in `extraEnv`. | End to end: `enclave/fleet-host/test/hardenFleet.test.ts` ("goal 6 closed: authenticated launches", 16 tests: unsigned, another key, another host, expired, too long, bad signature, altered body, replay, a vault another account owns, a key list, the per-owner cap and its concurrent launches, slots and names at once, key rotation, the allowlist, the flood of unknown accounts); `enclave/fleet-host/test/boot.test.ts` (the booted host refuses an unsigned launch, 401); `enclave/fleet-host/test/e2e.test.ts` (the real MCP signs, the real host checks); `packages/cli/src/mcp/fleet/test/hardenFleet.test.ts` ("authenticated launches", 5 tests). The compose: `enclave/deploy/test/compose.test.ts` ("the fleet host's launch limits: measured, never encrypted"), `enclave/fleet-host/test/compose.test.ts`. | The mirror node's key of a real ECDSA owner account, and a launch signed by it reaching the admitted host (runbook step 7, a launch from the team's allowlisted account). |
| **Price floor** (vault, narrows I7) | A swap fills only when its minimum output is at least `amountIn × minRate / 1e18` of its route, a floor the owner sets at launch (half the pool's rate for the per-operation maximum, measured by `fleet_launch`) and can raise, never lower, while the agent runs. | `contracts/src/AgentVault.sol` `_checkSwap` (`minimum output too low`) and the route update (`route.minRate >= r.minRate`); `packages/cli/src/mcp/fleet/plan.ts` `routeFloor`, `withRouteFloors`; `tools.ts` `measureFloors` (again at launch, in the I15 dialog, a route that does not quote left out, none: no launch); the host follows it (`enclave/fleet-host/recipes/smartDcaPlus.ts`, `thresholdOrder.ts`: a turn under the floor sends no swap). | `contracts/test/AgentVaultFloor.t.sol` (4 tests: `test_floor_demoNumbersHeldByTheVault`, `test_floor_refusesAHackedHostsMinimumWhateverItSends`, `test_floor_aPoolMovedUnderItFillsNothing`, `test_floor_theOwnerCanRaiseItWhileTheAgentRunsNeverLowerIt`); `enclave/fleet-host/test/hardenFleet.test.ts` ("goal 6 closed: the price floor on chain", 4 tests, and "a pool quote at every turn"); `packages/cli/src/mcp/fleet/test/hardenFleet.test.ts` ("the price floor on chain", 6 tests). | The floor on a vault created on Hedera, and a SaucerSwap swap under it refused (`CONTRACT_REVERT_EXECUTED`). |

## Gaps found (all four closed on December 4)

Each gap had a test in the repository and a proposed fix in the journal ("Requests to the lead").
All four are fixed on the branch `fix/invariant-gaps` (journal
[`ai/journal/2026-12-04-gaps.md`](ai/journal/2026-12-04-gaps.md)); what each was is kept below,
with how it was closed.

- **H1 (I14, hardening; not exploitable today).** `checkDockerCompose` refuses the four dev-box
  marks of the spec, `ipc: host`, port 22 and the Docker socket, but for the gateway, the fleet
  host and the data seller it is a list of refusals, not an allowlist. It accepts `cap_add`
  (`SYS_ADMIN`, `ALL`), host `devices`, `security_opt: seccomp:unconfined`, a bind mount of the
  VM's `/`, `userns_mode: host` and `cgroup: host`: each gives a container root over the VM (its
  keys, its dstack socket). Today the compose that runs is the one we build and only its exact
  hash is allowed on chain, so the check is defense in depth. The skill machine's worker already
  had an allowlist (`skillComposeCheck.ts`). **Closed:** `checkDockerCompose` checks every service
  but the skill worker against an allowlist of keys (`MACHINE_SERVICE_KEYS`, what our builders
  write) and values (`security_opt` exactly `[no-new-privileges:true]`, `network_mode` absent or
  `none`, `privileged` absent or `false`, volumes only the dstack socket or named volumes, logs
  `json-file` or `local`), the top level only `services` and `volumes`, and outside a skill
  machine only empty named volumes, and `ports` only `"<n>:<n>"` strings without port 22. After
  review, the file must also read the same for Docker Compose and for our parser: an explicit tag
  on any node (Docker drops a node tagged `!reset`, so `security_opt: !reset [...]` ran without
  `no-new-privileges` and `network_mode: !reset none` put the skill worker on the default
  network), a `%YAML` or `%TAG` directive (YAML 1.1 reads `22:22` as a number), a `<<` merge key
  at any depth, any parser warning and a second document are refused. Tests:
  `enclave/deploy/test/composeHardening.test.ts`, `enclave/data-seller/test/composeHardening.test.ts`.
- **H2 (I2, hardening; not reachable with 0.11.1).** `createAciVerifier` refuses a transcript only
  when a line other than `id-6` failed. A verdict "not verified" with no failed line (the hardware
  root `id-1` skipped: "PARTIAL") would be accepted. `connectAci` 0.11.1 itself throws unless
  `id-1` to `id-4` pass, so this is not reachable today; the wrapper should not depend on it.
  **Closed:** the wrapper requires `id-1` to `id-4` to be an explicit `pass` whatever the verdict,
  and refuses any other failed line but `id-6` (`REQUIRED_ACI_CHECKS` in `provider.ts`). Tests:
  `enclave/gateway/test/aciVerifier.test.ts`.

- **H3 (I3, test flakiness).** In `enclave/skill-base/test/docker.test.ts`, the probes run by
  `docker exec -u 10001` right after `beforeAll` are killed (exit 137, or 128 when killed while
  starting), most likely by the supervisor's own boot clean-up (`supervise` → `sweepContainer` and
  `cleanWorker("before")`, which signal every process of the command's user). The test waits
  for the container to start, not for that clean-up to end. So the "no network" and "cannot
  write" assertions are not observed reliably. Not a breach of I3 (the sweep is the sandbox
  working). **Closed:** the supervisor prints `{"event":"supervisor.idle"}` once its boot
  clean-up is over (`onIdle` in `worker/supervisor.ts`), and `beforeAll` waits for that line in
  `docker logs` (every 200 ms, 30 s at most) before the first probe; 3 runs, 4 of 4 green each.
- **H4 (I16, a real gap; found by the review).** The payTo check takes the ERC-8004 identity from
  the machine's own `/attestation`, which nothing authenticates (`packages/cli/src/machine.ts`
  `verifyMachine`), and `checkPayTo` (`packages/sdk/src/payTo.ts`) only checks that `payTo` is
  admitted for the role and is the `agentWallet` of the identity the machine names. Nothing
  checks that `payTo` is the key the client verified and sealed to. So an admitted machine (or
  whoever answers its clear routes) that names another admitted machine's identity gets the
  payment sent to that other machine. The spec requires the machine's own identity, whose
  `agentWallet` is the machine's own key (ARCHITECTURE.md F1: "its `agentWallet` is its account,
  so its `payTo`"; F2 and F4: the `agentWallet` of the gateway's, the skill machine's, identity).
  Proof, before the fix:
  `packages/cli/test/invariants.test.ts`, 2 `it.fails` (the bridge's credit pack: signed, 0.15
  USDC counted, served; `skill_run`: signed and served). The same path exists in
  `enclave/fleet-host/src/host/gatewayAi.ts`, `services/demo-runner/src/sealed.ts` (both through
  the cli payer) and `enclave/skill-base/src/plan.ts` (the skill machines' and the data seller's
  purchases from the gateway). **Closed:** `PaymentExpectation` has a required `payee` (the
  verified machine's address, `VerifiedMachine.address`, read on chain), and the payer refuses
  with `pay-to-refused` when the address `checkPayTo` resolved differs from it (or the payee is
  not an EVM address); every caller passes it (the bridge's packs and per-call payments,
  `skill_run`, the fleet host's AI decider, the demo runner). `plan.ts` already compared the
  payTo with the gateway's sealed key; it now has its own test.

## Stateful fuzzing: the mutations that prove the suites can fail

Each mutation was applied to `contracts/src/`, the suites run with the CI profile, and the file
restored. M1 to M17: journal [`ai/journal/2026-12-04-fuzzsol.md`](ai/journal/2026-12-04-fuzzsol.md);
R1 to R6 (the retirement of `ReceiptVotes`) and M12 again after the review that showed the votes
fuzzing no longer reached it: journal
[`ai/journal/2026-12-04-retire.md`](ai/journal/2026-12-04-retire.md). Every one turned a CI suite red
(R6 a unit test only).

| # | Mutation | Caught by |
|---|---|---|
| M1 | `_spend` without the daily cap check | I7 `neverOverTheDailyCapInAnyRolling24h` |
| M2 | the guardian may `unpause` | I17 `theGuardianOnlyPauses` |
| M3 | an approval is not marked used | I18 `anApprovalIsUsedOnceForItsExactTerms` |
| M4 | `_onlyActiveAgent` without the kill check | I8 `nothingSpentAfterKill` |
| M5 | `pay` without the recipient check | I7 `onlyAllowedRecipientsAndRoutes` |
| M6 | a zero swap minimum accepted | I7 `onlyAllowedRecipientsAndRoutes` |
| M7 | `_record` without `quoteUsed` | `aQuoteAdmitsAtMostOnce`, `anAdmissionNeverReplacesALaterOne` |
| M8 | anyone can `revoke` | `onlyThePlatformTheKeyOrItsOperatorRevoke` |
| M9 | an older admission replaces a newer one | `anAdmissionNeverReplacesALaterOne` |
| M10 | `isAdmittedIgnoringExpiry` ignores the disallow epochs | `isAdmittedFollowsRevocationsAndDisallows` |
| M11 | `totalWeight += 1` instead of the amount | I10 `aVoteWeighsTheReceiptAmount` |
| M12 | `isUsed` ignores the previous deployment | I10 `oncePerDeploymentAndNeverOnANewerOne`, `aReceiptVotesAtMostOnceAcrossDeployments` and the votes reach test (rerun on December 4 after the move was modelled in the handler); unit `REST4`, `test_I10_retirementKeepsTheVotesAndTheReads`, `test_I10_aNewDeploymentIsClosedUntilThePreviousIsRetiredToIt` |
| M13 | a revoked machine's receipt counts | I10 `onlyAdmittedMachinesReceiptsCount` |
| M14 | `approve` without "replaced by a newer one" | I18 `anApprovalIsUsedOnceForItsExactTerms` |
| M15 | `_swapTerms` without `amountOutMin` | I18 `anApprovalIsUsedOnceForItsExactTerms` |
| M16 | `swap` without "router did not take the exact amount" | `noCustody` |
| M17 | `registerAgent` accepts a host whose admission ran out | I6 `onlyTheCurrentAgentSpends` |
| R1 | `retire` without the deployer check | I10 `onlyTheDeployerRetiresOnceToItsSuccessor`, `aReceiptVotesAtMostOnceAcrossDeployments` and the votes reach test; unit `test_retire_onlyTheDeployer`, `test_retire_aStrangersSuccessorCannotBlockTheNewest`; `test_deployPlatform_refusesAPreviousItCannotRetire` |
| R2 | `retire` callable twice | I10 `onlyTheDeployerRetiresOnceToItsSuccessor` and the reach test; unit `test_retire_onlyOnce` |
| R3 | `retire` without "the successor names this one" | I10 `onlyTheDeployerRetiresOnceToItsSuccessor` and the reach test (the deployer now tries the open one to a wrong successor); unit `test_retire_onlyToASuccessorThatNamesThisOne` |
| R4 | `vote` without the "retired" check | I10 `aReceiptVotesAtMostOnceAcrossDeployments` and the reach test; unit `test_I10_anOlderDeploymentRefusesAReceiptThatVotedOnANewerOne`, `test_I10_aNewDeploymentIsClosedUntilThePreviousIsRetiredToIt` |
| R5 | `vote` without "not open until the previous one is retired to it" | I10 `aReceiptVotesAtMostOnceAcrossDeployments` and the reach test; unit `test_I10_aNewDeploymentIsClosedUntilThePreviousIsRetiredToIt`, `test_retire_aStrangersSuccessorCannotBlockTheNewest` |
| R6 | the constructor accepts a `previous` already retired | unit `test_REST4_aPreviousThatCannotAnswerIsRefusedAtDeployment` only (the handler's squatters name the open deployment) |

## What the invariants rely on (said, not hidden)

- **I1 has a 10-minute window.** The bridge reuses a verified gateway for 10 minutes
  (`REVERIFY_MS`): an admission revoked meanwhile is still used until then
  (`packages/cli/test/bridge.test.ts`, "re-checks the admission after 10 minutes"). `skill_run`
  checks at every call.
- **I11's daily count trusts the admitted machine about settlement.** When a machine answers an
  error without a settlement header, the payer gives the reservation back
  (`packages/cli/test/skills.test.ts`, "gives the payment back to today's caps when the skill fails
  without settling"). A machine that settled and hid it could exceed the day's cap; I1 and the
  attested kit (which settles only after a successful run, `enclave/kit/test/machine.test.ts`) are
  what exclude it.
- **I10 trusts the machine for the amount.** `ReceiptVotes` checks the signer, not a payment on
  chain: "a receipt without payment does not vote" holds because the kit signs a receipt only
  after settlement (`enclave/kit/test/machine.test.ts`, "returns a 402 and neither the result nor
  a receipt when the settlement fails").
- **I10 across deployments relies on the deploy script.** A deployment refuses votes only once
  its deployer has called `retire`, and its successor takes none before that; `DeployPlatform.s.sol`
  retires it in the transaction right after the new deployment (between the two, only the old one
  takes votes), and stops before broadcasting if the platform key did not deploy the previous
  one. A redeploy also makes a new `EnclaveRegistry`: a receipt not voted yet whose machine is not
  admitted again there can no longer vote. Anyone can deploy a `ReceiptVotes` that names ours as `previous`; it cannot retire ours and
  is not ours (the API reads only the deployments we list).
- **I15's panel half is a source scan.** `module.spec.ts` greps the mod's sources for file, process
  and settings APIs; the mod is not run under the real host by the unit tests.
- **I3's real proof is opt-in locally.** The container test needs Docker and
  `SKILL_BASE_DOCKER_TESTS=1`; CI's "sealed worker isolation (Docker)" job runs it on every pull
  request since PR #46 (its two probes were flaky before H3 was closed).
- **I7 and I8 run on an ERC-20 stand-in for HTS in the unit tests.** HIP-336 allowances were real on
  the local network runs ([`rehearsal.md`](rehearsal.md)) and on testnet, where `dca-5`'s swaps and
  top-ups draw on them; only the network's own refusal after a zero allowance is not shown yet:
  `dca-1`'s allowances were set to 0 after its kill, and the host's next swap was not tried.

## Checklist for testnet (what only a live run proves)

On testnet (December 4 and 5), parts of it ran: item 1 without its revocation half (the gateway
admitted, then a credit pack and five sealed calls through the bridge); item 3 by the sealed
`trapped-demo` run's own report ("network unreachable (name not resolved)", 0 bytes out), with no
separate route check; item 4 with five calls on one pack, not ten (one purchase, five lines on the
gateway's ledger); item 5 on `dca-1`, the vault's refusal on HashScan and the stop with allowances
at 0, without the host's next swap. Items 2, 6, 7 and 8 have no recorded run
([`status.md`](status.md#what-is-still-open), item 8).

1. Admit the gateway, then call the bridge: one `GET /attestation`, then sealed traffic; revoke it
   and see the bridge refuse within 10 minutes (I1).
2. Break the provider check (a wrong accepted compose hash): `/model-attestation` 503, no upstream
   call in the gateway's cost meter (I2).
3. From the skill machine's worker on the CVM: no route, no DNS (I3).
4. Ten requests on one pack: one purchase on HashScan, ten lines on `ledger-<gateway>` (I9).
5. `fleet_stop` with `zeroAllowances`, then the host's next swap: refused by HTS (I8); the
   `fleet_test_vault` refusal on HashScan (I7).
6. A 402 with a `payTo` of another account: nothing signed, no transaction (I16).
7. `nmap -p 22` on each CVM; the RTMRs and compose hash on chain equal the built ones (I14).
8. Each host's dialog (Claude Code, OpenCode 2.x, 1.19.6): accept without the field → nothing
   signed (I15).
