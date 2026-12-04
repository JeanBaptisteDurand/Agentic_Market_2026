# Mutation testing: can the tests that guard our invariants fail?

Several times on December 4 a reviewer found a test that could not fail: the sealed Docker test,
a rehearsal step recorded as passed whatever happened, a plan test that checked only a constant.
This report measures that systematically on the guards that matter most. A **mutant** is one small
change to a guard: a check removed or inverted, a comparison loosened by one, a constant changed,
a binding dropped (a signature, a hash, an owner). A mutant **survives** when every test of its
package still passes: then a test is missing, or the change cannot alter behavior (an
**equivalent** mutant, listed below with the reason).

Lane `mutation`, branch `test/mutation`, December 4, 2026; journal
[`ai/journal/2026-12-04-mutation.md`](ai/journal/2026-12-04-mutation.md). The tool and the full
tables are in [`ops/mutation/`](../ops/mutation/README.md).

## The result

| | Mutants | Guards | Killed | Survived | Equivalent | Score |
|---|---|---|---|---|---|---|
| **Before** (the tests on `main` at `5b6ce65`) | 198 | 59 | 157 | 41 | (not yet sorted) | **79.3 %** (157 / 198; 81.3 % without the 5 found equivalent since) |
| **After** (with the 39 new tests, `main` at `49a4d76` merged) | 213 | 63 | 208 | 0 | 5 | **100 %** (208 / 208) |

The score is killed / (mutants − equivalent). Every one of the 41 survivors was either killed by a
new test (36) or shown equivalent (5). **A kill is credited to a new test only when that test file,
run alone with the mutant applied, fails on a test that carries the mutant's id** (the runner checks
it, see [`ops/mutation/README.md`](../ops/mutation/README.md)): all 36 pass that check. The after
run is a full run of the 198 first mutants, one at a time, on the branch with `main` merged; then,
after the review, the 36 credited mutants and the 15 added ones (M199 to M213: the bridge's token
and port proof, the registry's admission checks, the vault's kill) were run again with that check:
51 killed, none miscredited. **No survivor revealed a bug in the product**: each was a case the
tests did not look at, never a check that was wrong. No product file was changed by this lane.

The 15 mutants added after the review were all killed by the tests already on `main`. Two of them
(M204, the system image of route A; M209, a signed admission used twice) are killed on the refusal's
reason only: with the check removed, the next check refuses the same call (the image allowlist; the
quote used once), so they show defense in depth, counted as killed like M076, M110 and M191.

The 39 new tests: 36 each kill one survivor and carry its id in their name; three more go with them
(a role check that the P2 tests already covered, M007; altered bytes of a charged message refused;
and a control that the worker compose we build passes the worker's own allowlist).

By package:

| Package | Mutants | Killed before | Killed after | Equivalent |
|---|---|---|---|---|
| `packages/cli` | 46 (4 added) | 28 | 44 | 2 |
| `packages/sdk` | 31 | 28 | 30 | 1 |
| `enclave/kit` | 24 | 17 | 24 | 0 |
| `enclave/gateway` | 13 | 8 | 13 | 0 |
| `enclave/skill-base` | 17 | 14 | 16 | 1 |
| `enclave/deploy` | 19 | 15 | 19 | 0 |
| `enclave/fleet-host` | 15 | 14 | 15 | 0 |
| `services/api` | 14 | 13 | 14 | 0 |
| `services/verifier` | 5 | 3 | 4 | 1 |
| `services/faucet` | 5 | 5 | 5 | 0 |
| `services/demo-runner` | 2 | 2 | 2 | 0 |
| `contracts` | 22 (11 added) | 10 | 22 | 0 |

## Method

1. **The guards** (63, table below) come from [`invariants.md`](invariants.md) (I1 to I18, and the
   two checks around I6 and I7: the launch signature and the price floor),
   [`security-review.md`](security-review.md) and [`security-review-2.md`](security-review-2.md)
   (the code of each fix): the bridge (admission before sending, the HPKE key from the chain, the
   payTo binding, the caps, the shared spending file), the MCP (`skill_add` and `skill_run`'s
   hashes, the dialog's mandatory field, `fleet_*`'s confirmations, the floor, `fleet_stop`), the
   sdk (the caps rule, `checkPayTo`, the text filters of I4, the birth certificate, the receipt),
   the enclave kit (x402 replay and matching, settlement, the payment window, no charge on an
   error, the caller gone, the answer cache, per-payer slots), the gateway (the provider's GPU
   attestation, credit tokens, the provider budget), the skill base (the split, the credit book,
   the gate's window check, the worker's compose), the deploy checks (the worker's allowlist, the
   machine services' allowlist, the app-compose), the fleet host (the launch signature, per-owner
   limits, the vault's owner), the indexer (the settlement audit, the revenue classes, the faucet
   taint), the verifier (I13's fingerprints), the faucet and the demo runner (I12), and the
   contracts (the vault's caps, pause, end date and floor, the birth certificate, the registry's
   expiry, the votes; after the review: the bridge's local token and port proof, the registry's
   admission checks on both routes, the vault's kill).
2. **The mutants** (213) are written by hand in [`ops/mutation/mutants.ts`](../ops/mutation/mutants.ts):
   for each, the file, the exact text to change (it must occur exactly once), the replacement,
   and what the change means. Each is valid code, so that a kill is a failing test, never a
   syntax or compile error (the runner records such an outcome as `error`, none occurred).
3. **The runner** ([`ops/mutation/run.ts`](../ops/mutation/run.ts)) runs, once per suite, the
   unmutated tests (a red suite stops everything); then for each mutant: writes it, runs **all
   the tests of that package** with the package's own `test` script (or, for a contract,
   `forge test` without the stateful fuzzing suites, which have their own mutation table in
   [`invariants.md`](invariants.md#stateful-fuzzing-the-mutations-that-prove-the-suites-can-fail)),
   with a time limit; records killed or survived and the first failing test; writes the file back
   byte for byte in a `finally` (also on Ctrl-C); then checks the file's sha256 and
   `git diff --exit-code` on it, and stops on any difference. Mutants run one at a time: two runs
   at once would mix (the cli's tests import the sdk's source, see the journal).
4. **Each survivor** got a test that kills it, named after the mutant (`M029: …`), written
   through the same path a real call takes where the package has one (the bridge runtime, the MCP
   server, the sealed machine, the fleet host), then the mutant run again; or a written reason why
   it is equivalent. A survivor that showed a real bug would have been fixed with its test, and
   said so here: none did.

## The guards

| Guard | What it refuses | Serves | Where | Mutants |
|---|---|---|---|---|
| G01 | No content to a machine not admitted now for the role, nor whose admission ran out | I1 | `packages/cli/src/machine.ts verifyMachine` | 4 (M001–M004) |
| G02 | The HPKE key sealed to is the one on chain, never the machine's | I1 | `packages/cli/src/machine.ts verifyMachine` | 1 (M005) |
| G03 | A machine that claims another key or role gets nothing | I1 | `packages/cli/src/machine.ts verifyMachine` | 3 (M006–M008) |
| G04 | The bridge re-checks the signed GPU attestation (signer, verdict, expiry) | I2 | `packages/cli/src/machine.ts verifyModelAttestation` | 3 (M009–M011) |
| G05 | The bridge re-verifies the gateway at least every 10 minutes and never past its admission or GPU expiry | I1, I2 | `packages/cli/src/bridge/gateway.ts fresh` | 4 (M012–M015) |
| G06 | The payer signs only Hedera testnet, exact scheme, Circle USDC, the registered price | I11, goal 5 | `packages/cli/src/payments.ts onBeforePaymentCreation` | 4 (M016–M019) |
| G07 | The payTo is checked (I16) and bound to the key verified on chain (H4) | I16 | `packages/cli/src/payments.ts onBeforePaymentCreation` | 3 (M020–M022) |
| G08 | Over a cap nothing is signed; a settled payment is never given back | I11 | `packages/cli/src/payments.ts` | 2 (M023–M024) |
| G09 | The day's spending file shared by the bridge and the MCP counts each reservation and refuses a damaged file | I11 | `packages/cli/src/spend.ts` | 2 (M025–M026) |
| G10 | skill_add installs only the manifest whose keccak256 is on chain | I5 | `packages/cli/src/mcp/skills.ts skillAdd` | 1 (M027) |
| G11 | skill_run runs only the installed manifest whose hash is on chain and in the install record | I5 | `packages/cli/src/mcp/skills.ts skillRun` | 2 (M028–M029) |
| G12 | The confirmation dialog's mandatory field (tick or exact text) | I15 | `packages/cli/src/mcp/confirm.ts createConfirmer` | 5 (M033–M037) |
| G13 | Every fleet spend waits for a confirmed dialog | I15 | `packages/cli/src/mcp/fleet/tools.ts confirmSpend` | 3 (M038–M040) |
| G14 | The launch's price floor is half the pool's rate | price floor (I7) | `packages/cli/src/mcp/fleet/plan.ts routeFloor` | 1 (M042) |
| G15 | A revoked or rejected skill does not install; a flagged one needs the person | I5, goal 3 | `packages/cli/src/mcp/skills.ts refuseStatus, confirmFlagged` | 3 (M030–M032) |
| G16 | fleet_stop with zeroAllowances sets both allowances to 0 | I8 | `packages/cli/src/mcp/fleet/tools.ts order` | 1 (M041) |
| G17 | decideSpend: positive amount, per-call cap, daily cap | I11 | `packages/sdk/src/caps.ts decideSpend` | 4 (M043–M046) |
| G18 | The spend guard counts each reservation, one at a time | I11 | `packages/sdk/src/caps.ts createSpendGuard, createMemoryDayCounter` | 3 (M047–M049) |
| G19 | checkPayTo: a known role and a key admitted now | I16 | `packages/sdk/src/payTo.ts checkPayTo` | 2 (M050–M051) |
| G20 | checkPayTo: the payee is the ERC-8004 agentWallet; any failed read refuses | I16 | `packages/sdk/src/payTo.ts checkPayTo` | 4 (M052–M055) |
| G21 | detectUnsafeText: controls, look-alikes, e-mails, tool names, leet instructions | I4, goals 2 and 3 | `packages/sdk/src/textFilter.ts detectUnsafeText` | 6 (M056–M061) |
| G22 | filterReason checks the raw, cleaned and shown text | I4 | `packages/sdk/src/textFilter.ts filterReason` | 2 (M062–M063) |
| G23 | checkSummary: one non-empty line of 120 characters at most | I4 | `packages/sdk/src/textFilter.ts checkSummary` | 3 (M064–M066) |
| G24 | A birth certificate verifies only for its host, vault and rules | I6 | `packages/sdk/src/birthCertificate.ts verifyBirthCertificate` | 4 (M067–M070) |
| G25 | A receipt verifies only for its stated and expected signer | I9, I10 | `packages/sdk/src/receipts.ts verifyReceipt` | 2 (M071–M072) |
| G26 | A HashScan link has no user part | goal 2 | `packages/sdk/src/hashscan.ts isHashscanUrl` | 1 (M073) |
| G27 | An x402 payment serves once, even sent twice at the same moment | goal 5 | `enclave/kit/src/x402.ts check` | 2 (M074–M075) |
| G28 | The payment must match this request's requirements and verify | goal 5 | `enclave/kit/src/x402.ts check` | 2 (M076–M077) |
| G29 | A settlement without a transaction, or seen before, is refused | goal 5 | `enclave/kit/src/x402.ts settle` | 2 (M078–M079) |
| G30 | The payment window: no future start, no work past the settlement margin | red team 2 window, HP1 | `enclave/kit/src/machine.ts` | 4 (M080–M083) |
| G31 | An answer of 400 or more is never charged; a billed error counts | I9, HP3 | `enclave/kit/src/machine.ts #workAndCharge` | 4 (M084–M087) |
| G32 | A caller gone is not charged, unless its retry waits | goal 5, HP4 | `enclave/kit/src/machine.ts #workAndCharge` | 2 (M088–M089) |
| G33 | The answer cache: whole bytes, bounded replays, time and size | HP4 | `enclave/kit/src/answerCache.ts` | 4 (M094–M097) |
| G34 | Per-payer slots: one x402 payment in flight, a bounded number of calls, unpaid work, one waiting retry | goal 5 U2, review of 4/12 | `enclave/kit/src/machine.ts` | 4 (M090–M093) |
| G35 | The provider's GPU attestation is used only while unexpired | I2 | `enclave/gateway/src/provider.ts ProviderGuard` | 3 (M098–M100) |
| G36 | A credit token: our signature, unexpired, its model, its payer's proof, its units | goal 5 | `enclave/gateway/src/credits.ts CreditBook.use` | 7 (M101–M107) |
| G37 | The provider's daily budget, held before forwarding | goal 5 | `enclave/gateway/src/budget.ts ProviderBudget.hold` | 3 (M108–M110) |
| G38 | The split adds up exactly, the platform takes the remainder, on a non-negative base | I12, goal 5 | `enclave/skill-base/src/split.ts` | 4 (M111–M114) |
| G39 | One split per payment | goal 5 | `enclave/skill-base/src/split.ts SplitQueue` | 2 (M115–M116) |
| G40 | A skill credit: our signature, its skill, its payer, spent once | HP1 | `enclave/skill-base/src/credit.ts` | 6 (M117–M122) |
| G41 | A per-call payment starts only if its window covers the skill's worst case | red team 2 G1 | `enclave/skill-base/src/gate.ts` | 3 (M123–M125) |
| G42 | The skill machine's compose: worker without network, no $ in its environment | I3, goal 7 | `enclave/skill-base/src/compose.ts` | 2 (M126–M127) |
| G43 | The worker's allowlist: no network, read-only, no capability, exact volumes, its user, no secret | I3 | `enclave/deploy/src/skillComposeCheck.ts` | 8 (M128–M135) |
| G44 | The machine services' allowlist: no escape key, no privilege, digests, no dev-box | I14 (H1) | `enclave/deploy/src/composeCheck.ts` | 8 (M136–M143) |
| G45 | The app-compose: private logs and sysinfo, only allowed pre-launch scripts | I14 | `enclave/deploy/src/composeCheck.ts checkAppCompose` | 3 (M144–M146) |
| G46 | A launch is signed by the owner's key, for this host, unexpired, 10 minutes at most, once | launch signature | `enclave/fleet-host/src/host/fleetHost.ts authenticate, launch` | 10 (M147–M156) |
| G47 | Per-owner limits and the allowlist | launch signature, P5 | `enclave/fleet-host/src/host/fleetHost.ts checkBeforeReads, launch` | 3 (M157–M159) |
| G48 | The vault's owner is the account that signed | launch signature | `enclave/fleet-host/src/host/fleetHost.ts checkSigner; launchAuth.ts ownerIsAccount` | 2 (M160–M161) |
| G49 | The settlement audit: success, Circle USDC, the machine credited, the payer debited, within the amounts | HP5 | `services/api/src/settlementAudit.ts` | 7 (M162–M168) |
| G50 | Revenue classification: ours, demo, faucet grants first | I12 | `services/api/src/classify.ts classifyRevenue` | 4 (M169–M172) |
| G51 | Faucet money followed hop after hop, never past the grant | I12, HP6 | `services/api/src/faucetFollow.ts` | 3 (M173–M175) |
| G52 | The image admitted is the one built from source | I13 | `services/verifier/src/verify.ts` | 5 (M176–M180) |
| G53 | The faucet: one grant per device, address, client; per network; per day | I12, F1 | `services/faucet/src/app.ts` | 5 (M181–M185) |
| G54 | The demo runner's total budget | I12 | `services/demo-runner/src/budget.ts` | 2 (M186–M187) |
| G55 | The vault's per-operation maximum, pause and end date | I7 | `contracts/src/AgentVault.sol _spend, _onlyActiveAgent` | 4 (M188–M191) |
| G56 | The vault's price floor per route | price floor (I7) | `contracts/src/AgentVault.sol _checkSwap` | 1 (M192) |
| G57 | The birth certificate: this vault, an admitted fleet host | I6 | `contracts/src/AgentVault.sol registerAgent` | 2 (M193–M194) |
| G58 | An admission counts only before it expires | I1, I14 | `contracts/src/EnclaveRegistry.sol isAdmittedRoleId` | 1 (M195) |
| G59 | A vote: only the payer, only a skill receipt, a non-zero amount | I10 | `contracts/src/ReceiptVotes.sol vote` | 3 (M196–M198) |
| G60 | The bridge answers only a caller that presents the local token (added after review) | goal 1 | `packages/cli/src/bridge/auth.ts tokenChecker` | 2 (M199–M200) |
| G61 | The bridge's port proof: HMAC of the token over the port it listens on and a fresh nonce (added after review) | L2, P1 | `packages/cli/src/bridge/proof.ts bridgeProof, checkBridgeProof` | 2 (M201–M202) |
| G62 | Admission: TCB status, no debug, allowed system image, REPORTDATA bound (route A); an allowed verifier's signature, for this registry, once (route B); an allowed image and a quote used once (both) (added after review) | I1, I13, I14 | `contracts/src/EnclaveRegistry.sol admit, admitAttested, _record` | 9 (M203–M211) |
| G63 | The vault's kill stops the agent for good (added after review) | I8 | `contracts/src/AgentVault.sol kill, _onlyActiveAgent` | 2 (M212–M213) |

## The survivors of the first run, and what became of each

| Mutant | Guard | File | The change | Now |
|---|---|---|---|---|
| M003 | G01 | `packages/cli/src/machine.ts` | an admission expiring this very millisecond accepted (<= to <) | killed by a new test in `packages/cli/test/mutationKills.test.ts` named `M003: …` |
| M004 | G01 | `packages/cli/src/machine.ts` | an admitted key with no admission record on chain accepted (a made-up HPKE key used) | killed by a new test in `packages/cli/test/mutationKills.test.ts` named `M004: …` |
| M006 | G03 | `packages/cli/src/machine.ts` | a machine answering with another key than the configured one accepted | killed by a new test in `packages/cli/test/mutationKills.test.ts` named `M006: …` |
| M010 | G04 | `packages/cli/src/machine.ts` | a GPU attestation saying not verified accepted | killed by a new test in `packages/cli/test/mutationKills.test.ts` named `M010: …` |
| M011 | G04 | `packages/cli/src/machine.ts` | an expired GPU attestation accepted | killed by a new test in `packages/cli/test/mutationKills.test.ts` named `M011: …` |
| M014 | G05 | `packages/cli/src/bridge/gateway.ts` | a verified gateway reused past its admission's expiry | killed by a new test in `packages/cli/test/bridge.test.ts` named `M014: …` |
| M015 | G05 | `packages/cli/src/bridge/gateway.ts` | a verified gateway reused past its GPU attestation's expiry | killed by a new test in `packages/cli/test/bridge.test.ts` named `M015: …` |
| M016 | G06 | `packages/cli/src/payments.ts` | another network accepted | **equivalent**: the x402 client registers only `hedera:testnet` with the exact Hedera scheme (`client.register(X402_NETWORK, new ExactHederaScheme(…))`), so the library never selects requirements of another network or scheme and the hook never sees one; payments.test.ts "refuses another asset, another network…" passes with and without this line, which stays as defense in depth |
| M017 | G06 | `packages/cli/src/payments.ts` | another scheme accepted | **equivalent**: the x402 client registers only `hedera:testnet` with the exact Hedera scheme (`client.register(X402_NETWORK, new ExactHederaScheme(…))`), so the library never selects requirements of another network or scheme and the hook never sees one; payments.test.ts "refuses another asset, another network…" passes with and without this line, which stays as defense in depth |
| M022 | G07 | `packages/cli/src/payments.ts` | a malformed payee no longer refused by its form | killed by a new test in `packages/cli/test/mutationKills.test.ts` named `M022: …` |
| M024 | G08 | `packages/cli/src/payments.ts` | a settled payment given back to the day's count | killed by a new test in `packages/cli/test/mutationKills.test.ts` named `M024: …` |
| M026 | G09 | `packages/cli/src/spend.ts` | a damaged spending file read as empty (the day restarts at 0) | killed by a new test in `packages/cli/test/mutationKills.test.ts` named `M026: …` |
| M029 | G11 | `packages/cli/src/mcp/skills.ts` | skill_run ignores a new hash on chain since the install | killed by a new test in `packages/cli/test/invariants.test.ts` named `M029: …` |
| M037 | G12 | `packages/cli/src/mcp/confirm.ts` | a host without form dialogs is not refused up front | killed by a new test in `packages/cli/test/mutationKills.test.ts` named `M037: …` |
| M060 | G21 | `packages/sdk/src/textFilter.ts` | tool names no longer refused | killed by a new test in `packages/sdk/test/mutationKills.test.ts` named `M060: …` |
| M066 | G23 | `packages/sdk/src/textFilter.ts` | a summary of spaces accepted | killed by a new test in `packages/sdk/test/mutationKills.test.ts` named `M066: …` |
| M073 | G26 | `packages/sdk/src/hashscan.ts` | a HashScan link with a user part (`@`) accepted | **equivalent**: `HASHSCAN_URL_RE` is anchored at both ends and allows only digits, dots and dashes after the fixed `https://hashscan.io/testnet/<kind>/` prefix, so no string with `@` can match it: the `@` test is redundant (kept as a readable second guard) |
| M075 | G27 | `enclave/kit/src/x402.ts` | a payment not reserved before the first await | killed by a new test in `enclave/kit/test/mutationKills.test.ts` named `M075: …` |
| M076 | G28 | `enclave/kit/src/x402.ts` | a payment that does not match the requirements goes on | killed by a new test in `enclave/kit/test/mutationKills.test.ts` named `M076: …` |
| M077 | G28 | `enclave/kit/src/x402.ts` | a payment the facilitator finds invalid accepted | killed by a new test in `enclave/kit/test/mutationKills.test.ts` named `M077: …` |
| M079 | G29 | `enclave/kit/src/x402.ts` | a settlement without a transaction id accepted | killed by a new test in `enclave/kit/test/mutationKills.test.ts` named `M079: …` |
| M084 | G31 | `enclave/kit/src/machine.ts` | a 400 answer charged | killed by a new test in `enclave/kit/test/mutationKills.test.ts` named `M084: …` |
| M091 | G34 | `enclave/kit/src/machine.ts` | no limit of calls in flight per payer | killed by a new test in `enclave/kit/test/mutationKills.test.ts` named `M091: …` |
| M097 | G33 | `enclave/kit/src/answerCache.ts` | the answer keyed by the first 32 bytes (enc) only, not the whole message | first listed as equivalent; **killed after review** by a new test in `enclave/kit/test/mutationKills.test.ts` named `M097: …`: a sender that seals a second request with the same ephemeral key gets `400 already served` from the replay guard (which keys on `enc`), while under the mutant it is handed the first request's kept answer (`200`) |
| M098 | G35 | `enclave/gateway/src/provider.ts` | a session used past the attestation's expiry | killed by a new test in `enclave/gateway/test/mutationKills.test.ts` named `M098: …` |
| M099 | G35 | `enclave/gateway/src/provider.ts` | an already expired verification accepted | killed by a new test in `enclave/gateway/test/mutationKills.test.ts` named `M099: …` |
| M100 | G35 | `enclave/gateway/src/provider.ts` | a session never refreshed | killed by a new test in `enclave/gateway/test/mutationKills.test.ts` named `M100: …` |
| M102 | G36 | `enclave/gateway/src/credits.ts` | an expired pack accepted | killed by a new test in `enclave/gateway/test/mutationKills.test.ts` named `M102: …` |
| M110 | G37 | `enclave/gateway/src/budget.ts` | a spent day still serves | killed by a new test in `enclave/gateway/test/mutationKills.test.ts` named `M110: …` |
| M113 | G38 | `enclave/skill-base/src/split.ts` | a negative amount split | killed by a new test in `enclave/skill-base/test/mutationKills.test.ts` named `M113: …` |
| M118 | G40 | `enclave/skill-base/src/credit.ts` | a credit for another skill or version accepted | **equivalent**: a credit is looked up in this machine's own book first (`this.#credits.get(fields.id)`: unknown → refused), and a book only holds the credits it issued, all for its own skill and version, signed by its own key; so no token that passes the signature and the look-up can name another skill or version. The check stays as a second guard |
| M124 | G41 | `enclave/skill-base/src/gate.ts` | a credit's call refused by the per-call window | killed by a new test in `enclave/skill-base/test/mutationKills.test.ts` named `M124: …` (fixed after review: its first version set the request limit from the default grace, above the test gate's budget, so it passed on the mutant; the kill was then `cancelWorker.test.ts`'s, from `main`'s PR 82) |
| M128 | G43 | `enclave/deploy/src/skillComposeCheck.ts` | the worker's network_mode not checked | killed by a new test in `enclave/deploy/test/mutationKills.test.ts` named `M128: …` |
| M129 | G43 | `enclave/deploy/src/skillComposeCheck.ts` | a writable worker root accepted | killed by a new test in `enclave/deploy/test/mutationKills.test.ts` named `M129: …` |
| M130 | G43 | `enclave/deploy/src/skillComposeCheck.ts` | cap_drop ALL not required | killed by a new test in `enclave/deploy/test/mutationKills.test.ts` named `M130: …` |
| M132 | G43 | `enclave/deploy/src/skillComposeCheck.ts` | a $ in the worker's environment accepted | killed by a new test in `enclave/deploy/test/mutationKills.test.ts` named `M132: …` |
| M152 | G46 | `enclave/fleet-host/src/host/fleetHost.ts` | a used signature not refused after the await (two at once) | killed by a new test in `enclave/fleet-host/test/mutationKills.test.ts` named `M152: …` |
| M170 | G50 | `services/api/src/classify.ts` | the demo runner's agents counted as external | killed by a new test in `services/api/test/mutationKills.test.ts` named `M170: …` |
| M179 | G52 | `services/verifier/src/verify.ts` | no imageId computed counts as a match | killed by a new test in `services/verifier/test/mutationKills.test.ts` named `M179: …` |
| M180 | G52 | `services/verifier/src/verify.ts` | a worker image not pinned by digest counts as built | **equivalent**: `manifestImageCheck` gets the worker image only when it was pushed (`pushed ? workerImage : null`), and a pushed image is always a pinned `repo@sha256:<digest>`: the Docker builder returns that form when it pushes (`src/docker.ts`), and a reused image must pass `readPinned`'s `PINNED_REF`. So no reachable worker image lacks `@sha256:` here; the test stays as a second guard |
| M191 | G55 | `contracts/src/AgentVault.sol` | a single operation over the daily cap counted only by the window | killed by a new test in `contracts/test/MutationKills.t.sol` named `M191: …` |

Every other mutant (157 of the first 198, and the 15 added after the review) was killed by the tests already on `main`; the table of all 213, with the
first failing test of each, is [`ops/mutation/results.md`](../ops/mutation/results.md) (after) and
[`ops/mutation/results-before.md`](../ops/mutation/results-before.md) (before).

## What the survivors say about the tests

- **Unit checks reached only through a wider path.** The worker's own allowlist
  (`checkSkillCompose`, M128 to M132) was tested only through `checkDockerCompose`, whose other
  checks happened to refuse the same composes, so `read_only`, `cap_drop` and a `$` in the
  worker's environment could be dropped from the worker's check unnoticed. The x402 gate's own
  checks (M075 to M079) were covered only through the sealed machine, where the per-payer slot
  and the settlement's duplicate check hid them.
- **Second links of a chain.** The bridge re-verifies a gateway every 10 minutes; nothing tested
  that it also does so when the admission or the GPU attestation ends inside those 10 minutes
  (M014, M015). The model attestation's `ok: false` and its expiry were checked only after its
  signature, never alone (M010, M011).
- **Boundaries and races.** An admission ending at this very millisecond (M003); two copies of
  one signed launch racing while the owner's key is read (M152); the same x402 payment checked
  twice at the same moment (M075); calls in flight per payer (M091).
- **Equivalent mutants are defense in depth, kept on purpose**: a network or scheme the x402 client
  never selects (M016, M017), a HashScan pattern that cannot contain `@` (M073), a credit book
  that only holds its own skill's credits (M118), and a worker image always pinned when pushed
  (M180). M097 (the answer cache keyed by `enc` only) was first listed here; a review showed it can
  change behavior (a sender reusing its ephemeral key gets its earlier answer instead of a replay
  refusal), and a new test now kills it.

## How to run it

```sh
pnpm install                                   # and, for the contracts: (cd contracts && forge soldeer install)
node ops/mutation/run.ts --check               # every mutant applies exactly once; nothing is run
node ops/mutation/run.ts                       # all 213 (about 70 minutes); writes ops/mutation/results.json and .md
node ops/mutation/run.ts --only G07,M029       # some guards or mutants
node ops/mutation/run.ts --suite enclave/kit   # one package, or --suite contracts
```

It is opt-in, never part of `pnpm test`, CI or `forge test` (the runner is not a workspace
package). Exit code 0 when nothing survived, 1 when a mutant survived or a kill credited to a new
test was not that test's, 2 when a mutant is invalid.
See [`ops/mutation/README.md`](../ops/mutation/README.md) for the options and how to add a mutant.

## Limits (said, not hidden)

- **Hand-written mutants.** They are the changes a reviewer would fear on each guard, not every
  possible change (no tool generated them). A guard with no surviving mutant is better tested,
  not proven.
- **Unit-level for the contracts.** The Solidity mutants run the Foundry unit tests only; the
  stateful fuzzing suites were already shown able to fail by their own 23 mutations
  ([`invariants.md`](invariants.md#stateful-fuzzing-the-mutations-that-prove-the-suites-can-fail)).
- **Offline.** Like every test here, the kills are on the repository's fakes (mirror node, relays,
  facilitator, Phala); what only a live network can prove is listed in `invariants.md`.
