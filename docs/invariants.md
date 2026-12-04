# The 18 security invariants: where they are enforced, what proves them

Audit of `docs/specs/plans/ARCHITECTURE.md` § 4 (I1 to I18) against the code on `main` at `a349f2f`
(December 4, 2026). One row per invariant: the rule in one sentence, where the code enforces it,
the tests that prove it (file paths; every test named here was run and is green, or is an
`it.fails` that documents a gap, or is the opt-in Docker test of I3, see H3), and what only a live
network can prove. Journal of this audit:
[`ai/journal/2026-12-04-invariants.md`](ai/journal/2026-12-04-invariants.md).

## Method

1. Read § 4 and the flows F1 to F10 of the architecture; state each invariant in one sentence.
2. Find the code on the path a real call takes (not a helper beside it): the bridge runtime
   (`createBridgeRuntime`), the MCP server (`createMcpServer` with a real MCP client in memory),
   the enclave kit's machine, the gateway's front door, the contracts.
3. Run the existing tests (all green at the start, `main` at `ae31fd7`: 1,737 TypeScript tests in
   21 packages, 12 skipped because opt-in or live; 214 Foundry tests)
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
| **I1** | The bridge and the MCP send no content to a machine whose key is not admitted now on Hedera for the expected role; the HPKE key used is the one on chain. | `packages/cli/src/machine.ts` `verifyMachine` (called by `bridge/gateway.ts` `ensureVerified`, `mcp/skills.ts` `skillRun`, `mcp/fleet/hostClient.ts`); the machines' own purchases: `enclave/fleet-host/src/host/gatewayAi.ts`, `enclave/skill-base/src/chain.ts`, `enclave/data-seller/src/runtime.ts`, `services/demo-runner/src/sealed.ts`. | End to end: `packages/cli/test/bridge.test.ts` ("I1: a gateway that is not admitted gets nothing", 4 tests); `packages/cli/test/skills.test.ts` ("I1: a skill machine that is not admitted gets nothing"); `enclave/fleet-host/test/gatewayAi.test.ts` ("I1: a gateway not admitted now…"). **New:** `packages/cli/test/invariants.test.ts` (the HPKE key comes from the chain even when `/attestation` names another key; a key admitted for another role, for the bridge and for `skill_run`; a relay that says "admitted" with an expired admission). | The real `EnclaveRegistry.isAdmitted` / `admissionOf` through Hashio; an admitted gateway answering. |
| **I2** | The gateway forwards nothing to the model provider unless the provider's GPU attestation verified and has not expired. | `enclave/gateway/src/provider.ts` `ProviderGuard.ensure` (every paid route, `/v1/credits` and `/model-attestation` in `gateway.ts`), `createAciVerifier` (`@phala/aci-verifier` 0.11.1); the bridge re-checks the signed `/model-attestation` (`machine.ts` `verifyModelAttestation`). | End to end: `enclave/gateway/test/gateway.test.ts` ("I2: no verified provider, nothing forwarded", 3 tests, fake verifier); `packages/cli/test/bridge.test.ts` ("refuses when the GPU link is not verified"). **New:** `enclave/gateway/test/aciVerifier.test.ts` (the real wrapper, library mocked: what it asks for, every failure is "not verified", a failed refresh reconnects; 1 `it.fails`, gap H2). | RedPill's live ACI report, Intel and NVIDIA roots, the TLS pin; an expired attestation in real time. |
| **I3** | The creator's code runs without any network and sees only `/in` and `/out`. | `enclave/skill-base/src/compose.ts` (worker `network_mode: none`, tmpfs volumes), `enclave/deploy/src/skillComposeCheck.ts` (an allowlist of the worker's settings), `enclave/skill-base/worker/supervisor.ts`. | Static: `enclave/skill-base/test/compose.test.ts` ("the skill machine compose (I3, I13, I14)"), `enclave/deploy/test/compose.test.ts` ("refuses a skill whose worker has a network"). Real containers, **opt-in**: `enclave/skill-base/test/docker.test.ts` (`SKILL_BASE_DOCKER_TESTS=1`, Docker; not run by CI). Run 3 times for this audit: "runs the trapped skill sealed: … 0 bytes reach the attacker" and "a hostile command can neither forge its report nor carry one call's inputs" passed every time; the two `docker exec` probes (no network; cannot write `/in`, `/ctl`) failed 5 times out of 6 with exit 137/128, most likely a race with the supervisor's boot sweep, not a breach (gap H3). The no-network probe, run by hand with the worker's settings, printed `{"names":["lo"],"dns":false,"fetch":false}` (journal). | The same on the TDX VM at Phala (`curl` from the worker fails; reading the gate's `/etc/hostname` fails). |
| **I4** | The installed `SKILL.md` is generated by us; no creator text reaches the local agent except the filtered summary. | `packages/cli/src/mcp/skillMd.ts` `generateSkillMd`, `mcp/neutralNames.ts` (names of ours), `mcp/skills.ts` (`skill_add`, `skill_search`); `packages/sdk/src/textFilter.ts`, `contracts/skillManifest.ts` (strict schema); `services/verifier/src/verify.ts`. | End to end: `packages/cli/test/skills.test.ts` ("skill_add (I5, I4)", 8 tests on I4); unit: `packages/sdk/test/textFilter.test.ts`, `skillNames.test.ts`; `services/verifier/test/verify.test.ts` (2 tests). **New:** `packages/cli/test/invariants.test.ts` (the image reference, the creator's address, the tool, input and output names never appear in the written `SKILL.md`). | None beyond the tests; whether Claude Code or OpenCode obey the text is outside our control. |
| **I5** | A skill installs, and runs, only if its manifest's keccak256 equals the hash in `SkillRegistry`. | `packages/cli/src/mcp/skills.ts` `skillAdd` (hash of the served bytes) and `skillRun` (hash of the installed bytes, against the chain and the install record); the gate: `enclave/skill-base/src/gate.ts`. | End to end: `packages/cli/test/skills.test.ts` ("refuses a manifest changed by one byte (I5)"); `enclave/skill-base/test/gate.test.ts` ("does not serve … whose manifest differs on chain (I5)"). **New:** `packages/cli/test/invariants.test.ts` (an installed manifest edited on disk afterwards, and a skill revoked after its install: `skill_run` contacts no machine and signs nothing). | The store and `SkillRegistry` live. |
| **I6** | The vault accepts an agent key only with a birth certificate signed by a key admitted for `fleet-host` that cites this vault (its owner and rules too). | `contracts/src/AgentVault.sol` `registerAgent`, `_onlyActiveAgent`; `packages/sdk/src/birthCertificate.ts`. | `contracts/test/AgentVault.t.sol` (`test_I6_*`, 10 tests: non-admitted signer, other role, expired host, other vault, other owner or rules, tampered, only the owner, unborn key, revoked host); `packages/sdk/test/birthCertificate.test.ts`; `enclave/fleet-host/test/e2e.test.ts` (launch in seven steps). | `registerAgent` on Hedera with a certificate from the admitted fleet host (EIP-712 with chain id 296). |
| **I7** | For each token, the vault refuses a spend over the 24 h cap, over the per-operation maximum, to a recipient not allowed, at or after the end date, while paused or after kill. | `AgentVault.sol` `_spend`, `pay`, `topUp`, `swap` (`_checkSwap`), `_onlyActiveAgent`. | `contracts/test/AgentVault.t.sol` (`test_I7_*`: the 5 cases × 2 tokens, the token outside the rules, one token's cap not blocking the other; `testFuzz_I7_rollingWindowNeverExceedsTheCap`); `AgentVaultSwap.t.sol`. | HTS tokens through HIP-336 allowances (the tests use an ERC-20 stand-in, `MockHtsToken`); the demo refusal `CONTRACT_REVERT_EXECUTED` on HashScan. |
| **I8** | The owner can always stop the agent and cut its budget without the enclave: `kill`, and allowances at 0. | `AgentVault.sol` `kill`, `pause` (no registry call); `packages/cli/src/mcp/fleet/tools.ts` `fleet_stop` (`zeroAllowances`). | `contracts/test/AgentVault.t.sol` (`test_I8_killWorksWithoutTheEnclaveOrTheRegistry`, `test_I8_allowancesAtZeroStopEveryTransferFrom`, `test_I8_allowanceSmallerThanTheCapStillBounds`); `packages/cli/src/mcp/fleet/test/tools.test.ts` ("stop kills the vault and, when asked, sets both allowances to 0"). **New:** `contracts/test/Invariants.t.sol` (`test_I8_theOwnerKillsAfterTheGuardianPaused`). | That HTS refuses `transferFrom` at the network level once the allowance is 0 (only a live `AccountAllowanceApproveTransaction` shows it). |
| **I9** | Each payment and each served request gives a signed receipt, and each receipt is one line (its hash) of the machine's `ledger-<agent>` HCS topic. | `enclave/kit/src/receipts.ts`, `ledger.ts`, `machine.ts`; `packages/sdk/src/ledger.ts`. | End to end: `enclave/gateway/test/gateway.test.ts` ("I9: 10 requests on one pack": 1 purchase, 10 signed receipts, 10 ledger lines with the receipts' hashes); `enclave/kit/test/machine.test.ts` ("…a receipt and a ledger line (I9)"); `enclave/skill-base/test/gate.test.ts` (round trip with receipt, revenue and split lines); unit `packages/sdk/test/ledger.test.ts`. | The 10 lines on the mirror node and the one purchase on HashScan. |
| **I10** | A receipt votes once, and only for its payer. | `contracts/src/ReceiptVotes.sol` `vote`, `_useReceipt` (used set keyed by the EIP-712 digest; OpenZeppelin's `tryRecover` refuses high-s and 64-byte forms). | `contracts/test/ReceiptVotes.t.sol` (`test_I10_sameReceiptTwiceRefused`, `test_I10_otherCallerRefused`, `REST4` across redeployments, `REST5`). **New:** `contracts/test/Invariants.t.sol` (`ReceiptOnceTest`: the malleated `(r, n−s, v^1)` form and the EIP-2098 form of a used receipt's signature are refused; a raised amount breaks the signature). | A live vote. |
| **I11** | The init wallet pays at most 0.20 USDC per call (a pack included) and 1 USDC per UTC day, across the bridge and the MCP, and the `fleet_*` tools never sign with it. | `packages/sdk/src/caps.ts` `decideSpend`; `packages/cli/src/spend.ts` (file lock shared by both processes); `payments.ts` (hook before signing); `mcp/fleet/files.ts`, `ownerChain.ts` (owner wallet only). | Unit on the real payer: `packages/cli/test/payments.test.ts` ("I11: the init wallet's caps", 6 tests); `packages/cli/test/fileLock.test.ts`; `packages/cli/src/mcp/fleet/test/tools.test.ts` ("never signs with the init wallet…"); `packages/cli/test/wallets.test.ts`. **New:** `packages/cli/test/invariants.test.ts` (through the bridge: a 2 USDC pack is not signed; 1 USDC reserved by the other process stops the bridge's next pack). | A real x402 settlement through Blocky402. |
| **I12** | The demo credit is limited per device and per IP, the online demo cannot be drained, and every served address is recorded and never counted as external revenue. | `services/faucet/src/app.ts`, `store.ts`, `clientKey.ts`; `services/demo-runner/src/budget.ts`, `app.ts`; `services/api/src/classify.ts`, `faucetServed.ts`. | `services/faucet/test/faucet.test.ts` ("I12: three fast requests give one grant", per IP / address / device, IPv6 /64, global cap, restart); `services/demo-runner/test/demoRunner.test.ts` (2 USDC total across restarts, 3 clicks give 1 run); `services/api/test/classify.test.ts`, `faucetServed.test.ts`, `guardianTakeover.test.ts`. | The faucet behind the real proxy (`X-Forwarded-For`); the classification on real mirror data. |
| **I13** | The image admitted for `skill:<id>` is the one the verifier built from source. | `contracts/src/SkillRegistry.sol` `setStatus` (measured = published, or no `verified`/`flagged`); `EnclaveRegistry.sol` `allowImage` (skill roles need an image the skill registry approves); `services/verifier/src/verify.ts`, `onchain.ts`. | `contracts/test/SkillRegistry.t.sol` (`test_I13_*`, 3 tests); `contracts/test/EnclaveRegistry.t.sol` (`test_I13_allowImage_*`, 2 tests); `contracts/test/SkillAdmission.t.sol` (`REST1`); `services/verifier/test/verify.test.ts` ("I13: the image admitted is the one built here"), `i13.test.ts`; `enclave/deploy/test/admission.test.ts` (the skill machine's admission). | A reproducible build by the verifier, `setStatus` and `allowImage` on chain. |
| **I14** | No admitted machine offers SSH: only dstack 0.6.6 production images and the exact hash of the compose we built are allowed, with no dev-box mark and private logs and sysinfo. | `contracts/src/EnclaveRegistry.sol` `allowOs`, `allowImage`, `admit`, `admitAttested`; `enclave/deploy/src/compose.ts`, `composeCheck.ts`, `phala.ts`, `admission.ts`. | `contracts/test/EnclaveRegistry.t.sol` (`test_I14_*`, 4 tests: dev system image refused by `allowImage` and `admit`, dev-box compose refused, image on a disallowed system image); `enclave/deploy/test/compose.test.ts` ("I14: the compose we build", "a compose that is never allowed"), `phala.test.ts` (dstack 0.6.6 pinned, `--dev-os` refused), `admission.test.ts`. **New:** `enclave/deploy/test/composeHardening.test.ts` and `enclave/data-seller/test/composeHardening.test.ts` (control: the four marks are refused on the gateway, the fleet host and the data seller; 21 `it.fails`, one per machine and setting, gap H1). | A real Phala deploy: measured RTMRs, DCAP on Hedera (route A gas), no port 22 reachable on the CVM. |
| **I15** | The panel reads no key and signs nothing; every fleet spend (launch, top-up, test of the vault, green light) goes through the MCP's dialog with a mandatory field, and a host that cannot show it gets a refusal. | `packages/cli/src/mcp/confirm.ts` `createConfirmer`; `mcp/fleet/tools.ts` `confirmSpend`; `packages/claude-plugin/hooks/*` (calls the MCP with ids only). | End to end: `packages/cli/test/mcpFleetConfirm.test.ts` (real server and client: declined, cancelled, accepted without the field, wrong budget, no dialog → nothing signed); `packages/cli/test/confirm.test.ts` (8 tests); `packages/cli/src/mcp/fleet/test/tools.test.ts` ("I15: every spending tool refuses…", the four tools); `enclave/fleet-host/test/e2e.test.ts` (green light under I15). The panel half: `packages/claude-plugin/unit/module.spec.ts` ("rule I15, in the source": a **source scan**, not a run of the mod). | The dialogs of Claude Code, OpenCode 2.x and 1.19.6 (bug 63463); `claude plugin validate` listing no file read. |
| **I16** | The bridge, the MCP and our machines pay only a `payTo` that is a key admitted now for the expected role and the `agentWallet` of the machine's ERC-8004 identity. | `packages/sdk/src/payTo.ts` `checkPayTo`, called in the payer hook (`packages/cli/src/payments.ts`) before any reservation or signature; `enclave/fleet-host/src/host/gatewayAi.ts`; `enclave/data-seller/src/summary.ts`; `enclave/skill-base/src/plan.ts`. | Unit: `packages/sdk/test/payTo.test.ts` (7 tests); on the real payer: `packages/cli/test/payments.test.ts` ("I16: the payTo check", 4 tests); end to end: `packages/cli/test/skills.test.ts` ("I16: a payTo changed by one character…"), `enclave/fleet-host/test/gatewayAi.test.ts`, `enclave/data-seller/test/summary.test.ts`, `enclave/skill-base/test/plan.test.ts`. **New:** `packages/cli/test/invariants.test.ts` (through the bridge, with a gateway honest about its identity: a pack whose `payTo` is another admitted inference machine is refused by the wallet check itself, nothing signed). **Not proven: gap H4.** The ERC-8004 identity checked comes from the machine's own `/attestation`, and nothing binds the `payTo` to the key that was verified and sealed to: a machine that names another admitted machine's identity gets the payment sent to that machine (`invariants.test.ts`, 2 `it.fails`: the bridge's pack and `skill_run`). | ERC-8004 `getAgentWallet` on the live proxy; the mirror node's `evm_address`. |
| **I17** (proposed) | A vault's `guardian` can only pause it. | `AgentVault.sol` `pause` (owner or guardian), every other function owner-only or agent-only; `enclave/fleet-host/recipes/sentinel.ts`. | `contracts/test/AgentVault.t.sol` (`test_I17_*`, 5 tests); `enclave/fleet-host/test/sentinel.test.ts` ("may call only pause (I17)"). **New:** `contracts/test/Invariants.t.sol` (`test_I17_theGuardianCanCallNothingButPause`: all 21 other non-view functions refused; a guardian that is the agent key cannot resume) and the tripwire `packages/cli/test/invariantsAbi.test.ts` (reads the ABI and the Solidity test's body: fails if a non-view function of `AgentVault` is not called as `vault.<name>(` between `vm.startPrank(sentinel)` and `vm.stopPrank()`, a new function or a removed call). | A live Sentinel pause. |
| **I18** (P2) | Above a token's soft limit, nothing runs without the owner's `approve` of that exact request, within its window. | `AgentVault.sol` `requestLarge`, `requestLargeSwap`, `approve`, `_useApprovalIfLarge`; `fleet_approve` (under I15). | `contracts/test/AgentVaultApproval.t.sol` (`test_I18_*`, 12 tests, and `VAULT2/4/6`); `enclave/fleet-host/test/e2e.test.ts` ("the green light on a threshold order"). | A live approval. |

## Gaps found

Each gap has a test in the repository and a proposed fix in the journal ("Requests to the lead").

- **H1 (I14, hardening; not exploitable today).** `checkDockerCompose` refuses the four dev-box
  marks of the spec, `ipc: host`, port 22 and the Docker socket, but for the gateway, the fleet
  host and the data seller it is a list of refusals, not an allowlist. It accepts `cap_add`
  (`SYS_ADMIN`, `ALL`), host `devices`, `security_opt: seccomp:unconfined`, a bind mount of the
  VM's `/`, `userns_mode: host` and `cgroup: host`: each gives a container root over the VM (its
  keys, its dstack socket). Today the compose that runs is the one we build and only its exact
  hash is allowed on chain, so the check is defense in depth. Proof:
  `enclave/deploy/test/composeHardening.test.ts` (gateway and fleet host) and
  `enclave/data-seller/test/composeHardening.test.ts` (data seller): 21 `it.fails`, one per
  machine and setting, so a fix turns exactly its own cases red. The skill machine's worker and
  gate already have an allowlist (`skillComposeCheck.ts`).
- **H2 (I2, hardening; not reachable with 0.11.1).** `createAciVerifier` refuses a transcript only
  when a line other than `id-6` failed. A verdict "not verified" with no failed line (the hardware
  root `id-1` skipped: "PARTIAL") would be accepted. `connectAci` 0.11.1 itself throws unless
  `id-1` to `id-4` pass, so this is not reachable today; the wrapper should not depend on it.
  Proof: `enclave/gateway/test/aciVerifier.test.ts` (1 `it.fails`).

- **H3 (I3, test flakiness).** In `enclave/skill-base/test/docker.test.ts`, the probes run by
  `docker exec -u 10001` right after `beforeAll` are killed (exit 137, or 128 when killed while
  starting), most likely by the supervisor's own boot clean-up (`supervise` → `sweepContainer` and
  `cleanWorker("before")`, which signal every process of the command's user). The test waits
  for the container to start, not for that clean-up to end. So the "no network" and "cannot
  write" assertions are not observed reliably. Not a breach of I3 (the sweep is the sandbox
  working); the test needs to wait (fix in the journal).
- **H4 (I16, a real gap; found by the review).** The payTo check takes the ERC-8004 identity from
  the machine's own `/attestation`, which nothing authenticates (`packages/cli/src/machine.ts`
  `verifyMachine`), and `checkPayTo` (`packages/sdk/src/payTo.ts`) only checks that `payTo` is
  admitted for the role and is the `agentWallet` of the identity the machine names. Nothing
  checks that `payTo` is the key the client verified and sealed to. So an admitted machine (or
  whoever answers its clear routes) that names another admitted machine's identity gets the
  payment sent to that other machine. The spec requires the machine's own identity, whose
  `agentWallet` is the machine's own key (ARCHITECTURE.md F1: "its `agentWallet` is its account,
  so its `payTo`"; F2 and F4: the `agentWallet` of the gateway's, the skill machine's, identity).
  Proof:
  `packages/cli/test/invariants.test.ts`, 2 `it.fails` (the bridge's credit pack: signed, 0.15
  USDC counted, served; `skill_run`: signed and served). The same path exists in
  `enclave/fleet-host/src/host/gatewayAi.ts`, `services/demo-runner/src/sealed.ts` (both through
  the cli payer) and `enclave/skill-base/src/plan.ts` (the skill machines' and the data seller's
  purchases from the gateway). Fix in the journal ("Review"); checked by hand on the cli payer:
  with the payee bound, both `it.fails` turn red and the other 229 cli tests stay green.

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
- **I15's panel half is a source scan.** `module.spec.ts` greps the mod's sources for file, process
  and settings APIs; the mod is not run under the real host by the unit tests.
- **I3's real proof is opt-in.** The container test needs Docker and `SKILL_BASE_DOCKER_TESTS=1`;
  CI does not run it, and two of its four tests are flaky (H3).
- **I7 and I8 run on an ERC-20 stand-in for HTS.** HIP-336 allowances and their network-level
  refusal are only shown on testnet.

## Checklist for testnet (what only a live run proves)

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
