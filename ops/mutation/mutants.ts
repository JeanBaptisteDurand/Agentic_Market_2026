/**
 * The mutants: each is one small change to a guard of `guards.ts` (a check removed or
 * inverted, a comparison loosened, a constant changed, a binding dropped). The runner applies
 * one, runs its package's tests, and puts the file back.
 */
import type { Mutant, Suite } from "./types.ts";

const vitest = (dir: string): Suite => ({ kind: "vitest", dir });
const CLI = vitest("packages/cli");
const SDK = vitest("packages/sdk");
const KIT = vitest("enclave/kit");
const GATEWAY = vitest("enclave/gateway");
const SKILL = vitest("enclave/skill-base");
const DEPLOY = vitest("enclave/deploy");
const FLEET = vitest("enclave/fleet-host");
const API = vitest("services/api");
const VERIFIER = vitest("services/verifier");
const FAUCET = vitest("services/faucet");
const DEMO = vitest("services/demo-runner");
const FORGE: Suite = { kind: "forge" };

type Spec = Omit<Mutant, "id">;
let n = 0;
const list: Mutant[] = [];
const add = (spec: Spec): void => {
  n += 1;
  list.push({ id: `M${String(n).padStart(3, "0")}`, ...spec });
};

// ---------------------------------------------------------------- packages/cli
{
  const file = "packages/cli/src/machine.ts";
  add({ guard: "G01", file, suite: CLI, what: "the admission check removed", find: `  if (!admitted) throw new MachineRefusedError("not-admitted",`, replace: `  if (false) throw new MachineRefusedError("not-admitted",` });
  add({ guard: "G01", file, suite: CLI, what: "an expired admission accepted", find: `  if (admission.expiresAt * 1000 <= now()) throw`, replace: `  if (false) throw` });
  add({ guard: "G01", file, suite: CLI, what: "an admission expiring this very millisecond accepted (<= to <)", find: `  if (admission.expiresAt * 1000 <= now()) throw`, replace: `  if (admission.expiresAt * 1000 < now()) throw` });
  add({ guard: "G01", file, suite: CLI, what: "an admitted key with no admission record on chain accepted (a made-up HPKE key used)", find: `  if (admission === null) throw new MachineRefusedError("no-hpke-key", \`machine \${address} has no HPKE key on Hedera\`);`, replace: `  if (admission === null) admission = { hpkeKey: \`0x\${"11".repeat(32)}\`, expiresAt: Math.floor(now() / 1000) + 3600 } as never;` });
  add({
    guard: "G02",
    file,
    suite: CLI,
    what: "the HPKE key taken from the machine's /attestation instead of the chain",
    find: `    address = attestation.address.toLowerCase() as \`0x\${string}\`;`,
    replace: `    address = attestation.address.toLowerCase() as \`0x\${string}\`; claimedHpke = attestation.hpkePublicKey as \`0x\${string}\`;`,
    more: [
      { find: `  let agentId: string | null = null;\n`, replace: `  let agentId: string | null = null;\n  let claimedHpke: \`0x\${string}\` | null = null;\n` },
      { find: `    hpkePublicKey: parseHpkePublicKey(admission.hpkeKey),\n    hpkeHex: admission.hpkeKey,`, replace: `    hpkePublicKey: parseHpkePublicKey(claimedHpke ?? admission.hpkeKey),\n    hpkeHex: claimedHpke ?? admission.hpkeKey,` },
    ],
  });
  add({ guard: "G03", file, suite: CLI, what: "a machine answering with another key than the configured one accepted", find: `    if (attestation.address.toLowerCase() !== known) throw`, replace: `    if (false) throw` });
  add({ guard: "G03", file, suite: CLI, what: "a machine claiming another role accepted (first read)", find: `    if (attestation.role !== options.role) throw new MachineRefusedError("wrong-role", wrongRole(options.role));\n    address =`, replace: `    if (false) throw new MachineRefusedError("wrong-role", wrongRole(options.role));\n    address =` });
  add({ guard: "G03", file, suite: CLI, what: "a machine claiming another role accepted (configured key)", find: `    if (attestation.role !== options.role) throw new MachineRefusedError("wrong-role", wrongRole(options.role));\n    agentId =`, replace: `    if (false) throw new MachineRefusedError("wrong-role", wrongRole(options.role));\n    agentId =` });
  add({ guard: "G04", file, suite: CLI, what: "a GPU attestation signed by any key accepted", find: `    if (recovered.ok && recovered.signer === admittedKey.toLowerCase()) {`, replace: `    if (recovered.ok) {` });
  add({ guard: "G04", file, suite: CLI, what: "a GPU attestation saying not verified accepted", find: `  if (!fields.ok) return { ok: false, reason:`, replace: `  if (false) return { ok: false, reason:` });
  add({ guard: "G04", file, suite: CLI, what: "an expired GPU attestation accepted", find: `  if (Date.parse(fields.expiresAt) <= now) return`, replace: `  if (false) return` });
}
{
  const file = "packages/cli/src/bridge/gateway.ts";
  add({ guard: "G05", file, suite: CLI, what: "the gateway never re-verified", find: `    if (t - current.machine.verifiedAt >= reverifyMs) return null;`, replace: `    if (false) return null;` });
  add({ guard: "G05", file, suite: CLI, what: "re-verification every hour instead of 10 minutes", find: `export const REVERIFY_MS = 10 * 60_000;`, replace: `export const REVERIFY_MS = 60 * 60_000;` });
  add({ guard: "G05", file, suite: CLI, what: "a verified gateway reused past its admission's expiry", find: `    if (current.machine.expiresAt * 1000 <= t) return null;`, replace: `    if (false) return null;` });
  add({ guard: "G05", file, suite: CLI, what: "a verified gateway reused past its GPU attestation's expiry", find: `    if (Date.parse(current.gpu.expiresAt) <= t) return null;`, replace: `    if (false) return null;` });
}
{
  const file = "packages/cli/src/payments.ts";
  add({ guard: "G06", file, suite: CLI, what: "another network accepted", equivalent: "the x402 client registers only `hedera:testnet` with the exact Hedera scheme (`client.register(X402_NETWORK, new ExactHederaScheme(…))`), so the library never selects requirements of another network or scheme and the hook never sees one; payments.test.ts \"refuses another asset, another network…\" passes with and without this line, which stays as defense in depth", find: `if (r.network !== X402_NETWORK) return refuse(`, replace: `if (false) return refuse(` });
  add({ guard: "G06", file, suite: CLI, what: "another scheme accepted", equivalent: "the x402 client registers only `hedera:testnet` with the exact Hedera scheme (`client.register(X402_NETWORK, new ExactHederaScheme(…))`), so the library never selects requirements of another network or scheme and the hook never sees one; payments.test.ts \"refuses another asset, another network…\" passes with and without this line, which stays as defense in depth", find: `if (r.scheme !== "exact") return refuse(`, replace: `if (false) return refuse(` });
  add({ guard: "G06", file, suite: CLI, what: "another token than Circle USDC accepted", find: `if (!USDC_IDS.has(String(r.asset).toLowerCase())) return refuse(`, replace: `if (false) return refuse(` });
  add({ guard: "G06", file, suite: CLI, what: "an amount other than the registered price accepted", find: `if (expectation.exactAmount !== undefined && amount !== expectation.exactAmount) {`, replace: `if (false) {` });
  add({ guard: "G07", file, suite: CLI, what: "the payTo check's refusal ignored", find: `if (!payTo.ok) return refuse("pay-to-refused"`, replace: `if (false) return refuse("pay-to-refused"` });
  add({ guard: "G07", file, suite: CLI, what: "the payee binding to the verified key removed (H4)", find: `if (!/^0x[0-9a-fA-F]{40}$/.test(expectation.payee) || payTo.address !== expectation.payee.toLowerCase()) {`, replace: `if (!/^0x[0-9a-fA-F]{40}$/.test(expectation.payee)) {` });
  add({ guard: "G07", file, suite: CLI, what: "a malformed payee no longer refused by its form", find: `if (!/^0x[0-9a-fA-F]{40}$/.test(expectation.payee) || payTo.address !== expectation.payee.toLowerCase()) {`, replace: `if (payTo.address !== expectation.payee.toLowerCase()) {` });
  add({ guard: "G08", file, suite: CLI, what: "a cap refusal ignored (signed anyway)", find: `        if (!decision.allowed) {`, replace: `        if (false) {` });
  add({ guard: "G08", file, suite: CLI, what: "a settled payment given back to the day's count", find: `      if (record.transactionId !== null) return false;`, replace: `      if (false) return false;` });
}
{
  const file = "packages/cli/src/spend.ts";
  add({ guard: "G09", file, suite: CLI, what: "an allowed reservation not written to the shared file", find: `        if (decision.allowed) {\n          file.days[day]`, replace: `        if (false) {\n          file.days[day]` });
  add({ guard: "G09", file, suite: CLI, what: "a damaged spending file read as empty (the day restarts at 0)", find: `  if (!parsed.success) throw new Error(\`\${path} is damaged: refusing to spend until it is fixed or removed\`);`, replace: `  if (!parsed.success) return { version: 1, days: {} };` });
}
{
  const file = "packages/cli/src/mcp/skills.ts";
  add({ guard: "G10", file, suite: CLI, what: "skill_add installs a manifest whose hash differs from the chain", find: `  if (manifestHash !== skill.manifestHash) {`, replace: `  if (false) {` });
  add({ guard: "G11", file, suite: CLI, what: "skill_run ignores the installed bytes' hash", find: `  if (keccak256(manifestBytes).toLowerCase() !== skill.manifestHash || skill.manifestHash !== record.manifestHash) {`, replace: `  if (skill.manifestHash !== record.manifestHash) {` });
  add({ guard: "G11", file, suite: CLI, what: "skill_run ignores a new hash on chain since the install", find: `  if (keccak256(manifestBytes).toLowerCase() !== skill.manifestHash || skill.manifestHash !== record.manifestHash) {`, replace: `  if (keccak256(manifestBytes).toLowerCase() !== record.manifestHash) {` });
  add({ guard: "G15", file, suite: CLI, what: "any status but none installs (revoked, rejected)", find: `  if (status === "verified" || status === "flagged") return null;`, replace: `  if (status !== "none") return null;` });
  add({ guard: "G15", file, suite: CLI, what: "a flagged skill installs without the person's tick", find: `  if (skill.status === "flagged") {\n    const declined = await confirmFlagged(deps, id.data, skill, "install");`, replace: `  if (false) {\n    const declined = await confirmFlagged(deps, id.data, skill, "install");` });
  add({ guard: "G15", file, suite: CLI, what: "a flagged skill runs without the person's tick", find: `  if (skill.status === "flagged") {\n    const declined = await confirmFlagged(deps, id.data, skill, "run");`, replace: `  if (false) {\n    const declined = await confirmFlagged(deps, id.data, skill, "run");` });
}
{
  const file = "packages/cli/src/mcp/confirm.ts";
  add({ guard: "G12", file, suite: CLI, what: "an accepted dialog with the box unticked confirms", find: `    if (field.kind === "checkbox") return value === true ? "confirmed" : "invalid";`, replace: `    if (field.kind === "checkbox") return "confirmed";` });
  add({ guard: "G12", file, suite: CLI, what: "any non-empty typed text confirms", find: `    return typed !== "" && typed === normalize(field.mustEqual) ? "confirmed" : "invalid";`, replace: `    return typed !== "" ? "confirmed" : "invalid";` });
  add({ guard: "G12", file, suite: CLI, what: "a declined dialog confirms", find: `    if (result.action === "decline") return "declined";`, replace: `    if (result.action === "decline") return "confirmed";` });
  add({ guard: "G12", file, suite: CLI, what: "a malformed request (no mandatory field) is shown anyway", find: `    if (checkRequest(request) !== null) return "invalid";`, replace: `    if (false) return "invalid";` });
  add({ guard: "G12", file, suite: CLI, what: "a host without form dialogs is not refused up front", find: `    if (!capabilities?.elicitation?.form) return "unsupported";`, replace: `    if (false) return "unsupported";` });
}
{
  const file = "packages/cli/src/mcp/fleet/tools.ts";
  add({ guard: "G13", file, suite: CLI, what: "an invalid mandatory field counts as confirmed", find: `  if (answer.confirmed) return null;`, replace: `  if (answer.confirmed || answer.reason === "invalid") return null;` });
  add({ guard: "G13", file, suite: CLI, what: "a plain refusal (false) counts as confirmed", find: `  if (answer === false) return fail("confirmation-declined",`, replace: `  if (answer === false) return null && fail("confirmation-declined",` });
  add({ guard: "G13", file, suite: CLI, what: "a host that cannot show the dialog goes on", find: `  } catch {\n    return fail("confirmation-unsupported",`, replace: `  } catch {\n    return null && fail("confirmation-unsupported",` });
  add({ guard: "G16", file, suite: CLI, what: "fleet_stop never sets the allowances to 0", find: `      if (kind === "stop" && input.zeroAllowances === true && agent.vault !== null) {`, replace: `      if (false) {` });
}
add({ guard: "G14", file: "packages/cli/src/mcp/fleet/plan.ts", suite: CLI, what: "the floor ten times lower", find: `  return (amountOut * 10n ** 18n * BigInt(ROUTE_FLOOR_BPS)) / (amountIn * 10_000n);`, replace: `  return (amountOut * 10n ** 18n * BigInt(ROUTE_FLOOR_BPS)) / (amountIn * 100_000n);` });

// ---------------------------------------------------------------- packages/sdk
{
  const file = "packages/sdk/src/caps.ts";
  add({ guard: "G17", file, suite: SDK, what: "a zero amount allowed", find: `  if (amount <= 0n) return { allowed: false, reason: "invalid-amount"`, replace: `  if (amount < 0n) return { allowed: false, reason: "invalid-amount"` });
  add({ guard: "G17", file, suite: SDK, what: "the per-call cap loosened by one base unit", find: `  if (amount > caps.perCall) {`, replace: `  if (amount > caps.perCall + 1n) {` });
  add({ guard: "G17", file, suite: SDK, what: "the per-call cap removed", find: `  if (amount > caps.perCall) {`, replace: `  if (false) {` });
  add({ guard: "G17", file, suite: SDK, what: "the daily cap loosened by one base unit", find: `  if (spentAfter > caps.daily) {`, replace: `  if (spentAfter > caps.daily + 1n) {` });
  add({ guard: "G18", file, suite: SDK, what: "an allowed reservation not counted", find: `        if (decision.allowed) await options.counter.add(day, amount);`, replace: `        if (false) await options.counter.add(day, amount);` });
  add({ guard: "G18", file, suite: SDK, what: "reservations no longer serialized", find: `    const run = queue.then(task, task);`, replace: `    const run = task();` });
  add({ guard: "G18", file, suite: SDK, what: "a day's total may go below zero (an over-release adds budget)", find: `      totals.set(day, next < 0n ? 0n : next);`, replace: `      totals.set(day, next);` });
}
{
  const file = "packages/sdk/src/payTo.ts";
  add({ guard: "G19", file, suite: SDK, what: "the admission check removed", find: `    if (!(await reads.isAdmitted(payee, input.role))) {`, replace: `    if (false) {` });
  add({ guard: "G19", file, suite: SDK, what: "an unknown role accepted", find: `  if (!PaidRoleSchema.safeParse(input.role).success) return refuse(`, replace: `  if (false) return refuse(` });
  add({ guard: "G20", file, suite: SDK, what: "the agentWallet binding removed", find: `    if (wallet.toLowerCase() !== payee) {`, replace: `    if (false) {` });
  add({ guard: "G20", file, suite: SDK, what: "a zero agentWallet not refused as such", find: `    if (wallet === null || wallet.toLowerCase() === ZERO_ADDRESS) {`, replace: `    if (wallet === null) {` });
  add({ guard: "G20", file, suite: SDK, what: "a failed read pays (fail open)", find: `  } catch {\n    return refuse("lookup-failed"`, replace: `  } catch {\n    return { ok: true, address: "0x0000000000000000000000000000000000000001" } as PayToDecision; refuse("lookup-failed"` });
  add({ guard: "G20", file, suite: SDK, what: "a negative agent id accepted", find: `  if (typeof value === "bigint") return value >= 0n ? value : null;`, replace: `  if (typeof value === "bigint") return value;` });
}
{
  const file = "packages/sdk/src/textFilter.ts";
  add({ guard: "G21", file, suite: SDK, what: "control and bidi characters no longer refused", find: `  if (CONTROL_RE.test(text)) issues.push("control");`, replace: `  if (false) issues.push("control");` });
  add({ guard: "G21", file, suite: SDK, what: "mixed-script look-alikes no longer refused", find: `  if (mixesScripts(base.replace(HIDDEN_RE, ""))) issues.push("lookalike");`, replace: `  if (false) issues.push("lookalike");` });
  add({ guard: "G21", file, suite: SDK, what: "e-mail addresses no longer refused", find: `  if (views.some((v) => EMAIL_RE.test(v))) issues.push("email");`, replace: `  if (false) issues.push("email");` });
  add({ guard: "G21", file, suite: SDK, what: "leet-spelled instructions no longer refused", find: `INSTRUCTION_RE.test(v) || TOOL_NAME_RE.test(v) || INSTRUCTION_LEET_RE.test(leetText(v))`, replace: `INSTRUCTION_RE.test(v) || TOOL_NAME_RE.test(v)` });
  add({ guard: "G21", file, suite: SDK, what: "tool names no longer refused", find: `INSTRUCTION_RE.test(v) || TOOL_NAME_RE.test(v) || INSTRUCTION_LEET_RE.test(leetText(v))`, replace: `INSTRUCTION_RE.test(v) || INSTRUCTION_LEET_RE.test(leetText(v))` });
  add({ guard: "G21", file, suite: SDK, what: "text hidden by invisible characters read only one way", find: `  return joined === spaced ? [joined] : [joined, spaced];`, replace: `  return [joined];` });
  add({ guard: "G22", file, suite: SDK, what: "the raw reason (before cleaning) not checked", find: `[...detectUnsafeText(raw), ...detectUnsafeText(cleaned), ...detectUnsafeText(text)]`, replace: `[...detectUnsafeText(cleaned), ...detectUnsafeText(text)]` });
  add({ guard: "G22", file, suite: SDK, what: "the shown (cut) reason not checked", find: `[...detectUnsafeText(raw), ...detectUnsafeText(cleaned), ...detectUnsafeText(text)]`, replace: `[...detectUnsafeText(raw), ...detectUnsafeText(cleaned)]` });
  add({ guard: "G23", file, suite: SDK, what: "a summary one character too long accepted", find: `  if (length > MAX_SUMMARY_CHARS) problems.push(`, replace: `  if (length > MAX_SUMMARY_CHARS + 1) problems.push(` });
  add({ guard: "G23", file, suite: SDK, what: "a summary with a line break accepted", find: `  if (LINE_BREAK_RE.test(summary)) problems.push(`, replace: `  if (false) problems.push(` });
  add({ guard: "G23", file, suite: SDK, what: "a summary of spaces accepted", find: `  if (length === 0 || summary.trim() === "") problems.push("summary is empty");`, replace: `  if (length === 0) problems.push("summary is empty");` });
}
{
  const file = "packages/sdk/src/birthCertificate.ts";
  add({ guard: "G24", file, suite: SDK, what: "a certificate signed by another key than its stated host accepted", find: `  if (recovered.signer !== host) return`, replace: `  if (false) return` });
  add({ guard: "G24", file, suite: SDK, what: "a certificate naming another vault accepted", find: `  if (options.expectedVault !== undefined && options.expectedVault.toLowerCase() !== certificate.vault) {`, replace: `  if (false) {` });
  add({ guard: "G24", file, suite: SDK, what: "a certificate naming other rules accepted", find: `  if (options.expectedRulesHash !== undefined && options.expectedRulesHash.toLowerCase() !== certificate.rulesHash) {`, replace: `  if (false) {` });
  add({ guard: "G24", file, suite: SDK, what: "a certificate of another host than expected accepted", find: `  if (options.expectedHost !== undefined && options.expectedHost.toLowerCase() !== host) {`, replace: `  if (false) {` });
}
{
  const file = "packages/sdk/src/receipts.ts";
  add({ guard: "G25", file, suite: SDK, what: "a receipt signed by another key than its stated signer accepted", find: `    if (recovered.signer !== signer) return`, replace: `    if (false) return` });
  add({ guard: "G25", file, suite: SDK, what: "a receipt of another machine than expected accepted", find: `    if (options.expectedSigner !== undefined && String(options.expectedSigner).toLowerCase() !== signer) {`, replace: `    if (false) {` });
}
add({ guard: "G26", file: "packages/sdk/src/hashscan.ts", suite: SDK, what: "a HashScan link with a user part (`@`) accepted", equivalent: "`HASHSCAN_URL_RE` is anchored at both ends and allows only digits, dots and dashes after the fixed `https://hashscan.io/testnet/<kind>/` prefix, so no string with `@` can match it: the `@` test is redundant (kept as a readable second guard)", find: `  return typeof url === "string" && !url.includes("@") && HASHSCAN_URL_RE.test(url);`, replace: `  return typeof url === "string" && HASHSCAN_URL_RE.test(url);` });

// ---------------------------------------------------------------- enclave/kit
{
  const file = "enclave/kit/src/x402.ts";
  add({ guard: "G27", file, suite: KIT, what: "a payment seen before served again", find: `    if (this.#payments.has(replayKey)) {`, replace: `    if (false) {` });
  add({ guard: "G27", file, suite: KIT, what: "a payment not reserved before the first await", find: `    this.#payments.set(replayKey, Number.POSITIVE_INFINITY);`, replace: `    void 0;` });
  add({ guard: "G28", file, suite: KIT, what: "a payment that does not match the requirements goes on", find: `      if (!matched) return { kind: "required"`, replace: `      if (false) return { kind: "required"` });
  add({ guard: "G28", file, suite: KIT, what: "a payment the facilitator finds invalid accepted", find: `      if (!verified.isValid) {`, replace: `      if (false) {` });
  add({ guard: "G29", file, suite: KIT, what: "a transaction settled before accepted again", find: `      if (this.#settledTx.has(settled.transaction)) {`, replace: `      if (false) {` });
  add({ guard: "G29", file, suite: KIT, what: "a settlement without a transaction id accepted", find: `      if (!settled.success || !settled.transaction) {`, replace: `      if (!settled.success) {` });
}
{
  const file = "enclave/kit/src/machine.ts";
  add({ guard: "G30", file, suite: KIT, what: "a payment whose valid start is in the future accepted", find: `      if (verified.validUntil !== null && verified.validUntil - this.#now() > X402_MAX_PAYMENT_WINDOW_MS) {`, replace: `      if (false) {` });
  add({ guard: "G30", file, suite: KIT, what: "the settlement margin dropped from the expiry check", find: `      if (verified.validUntil !== null && verified.validUntil - SETTLEMENT_MARGIN_MS <= this.#now()) {`, replace: `      if (verified.validUntil !== null && verified.validUntil <= this.#now()) {` });
  add({ guard: "G30", file, suite: KIT, what: "the work no longer cut at the payment's window", find: `    const byWindow = paidUntil === null ? Number.POSITIVE_INFINITY : paidUntil - SETTLEMENT_MARGIN_MS;`, replace: `    const byWindow = Number.POSITIVE_INFINITY;` });
  add({ guard: "G30", file, suite: KIT, what: "the paid call limit 30 s longer than the window allows", find: `export const X402_PAID_CALL_LIMIT_MS = X402_MIN_PAYMENT_WINDOW_MS - SETTLEMENT_MARGIN_MS - X402_PAID_UPLOAD_MS;`, replace: `export const X402_PAID_CALL_LIMIT_MS = X402_MIN_PAYMENT_WINDOW_MS - SETTLEMENT_MARGIN_MS - X402_PAID_UPLOAD_MS + 30_000;` });
  add({ guard: "G31", file, suite: KIT, what: "a 400 answer charged", find: `    if (result.status >= 400) {\n      prepaid?.release();`, replace: `    if (result.status > 400) {\n      prepaid?.release();` });
  add({ guard: "G31", file, suite: KIT, what: "4xx answers charged", find: `    if (result.status >= 400) {\n      prepaid?.release();`, replace: `    if (result.status >= 500) {\n      prepaid?.release();` });
  add({ guard: "G31", file, suite: KIT, what: "a billed error not counted against its payer", find: `      if (result.billed === true) {`, replace: `      if (false) {` });
  add({ guard: "G31", file, suite: KIT, what: "a payer at its billed errors' allowance served", find: `    if (!this.#billedErrors.allowed(payer.evmAddress)) {\n      return {`, replace: `    if (false) {\n      return {` });
  add({ guard: "G32", file, suite: KIT, what: "a call whose caller has gone is settled anyway", find: `    if (c.req.raw.signal.aborted && !waited()) {`, replace: `    if (false) {` });
  add({ guard: "G32", file, suite: KIT, what: "a waiting retry no longer counts as the caller", find: `    if (c.req.raw.signal.aborted && !waited()) {`, replace: `    if (c.req.raw.signal.aborted) {` });
  add({ guard: "G34", file, suite: KIT, what: "two x402 payments of one payer in flight at once", find: `    if (current >= limit) return false;\n    this.#x402InFlight.set(key, current + 1);`, replace: `    if (false) return false;\n    this.#x402InFlight.set(key, current + 1);` });
  add({ guard: "G34", file, suite: KIT, what: "no limit of calls in flight per payer", find: `    if (current >= limit) return false;\n    this.#inFlight.set(payer.evmAddress, current + 1);`, replace: `    if (false) return false;\n    this.#inFlight.set(payer.evmAddress, current + 1);` });
  add({ guard: "G34", file, suite: KIT, what: "a payer past its unpaid work served", find: `    if (!this.#unpaid.allowed(payer.evmAddress)) {`, replace: `    if (false) {` });
  add({ guard: "G34", file, suite: KIT, what: "a second copy of a request being served waits too", find: `      if (this.#waiting.has(key)) {`, replace: `      if (false) {` });
}
{
  const file = "enclave/kit/src/answerCache.ts";
  add({ guard: "G33", file, suite: KIT, what: "a kept answer replayed without limit", find: `    if (entry.replays >= this.#maxReplays) this.#delete(key);`, replace: `    if (false) this.#delete(key);` });
  add({ guard: "G33", file, suite: KIT, what: "kept answers never expire", find: `      if (entry.at > oldest) break;`, replace: `      if (true) break;` });
  add({ guard: "G33", file, suite: KIT, what: "an answer larger than the cache kept", find: `    if (size > this.#maxBytes) return false;`, replace: `    if (false) return false;` });
  add({ guard: "G33", file, suite: KIT, what: "the answer keyed by the first 32 bytes (enc) only, not the whole message", find: `  return createHash("sha256").update(message).digest("hex");`, replace: `  return createHash("sha256").update(message.subarray(0, 32)).digest("hex");` });
}

// ---------------------------------------------------------------- enclave/gateway
{
  const file = "enclave/gateway/src/provider.ts";
  add({ guard: "G35", file, suite: GATEWAY, what: "a session used past the attestation's expiry", find: `    if (now >= s.check.expiresAt || now - s.check.verifiedAt >= this.#refreshMs) return null;`, replace: `    if (now - s.check.verifiedAt >= this.#refreshMs) return null;` });
  add({ guard: "G35", file, suite: GATEWAY, what: "an already expired verification accepted", find: `        if (result.ok && this.#now() < result.session.check.expiresAt) {`, replace: `        if (result.ok) {` });
  add({ guard: "G35", file, suite: GATEWAY, what: "a session never refreshed", find: `    if (now >= s.check.expiresAt || now - s.check.verifiedAt >= this.#refreshMs) return null;`, replace: `    if (now >= s.check.expiresAt) return null;` });
}
{
  const file = "enclave/gateway/src/credits.ts";
  add({ guard: "G36", file, suite: GATEWAY, what: "a token signed by any key accepted", find: `    if (!signer.ok || signer.signer !== this.#machine) return`, replace: `    if (!signer.ok) return` });
  add({ guard: "G36", file, suite: GATEWAY, what: "an expired pack accepted", find: `    if (Math.floor(this.#now() / 1000) >= fields.expiresAt) return`, replace: `    if (false) return` });
  add({ guard: "G36", file, suite: GATEWAY, what: "a pack used for another model", find: `    if (fields.model !== request.model) return`, replace: `    if (false) return` });
  add({ guard: "G36", file, suite: GATEWAY, what: "another payer's proof accepted", find: `      if (!proofSigner.ok || proofSigner.signer !== fields.payer) return`, replace: `      if (!proofSigner.ok) return` });
  add({ guard: "G36", file, suite: GATEWAY, what: "a token without the payer's proof accepted", find: `    } else if (this.#requireProof) {`, replace: `    } else if (false) {` });
  add({ guard: "G36", file, suite: GATEWAY, what: "a call larger than the units left accepted", find: `    if (units > left) return`, replace: `    if (false) return` });
  add({ guard: "G36", file, suite: GATEWAY, what: "units not held before the await", find: `    pack.reserved += units;\n    let settled = false;`, replace: `    let settled = false;` });
}
{
  const file = "enclave/gateway/src/budget.ts";
  add({ guard: "G37", file, suite: GATEWAY, what: "the calls in flight no longer hold the budget", find: `    if (this.#spent + this.#held + estimate > this.dailyMicroUsd) {`, replace: `    if (false) {` });
  add({ guard: "G37", file, suite: GATEWAY, what: "the estimate not held", find: `    this.#held += estimate;\n    let done = false;`, replace: `    let done = false;` });
  add({ guard: "G37", file, suite: GATEWAY, what: "a spent day still serves", find: `    if (this.#spent >= this.dailyMicroUsd) return`, replace: `    if (false) return` });
}

// ---------------------------------------------------------------- enclave/skill-base
{
  const file = "enclave/skill-base/src/split.ts";
  add({ guard: "G38", file, suite: SKILL, what: "a split that does not add up to 10,000 bps accepted", find: `  if (bps.creator < 0 || bps.operator < 0 || bps.platform < 0 || bps.creator + bps.operator + bps.platform !== 10_000) {`, replace: `  if (bps.creator < 0 || bps.operator < 0 || bps.platform < 0) {` });
  add({ guard: "G38", file, suite: SKILL, what: "the platform's part rounded down too (the dust lost)", find: `  return { creator, operator, platform: total - creator - operator };`, replace: `  return { creator, operator, platform: (total * BigInt(bps.platform)) / 10_000n };` });
  add({ guard: "G38", file, suite: SKILL, what: "a negative amount split", find: `  if (total < 0n) throw new SplitError("negative amount");`, replace: `  if (false) throw new SplitError("negative amount");` });
  add({ guard: "G38", file, suite: SKILL, what: "a net base below zero", find: `  return gross > costs ? gross - costs : 0n;`, replace: `  return gross - costs;` });
  add({ guard: "G39", file, suite: SKILL, what: "a payment queued twice while pending", find: `    if (this.#done.has(job.paymentTx) || this.#queue.some((j) => j.paymentTx === job.paymentTx) || this.#failed.some((f) => f.job.paymentTx === job.paymentTx)) return;`, replace: `    if (this.#done.has(job.paymentTx)) return;` });
  add({ guard: "G39", file, suite: SKILL, what: "a payment split again after it was done", find: `    if (this.#done.has(job.paymentTx) || this.#queue.some((j) => j.paymentTx === job.paymentTx) || this.#failed.some((f) => f.job.paymentTx === job.paymentTx)) return;`, replace: `    if (this.#queue.some((j) => j.paymentTx === job.paymentTx) || this.#failed.some((f) => f.job.paymentTx === job.paymentTx)) return;` });
}
{
  const file = "enclave/skill-base/src/credit.ts";
  add({ guard: "G40", file, suite: SKILL, what: "a credit signed by any key accepted", find: `    if (!signer.ok || signer.signer !== this.#machine) return`, replace: `    if (!signer.ok) return` });
  add({ guard: "G40", file, suite: SKILL, what: "a credit for another skill or version accepted", equivalent: "a credit is looked up in this machine's own book first (`this.#credits.get(fields.id)`: unknown → refused), and a book only holds the credits it issued, all for its own skill and version, signed by its own key; so no token that passes the signature and the look-up can name another skill or version. The check stays as a second guard", find: `    if (fields.skill !== this.#skill || fields.version !== this.#version) return`, replace: `    if (false) return` });
  add({ guard: "G40", file, suite: SKILL, what: "a credit without the payer's proof accepted", find: `    if (request.proof === undefined) return { refused: "credit proof required" };`, replace: `    if (false) return { refused: "credit proof required" };` });
  add({ guard: "G40", file, suite: SKILL, what: "another payer's proof accepted", find: `    if (!proofSigner.ok || proofSigner.signer !== fields.payer) return`, replace: `    if (!proofSigner.ok) return` });
  add({ guard: "G40", file, suite: SKILL, what: "a spent credit used again", find: `    if (credit.state === "used") return`, replace: `    if (false) return` });
  add({ guard: "G40", file, suite: SKILL, what: "a credit held by another call used at once", find: `    if (credit.state === "held") return`, replace: `    if (false) return` });
}
{
  const file = "enclave/skill-base/src/gate.ts";
  add({ guard: "G41", file, suite: SKILL, what: "a per-call payment starts whatever its window", find: `    if (context.payer !== null && !context.viaCredit && route.timeLeftMs() < this.#budgetMs) {`, replace: `    if (false) {` });
  add({ guard: "G41", file, suite: SKILL, what: "a credit's call refused by the per-call window", find: `    if (context.payer !== null && !context.viaCredit && route.timeLeftMs() < this.#budgetMs) {`, replace: `    if (context.payer !== null && route.timeLeftMs() < this.#budgetMs) {` });
  add({ guard: "G41", file, suite: SKILL, what: "a queued call starts whatever time is left", find: `      if (queued && route.timeLeftMs() < this.#budgetMs) {`, replace: `      if (false) {` });
}
{
  const file = "enclave/skill-base/src/compose.ts";
  add({ guard: "G42", file, suite: SKILL, what: "the worker built with a network", find: `networkNone: true, environment: workerEnv`, replace: `networkNone: false, environment: workerEnv` });
  add({ guard: "G42", file, suite: SKILL, what: "a $ allowed in the worker's environment", find: `    if (value.includes("$")) throw new ComposeError(`, replace: `    if (false) throw new ComposeError(` });
}

// ---------------------------------------------------------------- enclave/deploy
{
  const file = "enclave/deploy/src/skillComposeCheck.ts";
  add({ guard: "G43", file, suite: DEPLOY, what: "the worker's network_mode not checked", find: `    if (worker["network_mode"] !== "none") errors.push("worker: network_mode must be none (I3)");`, replace: `    if (false) errors.push("worker: network_mode must be none (I3)");` });
  add({ guard: "G43", file, suite: DEPLOY, what: "a writable worker root accepted", find: `    if (worker["read_only"] !== true) errors.push(`, replace: `    if (false) errors.push(` });
  add({ guard: "G43", file, suite: DEPLOY, what: "cap_drop ALL not required", find: `    if (!sameJson(worker["cap_drop"], ["ALL"])) errors.push(`, replace: `    if (false) errors.push(` });
  add({ guard: "G43", file, suite: DEPLOY, what: "other worker volumes accepted", find: `    if (!sameJson(worker["volumes"], [...WORKER_VOLUMES])) errors.push(`, replace: `    if (false) errors.push(` });
  add({ guard: "G43", file, suite: DEPLOY, what: "a $ in the worker's environment accepted", find: `    if (typeof value !== "string" || value.includes("$")) errors.push("worker: no secret`, replace: `    if (typeof value !== "string") errors.push("worker: no secret` });
  add({ guard: "G43", file, suite: DEPLOY, what: "worker keys outside the allowlist accepted", find: `    for (const key of Object.keys(worker)) if (!WORKER_KEYS.has(key)) errors.push(`, replace: `    for (const key of Object.keys(worker)) if (false) errors.push(` });
  add({ guard: "G43", file, suite: DEPLOY, what: "another worker user accepted", find: `    if (worker["user"] !== \`\${SUPERVISOR_UID}:\${SUPERVISOR_UID}\`) errors.push(`, replace: `    if (false) errors.push(` });
  add({ guard: "G43", file, suite: DEPLOY, what: "the worker's capabilities not checked", find: `    if (!Array.isArray(added) || [...added].sort().join(",") !== WORKER_CAPS.join(",")) errors.push(`, replace: `    if (false) errors.push(` });
}
{
  const file = "enclave/deploy/src/composeCheck.ts";
  add({ guard: "G44", file, suite: DEPLOY, what: "escape keys (cap_add, devices, …) accepted", find: `  for (const key of ESCAPE_KEYS) if (key in s) errors.push(`, replace: `  for (const key of ESCAPE_KEYS) if (false) errors.push(` });
  add({ guard: "G44", file, suite: DEPLOY, what: "privileged other than false accepted (allowlist half)", find: `  if ("privileged" in s && s["privileged"] !== false) errors.push(`, replace: `  if (false) errors.push(` });
  add({ guard: "G44", file, suite: DEPLOY, what: "a network_mode other than none accepted (allowlist half)", find: `  if ("network_mode" in s && s["network_mode"] !== "none") errors.push(`, replace: `  if (false) errors.push(` });
  add({ guard: "G44", file, suite: DEPLOY, what: "an image not pinned by digest accepted", find: `    if (typeof image !== "string" || !DIGEST_PINNED.test(image)) errors.push(`, replace: `    if (typeof image !== "string") errors.push(` });
  add({ guard: "G44", file, suite: DEPLOY, what: "a service without security_opt accepted", find: `  if (!("security_opt" in s)) errors.push(`, replace: `  if (false) errors.push(` });
  add({ guard: "G44", file, suite: DEPLOY, what: "a dev-box service accepted", find: `    if (name === "dev-box") errors.push(`, replace: `    if (false) errors.push(` });
  add({ guard: "G44", file, suite: DEPLOY, what: "port 22 no longer refused by the SSH check", find: `    if (publishesSsh(s["ports"])) errors.push(`, replace: `    if (false) errors.push(` });
  add({ guard: "G44", file, suite: DEPLOY, what: "host bind mounts accepted", find: `    else for (const v of volumes) if (!allowedVolume(v)) errors.push(`, replace: `    else for (const v of volumes) if (false) errors.push(` });
  add({ guard: "G45", file, suite: DEPLOY, what: "public logs accepted", find: `  if (doc["public_logs"] !== false) errors.push(`, replace: `  if (false) errors.push(` });
  add({ guard: "G45", file, suite: DEPLOY, what: "public sysinfo accepted", find: `  if (doc["public_sysinfo"] !== false) errors.push(`, replace: `  if (false) errors.push(` });
  add({ guard: "G45", file, suite: DEPLOY, what: "any pre-launch script with a hash accepted", find: `    if (hash === null || !allowed.includes(hash)) errors.push(`, replace: `    if (hash === null) errors.push(` });
}

// ---------------------------------------------------------------- enclave/fleet-host
{
  const file = "enclave/fleet-host/src/host/fleetHost.ts";
  add({ guard: "G46", file, suite: FLEET, what: "a launch signed for another host accepted", find: `    if (lower(auth.host) !== hostAddress) throw`, replace: `    if (false) throw` });
  add({ guard: "G46", file, suite: FLEET, what: "a signature expiring this very second accepted (<= to <)", find: `    if (auth.expiresAt <= now) throw`, replace: `    if (auth.expiresAt < now) throw` });
  add({ guard: "G46", file, suite: FLEET, what: "an expired signature accepted", find: `    if (auth.expiresAt <= now) throw`, replace: `    if (false) throw` });
  add({ guard: "G46", file, suite: FLEET, what: "a signature valid for longer than 10 minutes accepted", find: `    if (auth.expiresAt > now + LAUNCH_AUTH_MAX_VALIDITY_SECONDS) throw`, replace: `    if (false) throw` });
  add({ guard: "G46", file, suite: FLEET, what: "a used signature not refused at its check", find: `    if (usedLaunches.has(id)) throw new HostError("unauthorized", "this signed launch was already used: launch again", 401);\n    if (usedLaunches.size`, replace: `    if (false) throw new HostError("unauthorized", "this signed launch was already used: launch again", 401);\n    if (usedLaunches.size` });
  add({ guard: "G46", file, suite: FLEET, what: "a used signature not refused after the await (two at once)", find: `      if (usedLaunches.has(signed.id)) throw`, replace: `      if (false) throw` });
  add({ guard: "G46", file, suite: FLEET, what: "a used signature not marked", find: `      usedLaunches.set(signed.id, signed.expiresAt);`, replace: `      void 0;` });
  add({ guard: "G46", file, suite: FLEET, what: "a bad signature accepted", find: `      if (!verifyOwnerSignature(key, message, auth.signature as Hex)) {`, replace: `      if (false) {` });
  add({ guard: "G46", file, suite: FLEET, what: "an unsigned launch accepted", find: `      if (authRequired) throw new HostError("unauthorized", "a launch must be signed`, replace: `      if (false) throw new HostError("unauthorized", "a launch must be signed` });
  add({ guard: "G46", file, suite: FLEET, what: "an owner account with a key list accepted", find: `      if (key.keyType === "other") return new HostError(`, replace: `      if (false) return new HostError(` });
  add({ guard: "G47", file, suite: FLEET, what: "an owner outside the allowlist launches", find: `    if (ownerAllowlist !== null && !ownerAllowlist.has(req.ownerAccount)) {`, replace: `    if (false) {` });
  add({ guard: "G47", file, suite: FLEET, what: "one more live agent per owner than the cap", find: `    if (taken.filter((a) => a.ownerAccount === req.ownerAccount).length >= maxPerOwner) {`, replace: `    if (taken.filter((a) => a.ownerAccount === req.ownerAccount).length > maxPerOwner) {` });
  add({ guard: "G47", file, suite: FLEET, what: "an owner's share of the minute not limited", find: `    if (ownerCount >= perOwnerPerMinute) {`, replace: `    if (false) {` });
  add({ guard: "G48", file, suite: FLEET, what: "a vault owned by another account than the signer accepted", find: `    if (key !== null && !ownerIsAccount(owner, req.ownerAccount, key)) {`, replace: `    if (false) {` });
}
add({ guard: "G48", file: "enclave/fleet-host/src/host/launchAuth.ts", suite: FLEET, what: "any EVM alias counts as the owner account", find: `  return o === lower(toLongZeroAddress(accountId)) || (key.evmAddress !== null && o === key.evmAddress);`, replace: `  return o === lower(toLongZeroAddress(accountId)) || key.evmAddress !== null;` });

// ---------------------------------------------------------------- services/api
{
  const file = "services/api/src/settlementAudit.ts";
  add({ guard: "G49", file, suite: API, what: "a failed transaction's transfers counted", find: `        if (t.result !== "SUCCESS") continue;`, replace: `        if (false) continue;` });
  add({ guard: "G49", file, suite: API, what: "another token's transfers counted", find: `          if (move.token_id !== this.#tokenId || amount === null || amount === 0n) continue;`, replace: `          if (amount === null || amount === 0n) continue;` });
  add({ guard: "G49", file, suite: API, what: "the lines of one transaction not summed (a pack over-claimed)", find: `      if (counted + line.amount > credited) return`, replace: `      if (line.amount > credited) return` });
  add({ guard: "G49", file, suite: API, what: "the payer's debit not summed across lines", find: `      if (payer === null || before + line.amount > paid) return`, replace: `      if (payer === null || line.amount > paid) return` });
  add({ guard: "G49", file, suite: API, what: "the payer's debit not checked", find: `      if (payer === null || before + line.amount > paid) return`, replace: `      if (payer === null) return` });
  add({ guard: "G49", file, suite: API, what: "a settlement missing after the grace stays pending", find: `      if ((known?.missesAfterGrace ?? 0) > 0) return all({ status: "refused"`, replace: `      if (false) return all({ status: "refused"` });
  add({ guard: "G49", file, suite: API, what: "a failed settlement not refused as such", find: `    if (!seen.success) return all({ status: "refused"`, replace: `    if (false) return all({ status: "refused"` });
}
{
  const file = "services/api/src/classify.ts";
  add({ guard: "G50", file, suite: API, what: "a team member's agent counted as external", find: `    const ourReason = rules.ours.get(line.payer) ?? rules.ours.get(effective);`, replace: `    const ourReason = rules.ours.get(line.payer);` });
  add({ guard: "G50", file, suite: API, what: "the demo runner's agents counted as external", find: `    if (rules.demoRunner.has(line.payer) || rules.demoRunner.has(effective)) {`, replace: `    if (rules.demoRunner.has(line.payer)) {` });
  add({ guard: "G50", file, suite: API, what: "a partly used grant not counted", find: `      const take = left < line.amount - funded ? left : line.amount - funded;`, replace: `      const take = left < line.amount - funded ? 0n : line.amount - funded;` });
  add({ guard: "G50", file, suite: API, what: "the owner's grant not used for its agents' payments", find: `    for (const holder of effective === line.payer ? [line.payer] : [line.payer, effective]) {`, replace: `    for (const holder of [line.payer]) {` });
}
{
  const file = "services/api/src/faucetFollow.ts";
  add({ guard: "G51", file, suite: API, what: "faucet money followed one hop only", find: `      if (f.depth >= maxHops) continue;`, replace: `      if (f.depth >= 1) continue;` });
  add({ guard: "G51", file, suite: API, what: "more than the grant marked as funded", find: `      const amount = min(transfer.amount, cap);`, replace: `      const amount = transfer.amount;` });
  add({ guard: "G51", file, suite: API, what: "a machine passes on more taint than it received", find: `      const cap = through ? min(held, (received.get(sender) ?? 0n) - (passed.get(sender) ?? 0n)) : held;`, replace: `      const cap = held;` });
}

// ---------------------------------------------------------------- services/verifier
{
  const file = "services/verifier/src/verify.ts";
  add({ guard: "G52", file, suite: VERIFIER, what: "a published imageId that differs no longer rejects", find: `    if (imageIdMatches === false || packageHashMatches === false || manifestImage === "differs") {`, replace: `    if (packageHashMatches === false || manifestImage === "differs") {` });
  add({ guard: "G52", file, suite: VERIFIER, what: "a published packageHash that differs no longer rejects", find: `    if (imageIdMatches === false || packageHashMatches === false || manifestImage === "differs") {`, replace: `    if (imageIdMatches === false || manifestImage === "differs") {` });
  add({ guard: "G52", file, suite: VERIFIER, what: "a manifest image that differs no longer rejects", find: `    if (imageIdMatches === false || packageHashMatches === false || manifestImage === "differs") {`, replace: `    if (imageIdMatches === false || packageHashMatches === false) {` });
  add({ guard: "G52", file, suite: VERIFIER, what: "no imageId computed counts as a match", find: `    const imageIdMatches = published === null ? null : imageId !== null && imageId === published.imageId.toLowerCase();`, replace: `    const imageIdMatches = published === null ? null : imageId === null || imageId === published.imageId.toLowerCase();` });
  add({ guard: "G52", file, suite: VERIFIER, what: "a worker image not pinned by digest counts as built", equivalent: "`manifestImageCheck` gets the worker image only when it was pushed (`pushed ? workerImage : null`), and a pushed image is always a pinned `repo@sha256:<digest>`: the Docker builder returns that form when it pushes (`src/docker.ts`), and a reused image must pass `readPinned`'s `PINNED_REF`. So no reachable worker image lacks `@sha256:` here; the test stays as a second guard", find: `  if (workerImage === null || !workerImage.includes("@sha256:")) return "not-built";`, replace: `  if (workerImage === null) return "not-built";` });
}

// ---------------------------------------------------------------- services/faucet, services/demo-runner
{
  const file = "services/faucet/src/app.ts";
  add({ guard: "G53", file, suite: FAUCET, what: "a recent grant to this device, address or client ignored", find: `      if (recent.length > 0) {`, replace: `      if (false) {` });
  add({ guard: "G53", file, suite: FAUCET, what: "one more grant per network than the limit", find: `      if (networkGrants.length >= options.perNetwork) {`, replace: `      if (networkGrants.length > options.perNetwork) {` });
  add({ guard: "G53", file, suite: FAUCET, what: "the day's USDC total not checked", find: `      if (today.grants + 1 > options.dailyGrants || BigInt(today.usdc) + options.usdc > options.dailyUsdc) {`, replace: `      if (today.grants + 1 > options.dailyGrants) {` });
  add({ guard: "G53", file, suite: FAUCET, what: "only the client key remembered (not the address or device)", find: `      for (const k of keys) limits.last[k] = t;`, replace: `      for (const k of keys.slice(0, 1)) limits.last[k] = t;` });
  add({ guard: "G53", file, suite: FAUCET, what: "a long-zero address served", find: `    if (/^0x0{24}/.test(to)) return c.json(`, replace: `    if (false) return c.json(` });
}
{
  const file = "services/demo-runner/src/budget.ts";
  add({ guard: "G54", file, suite: DEMO, what: "the configured total not capped by the hard maximum", find: `daily: options.total < MAX_TOTAL_USDC ? options.total : MAX_TOTAL_USDC };`, replace: `daily: options.total };` });
  add({ guard: "G54", file, suite: DEMO, what: "the hard maximum ten times higher", find: `export const MAX_TOTAL_USDC = 2_000_000n;`, replace: `export const MAX_TOTAL_USDC = 20_000_000n;` });
}

// ---------------------------------------------------------------- contracts (Foundry unit tests)
{
  const file = "contracts/src/AgentVault.sol";
  add({ guard: "G55", file, suite: FORGE, what: "the per-operation maximum removed", find: `        require(amount <= l.maxPerOp, "AgentVault: over per-operation max");`, replace: `        require(true, "AgentVault: over per-operation max");` });
  add({ guard: "G55", file, suite: FORGE, what: "a paused vault still spends", find: `        require(!paused, "AgentVault: vault paused");`, replace: `        require(true, "AgentVault: vault paused");` });
  add({ guard: "G55", file, suite: FORGE, what: "a spend at the end date accepted (< to <=)", find: `        require(block.timestamp < endsAt, "AgentVault: past end date");`, replace: `        require(block.timestamp <= endsAt, "AgentVault: past end date");` });
  add({ guard: "G55", file, suite: FORGE, what: "a single operation over the daily cap counted only by the window", find: `            amount <= l.dailyCap && _windowTotal(_spent[token], hour) + amount <= l.dailyCap,`, replace: `            _windowTotal(_spent[token], hour) + amount <= l.dailyCap,` });
  add({ guard: "G56", file, suite: FORGE, what: "the route's price floor ignored (any non-zero minimum)", find: `            amountOutMin != 0 && amountOutMin >= (amountIn * r.minRate) / 1e18, "AgentVault: minimum output too low"`, replace: `            amountOutMin != 0, "AgentVault: minimum output too low"` });
  add({ guard: "G57", file, suite: FORGE, what: "a certificate citing another vault accepted", find: `        require(cert.vault == address(this), "AgentVault: certificate cites another vault");`, replace: `        require(true, "AgentVault: certificate cites another vault");` });
  add({ guard: "G57", file, suite: FORGE, what: "a certificate signed by any key accepted", find: `            host != address(0) && registry.isAdmittedRoleId(host, Roles.FLEET_HOST),`, replace: `            host != address(0),` });
}
add({ guard: "G58", file: "contracts/src/EnclaveRegistry.sol", suite: FORGE, what: "an expired admission still counts", find: `        return _admissions[key][roleId].expiresAt > block.timestamp && isAdmittedIgnoringExpiry(key, roleId);`, replace: `        return isAdmittedIgnoringExpiry(key, roleId);` });
{
  const file = "contracts/src/ReceiptVotes.sol";
  add({ guard: "G59", file, suite: FORGE, what: "anyone votes with a receipt", find: `        require(msg.sender == receipt.payer, "ReceiptVotes: only the payer votes");`, replace: `        require(true, "ReceiptVotes: only the payer votes");` });
  add({ guard: "G59", file, suite: FORGE, what: "a gateway (non-skill) receipt votes", find: `        require(Roles.isSkillRole(receipt.role), "ReceiptVotes: not a skill receipt");`, replace: `        require(true, "ReceiptVotes: not a skill receipt");` });
  add({ guard: "G59", file, suite: FORGE, what: "a receipt of nothing paid votes", find: `        require(receipt.amount != 0, "ReceiptVotes: nothing paid");`, replace: `        require(true, "ReceiptVotes: nothing paid");` });
}

// ---------------------------------------------------------------- added after review (appended: ids are positional)
{
  const file = "packages/cli/src/bridge/auth.ts";
  add({ guard: "G60", file, suite: CLI, what: "any presented value accepted as the local token", find: `    for (const value of presented) ok = timingSafeEqual(expected, digest(value)) || ok;`, replace: `    for (const value of presented) ok = value !== "" || ok;` });
  add({ guard: "G60", file, suite: CLI, what: "a request with no token at all accepted", find: `    let ok = false;`, replace: `    let ok = presented.length === 0;` });
}
{
  const file = "packages/cli/src/bridge/proof.ts";
  add({ guard: "G61", file, suite: CLI, what: "the port dropped from the proof's HMAC (a relayed proof passes)", find: "update(`bridge-proof:127.0.0.1:${port}:${nonce}`)", replace: "update(`bridge-proof:127.0.0.1:${nonce}`)" });
  add({ guard: "G61", file, suite: CLI, what: "any well-formed proof accepted", find: `  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(proof, "hex"));`, replace: `  return true;` });
}
{
  const file = "contracts/src/EnclaveRegistry.sol";
  add({ guard: "G62", file, suite: FORGE, what: "route A: REPORTDATA not bound to the key, HPKE key and role", find: `        require(report.reportDataHead == reportDataFor(key, hpkeKey, role), "EnclaveRegistry: REPORTDATA does not bind this key");`, replace: `        require(true, "EnclaveRegistry: REPORTDATA does not bind this key");` });
  add({ guard: "G62", file, suite: FORGE, what: "route A: any system image accepted", find: `        require(osAllowed[computeOsId(report.mrTd, report.rtMr1, report.rtMr2)], "EnclaveRegistry: system image not allowed");`, replace: `        require(true, "EnclaveRegistry: system image not allowed");` });
  add({ guard: "G62", file, suite: FORGE, what: "route A: a TD in debug mode accepted", find: `        require(!report.debug, "EnclaveRegistry: TD in debug mode");`, replace: `        require(true, "EnclaveRegistry: TD in debug mode");` });
  add({ guard: "G62", file, suite: FORGE, what: "route A: any TCB status accepted", find: `        require((acceptedTcbStatuses >> report.tcbStatus) & 1 == 1, "EnclaveRegistry: TCB status not accepted");`, replace: `        require(true, "EnclaveRegistry: TCB status not accepted");` });
  add({ guard: "G62", file, suite: FORGE, what: "route B: an admission signed by any key accepted", find: `        require(signer != address(0) && isVerifier[signer], "EnclaveRegistry: not signed by an allowed verifier");`, replace: `        require(signer != address(0), "EnclaveRegistry: not signed by an allowed verifier");` });
  add({ guard: "G62", file, suite: FORGE, what: "route B: an admission signed for another registry accepted", find: `        require(attested.registry == address(this), "EnclaveRegistry: admission signed for another registry");`, replace: `        require(true, "EnclaveRegistry: admission signed for another registry");` });
  add({ guard: "G62", file, suite: FORGE, what: "route B: the same signed admission used twice", find: `        require(!attestationUsed[digest], "EnclaveRegistry: admission already used");`, replace: `        require(true, "EnclaveRegistry: admission already used");` });
  add({ guard: "G62", file, suite: FORGE, what: "both routes: an image not allowed for the role admitted", find: `        require(imageAllowedNow(roleId, a.imageId), "EnclaveRegistry: image not allowed for this role");`, replace: `        require(true, "EnclaveRegistry: image not allowed for this role");` });
  add({ guard: "G62", file, suite: FORGE, what: "both routes: the same quote used twice", find: `        require(!quoteUsed[a.quoteHash], "EnclaveRegistry: quote already used");`, replace: `        require(true, "EnclaveRegistry: quote already used");` });
}
{
  const file = "contracts/src/AgentVault.sol";
  add({ guard: "G63", file, suite: FORGE, what: "kill() leaves the vault alive", find: `        killed = true;\n        emit Killed(msg.sender);`, replace: `        killed = false;\n        emit Killed(msg.sender);` });
  add({ guard: "G63", file, suite: FORGE, what: "a killed vault's agent still acts", find: `        require(msg.sender == agent, "AgentVault: only the registered agent");\n        require(!killed, "AgentVault: vault killed");`, replace: `        require(msg.sender == agent, "AgentVault: only the registered agent");\n        require(true, "AgentVault: vault killed");` });
}

/**
 * The mutants that survived the first run (results-before.json) and the test written to kill each
 * (its name starts with the mutant's id). Ids are positional: new mutants are appended at the end.
 */
const KILLED_BY: Record<string, string> = {
  M003: "packages/cli/test/mutationKills.test.ts",
  M004: "packages/cli/test/mutationKills.test.ts",
  M006: "packages/cli/test/mutationKills.test.ts",
  M010: "packages/cli/test/mutationKills.test.ts",
  M011: "packages/cli/test/mutationKills.test.ts",
  M022: "packages/cli/test/mutationKills.test.ts",
  M024: "packages/cli/test/mutationKills.test.ts",
  M026: "packages/cli/test/mutationKills.test.ts",
  M037: "packages/cli/test/mutationKills.test.ts",
  M014: "packages/cli/test/bridge.test.ts",
  M015: "packages/cli/test/bridge.test.ts",
  M029: "packages/cli/test/invariants.test.ts",
  M060: "packages/sdk/test/mutationKills.test.ts",
  M066: "packages/sdk/test/mutationKills.test.ts",
  M075: "enclave/kit/test/mutationKills.test.ts",
  M076: "enclave/kit/test/mutationKills.test.ts",
  M077: "enclave/kit/test/mutationKills.test.ts",
  M079: "enclave/kit/test/mutationKills.test.ts",
  M084: "enclave/kit/test/mutationKills.test.ts",
  M091: "enclave/kit/test/mutationKills.test.ts",
  M097: "enclave/kit/test/mutationKills.test.ts",
  M098: "enclave/gateway/test/mutationKills.test.ts",
  M099: "enclave/gateway/test/mutationKills.test.ts",
  M100: "enclave/gateway/test/mutationKills.test.ts",
  M102: "enclave/gateway/test/mutationKills.test.ts",
  M110: "enclave/gateway/test/mutationKills.test.ts",
  M113: "enclave/skill-base/test/mutationKills.test.ts",
  M124: "enclave/skill-base/test/mutationKills.test.ts",
  M128: "enclave/deploy/test/mutationKills.test.ts",
  M129: "enclave/deploy/test/mutationKills.test.ts",
  M130: "enclave/deploy/test/mutationKills.test.ts",
  M132: "enclave/deploy/test/mutationKills.test.ts",
  M152: "enclave/fleet-host/test/mutationKills.test.ts",
  M170: "services/api/test/mutationKills.test.ts",
  M179: "services/verifier/test/mutationKills.test.ts",
  M191: "contracts/test/MutationKills.t.sol",
};
for (const m of list) {
  const test = KILLED_BY[m.id];
  if (test !== undefined) m.killedBy = test;
}

export const MUTANTS: Mutant[] = list;
