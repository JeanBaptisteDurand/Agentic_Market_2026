/**
 * The guards under mutation: the checks of `docs/invariants.md` (I1 to I18 and the two checks
 * around I6 and I7) and the fixes of `docs/security-review.md` and `docs/security-review-2.md`.
 */
import type { Guard } from "./types.ts";

export const GUARDS: Guard[] = [
  // the bridge and the MCP (packages/cli)
  { id: "G01", name: "No content to a machine not admitted now for the role, nor whose admission ran out", serves: "I1", where: "packages/cli/src/machine.ts verifyMachine" },
  { id: "G02", name: "The HPKE key sealed to is the one on chain, never the machine's", serves: "I1", where: "packages/cli/src/machine.ts verifyMachine" },
  { id: "G03", name: "A machine that claims another key or role gets nothing", serves: "I1", where: "packages/cli/src/machine.ts verifyMachine" },
  { id: "G04", name: "The bridge re-checks the signed GPU attestation (signer, verdict, expiry)", serves: "I2", where: "packages/cli/src/machine.ts verifyModelAttestation" },
  { id: "G05", name: "The bridge re-verifies the gateway at least every 10 minutes and never past its admission or GPU expiry", serves: "I1, I2", where: "packages/cli/src/bridge/gateway.ts fresh" },
  { id: "G06", name: "The payer signs only Hedera testnet, exact scheme, Circle USDC, the registered price", serves: "I11, goal 5", where: "packages/cli/src/payments.ts onBeforePaymentCreation" },
  { id: "G07", name: "The payTo is checked (I16) and bound to the key verified on chain (H4)", serves: "I16", where: "packages/cli/src/payments.ts onBeforePaymentCreation" },
  { id: "G08", name: "Over a cap nothing is signed; a settled payment is never given back", serves: "I11", where: "packages/cli/src/payments.ts" },
  { id: "G09", name: "The day's spending file shared by the bridge and the MCP counts each reservation and refuses a damaged file", serves: "I11", where: "packages/cli/src/spend.ts" },
  { id: "G10", name: "skill_add installs only the manifest whose keccak256 is on chain", serves: "I5", where: "packages/cli/src/mcp/skills.ts skillAdd" },
  { id: "G11", name: "skill_run runs only the installed manifest whose hash is on chain and in the install record", serves: "I5", where: "packages/cli/src/mcp/skills.ts skillRun" },
  { id: "G12", name: "The confirmation dialog's mandatory field (tick or exact text)", serves: "I15", where: "packages/cli/src/mcp/confirm.ts createConfirmer" },
  { id: "G13", name: "Every fleet spend waits for a confirmed dialog", serves: "I15", where: "packages/cli/src/mcp/fleet/tools.ts confirmSpend" },
  { id: "G14", name: "The launch's price floor is half the pool's rate", serves: "price floor (I7)", where: "packages/cli/src/mcp/fleet/plan.ts routeFloor" },
  { id: "G15", name: "A revoked or rejected skill does not install; a flagged one needs the person", serves: "I5, goal 3", where: "packages/cli/src/mcp/skills.ts refuseStatus, confirmFlagged" },
  { id: "G16", name: "fleet_stop with zeroAllowances sets both allowances to 0", serves: "I8", where: "packages/cli/src/mcp/fleet/tools.ts order" },
  // the sdk
  { id: "G17", name: "decideSpend: positive amount, per-call cap, daily cap", serves: "I11", where: "packages/sdk/src/caps.ts decideSpend" },
  { id: "G18", name: "The spend guard counts each reservation, one at a time", serves: "I11", where: "packages/sdk/src/caps.ts createSpendGuard, createMemoryDayCounter" },
  { id: "G19", name: "checkPayTo: a known role and a key admitted now", serves: "I16", where: "packages/sdk/src/payTo.ts checkPayTo" },
  { id: "G20", name: "checkPayTo: the payee is the ERC-8004 agentWallet; any failed read refuses", serves: "I16", where: "packages/sdk/src/payTo.ts checkPayTo" },
  { id: "G21", name: "detectUnsafeText: controls, look-alikes, e-mails, tool names, leet instructions", serves: "I4, goals 2 and 3", where: "packages/sdk/src/textFilter.ts detectUnsafeText" },
  { id: "G22", name: "filterReason checks the raw, cleaned and shown text", serves: "I4", where: "packages/sdk/src/textFilter.ts filterReason" },
  { id: "G23", name: "checkSummary: one non-empty line of 120 characters at most", serves: "I4", where: "packages/sdk/src/textFilter.ts checkSummary" },
  { id: "G24", name: "A birth certificate verifies only for its host, vault and rules", serves: "I6", where: "packages/sdk/src/birthCertificate.ts verifyBirthCertificate" },
  { id: "G25", name: "A receipt verifies only for its stated and expected signer", serves: "I9, I10", where: "packages/sdk/src/receipts.ts verifyReceipt" },
  { id: "G26", name: "A HashScan link has no user part", serves: "goal 2", where: "packages/sdk/src/hashscan.ts isHashscanUrl" },
  // the enclave kit
  { id: "G27", name: "An x402 payment serves once, even sent twice at the same moment", serves: "goal 5", where: "enclave/kit/src/x402.ts check" },
  { id: "G28", name: "The payment must match this request's requirements and verify", serves: "goal 5", where: "enclave/kit/src/x402.ts check" },
  { id: "G29", name: "A settlement without a transaction, or seen before, is refused", serves: "goal 5", where: "enclave/kit/src/x402.ts settle" },
  { id: "G30", name: "The payment window: no future start, no work past the settlement margin", serves: "red team 2 window, HP1", where: "enclave/kit/src/machine.ts" },
  { id: "G31", name: "An answer of 400 or more is never charged; a billed error counts", serves: "I9, HP3", where: "enclave/kit/src/machine.ts #workAndCharge" },
  { id: "G32", name: "A caller gone is not charged, unless its retry waits", serves: "goal 5, HP4", where: "enclave/kit/src/machine.ts #workAndCharge" },
  { id: "G33", name: "The answer cache: whole bytes, bounded replays, time and size", serves: "HP4", where: "enclave/kit/src/answerCache.ts" },
  { id: "G34", name: "Per-payer slots: one x402 payment in flight, a bounded number of calls, unpaid work, one waiting retry", serves: "goal 5 U2, review of 4/12", where: "enclave/kit/src/machine.ts" },
  // the gateway
  { id: "G35", name: "The provider's GPU attestation is used only while unexpired", serves: "I2", where: "enclave/gateway/src/provider.ts ProviderGuard" },
  { id: "G36", name: "A credit token: our signature, unexpired, its model, its payer's proof, its units", serves: "goal 5", where: "enclave/gateway/src/credits.ts CreditBook.use" },
  { id: "G37", name: "The provider's daily budget, held before forwarding", serves: "goal 5", where: "enclave/gateway/src/budget.ts ProviderBudget.hold" },
  // the skill base
  { id: "G38", name: "The split adds up exactly, the platform takes the remainder, on a non-negative base", serves: "I12, goal 5", where: "enclave/skill-base/src/split.ts" },
  { id: "G39", name: "One split per payment", serves: "goal 5", where: "enclave/skill-base/src/split.ts SplitQueue" },
  { id: "G40", name: "A skill credit: our signature, its skill, its payer, spent once", serves: "HP1", where: "enclave/skill-base/src/credit.ts" },
  { id: "G41", name: "A per-call payment starts only if its window covers the skill's worst case", serves: "red team 2 G1", where: "enclave/skill-base/src/gate.ts" },
  { id: "G42", name: "The skill machine's compose: worker without network, no $ in its environment", serves: "I3, goal 7", where: "enclave/skill-base/src/compose.ts" },
  // deploy
  { id: "G43", name: "The worker's allowlist: no network, read-only, no capability, exact volumes, its user, no secret", serves: "I3", where: "enclave/deploy/src/skillComposeCheck.ts" },
  { id: "G44", name: "The machine services' allowlist: no escape key, no privilege, digests, no dev-box", serves: "I14 (H1)", where: "enclave/deploy/src/composeCheck.ts" },
  { id: "G45", name: "The app-compose: private logs and sysinfo, only allowed pre-launch scripts", serves: "I14", where: "enclave/deploy/src/composeCheck.ts checkAppCompose" },
  // the fleet host
  { id: "G46", name: "A launch is signed by the owner's key, for this host, unexpired, 10 minutes at most, once", serves: "launch signature", where: "enclave/fleet-host/src/host/fleetHost.ts authenticate, launch" },
  { id: "G47", name: "Per-owner limits and the allowlist", serves: "launch signature, P5", where: "enclave/fleet-host/src/host/fleetHost.ts checkBeforeReads, launch" },
  { id: "G48", name: "The vault's owner is the account that signed", serves: "launch signature", where: "enclave/fleet-host/src/host/fleetHost.ts checkSigner; launchAuth.ts ownerIsAccount" },
  // the indexer
  { id: "G49", name: "The settlement audit: success, Circle USDC, the machine credited, the payer debited, within the amounts", serves: "HP5", where: "services/api/src/settlementAudit.ts" },
  { id: "G50", name: "Revenue classification: ours, demo, faucet grants first", serves: "I12", where: "services/api/src/classify.ts classifyRevenue" },
  { id: "G51", name: "Faucet money followed hop after hop, never past the grant", serves: "I12, HP6", where: "services/api/src/faucetFollow.ts" },
  // the verifier
  { id: "G52", name: "The image admitted is the one built from source", serves: "I13", where: "services/verifier/src/verify.ts" },
  // the faucet and the demo runner
  { id: "G53", name: "The faucet: one grant per device, address, client; per network; per day", serves: "I12, F1", where: "services/faucet/src/app.ts" },
  { id: "G54", name: "The demo runner's total budget", serves: "I12", where: "services/demo-runner/src/budget.ts" },
  // the contracts
  { id: "G55", name: "The vault's per-operation maximum, pause and end date", serves: "I7", where: "contracts/src/AgentVault.sol _spend, _onlyActiveAgent" },
  { id: "G56", name: "The vault's price floor per route", serves: "price floor (I7)", where: "contracts/src/AgentVault.sol _checkSwap" },
  { id: "G57", name: "The birth certificate: this vault, an admitted fleet host", serves: "I6", where: "contracts/src/AgentVault.sol registerAgent" },
  { id: "G58", name: "An admission counts only before it expires", serves: "I1, I14", where: "contracts/src/EnclaveRegistry.sol isAdmittedRoleId" },
  { id: "G59", name: "A vote: only the payer, only a skill receipt, a non-zero amount", serves: "I10", where: "contracts/src/ReceiptVotes.sol vote" },
  // added after review: the bridge's token and port proof, the registry's admission checks, the vault's kill
  { id: "G60", name: "The bridge answers only a caller that presents the local token", serves: "goal 1 (security review)", where: "packages/cli/src/bridge/auth.ts tokenChecker" },
  { id: "G61", name: "The bridge's port proof: HMAC of the token over the port it listens on and a fresh nonce", serves: "L2, P1", where: "packages/cli/src/bridge/proof.ts bridgeProof, checkBridgeProof" },
  { id: "G62", name: "Admission: TCB status, no debug, allowed system image, REPORTDATA bound (route A); an allowed verifier's signature for this registry, once (route B); an allowed image, a quote used once (both)", serves: "I1, I13, I14", where: "contracts/src/EnclaveRegistry.sol admit, admitAttested, _record" },
  { id: "G63", name: "The vault's kill stops the agent for good", serves: "I8", where: "contracts/src/AgentVault.sol kill, _onlyActiveAgent" },
];
