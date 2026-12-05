/**
 * The admission of a machine (spec S2 § 3; ARCHITECTURE F1), run by the operator outside the
 * enclave. Every check runs before anything is sent; `dryRun` sends nothing at all.
 *
 * 1. Read the machine's `/attestation` (in the clear).
 * 2. Check it offline: REPORTDATA binds its address, HPKE key and role (in the document and in the
 *    quote's TD report); a TDX quote, not a debug TD; dstack 0.6.6; the app-compose it serves is
 *    the one measured (sha256 = compose hash) and passes the I14 checks (for `skill:<id>`, the skill
 *    machine's own checks too, and the compose hash must be the one the operator built from the
 *    skill's registered inputs: `expectedComposeHash`, required for a skill); for route A, MRCONFIGID
 *    binds that compose hash; for route C, the event log replays to the quote's RTMR3 and its
 *    `compose-hash` event is that hash (checked again on the verified quote before signing).
 * 3. Compute `osId = keccak256(MRTD ‖ RTMR1 ‖ RTMR2)` and `imageId = keccak256(MRTD ‖ RTMR0 ‖ RTMR1 ‖
 *    RTMR2 ‖ composeHash)` (contracts/README.md) and read on chain that both are allowed now
 *    (`imageAllowedNow`: for a skill, a version with this image is still verified or flagged), and
 *    that the quote was never used: a quote admits once, either route (a renewal needs a new one,
 *    `POST /attestation/renew` on the machine).
 * 4. Fund the machine: 25 HBAR to its EVM address (this creates its hollow account; the machine
 *    writes the 25 HBAR as its HBAR cost in its own ledger).
 * 5. Admit: route A, `EnclaveRegistry.admit(quote, role, address, hpkeKey)` in one jumbo
 *    transaction (Automata's DCAP verifier on chain); route C, the quote is verified off chain
 *    (`@phala/dcap-qvl`), the raw proof is published on the HCS `machines` topic, the verifier key
 *    signs the EIP-712 `Admission` (bound to this registry's address, never earlier than the key's
 *    current end), and anyone sends `admitAttested`. Sending gives no right over the key: the
 *    machine names its operator itself (`setOperator`, its `MACHINE_OPERATOR` setting).
 * 6. Publish the proof (route A too) and the verdict on `machines` when the topic is set.
 * 7. ERC-8004: the machine registers its own identity once admitted (its key must own it, so that
 *    its `agentWallet` is its `payTo`, I16); the script waits for it and checks the wallet.
 */
import { BRAND, bytesToBase64, encodeHcsMessage, HEDERA_TESTNET_CHAIN_ID, MachinesTopicMessageSchema, parseEntityId, publicMachineUrl, quoteKey } from "@am/sdk";
import { AttestationDocumentSchema, composeHashFromEventLog, composeHashFromMrConfigId, parseTdxQuote, reportDataFor, reportDataMatches, type AttestationDocument, type TdReport } from "@am/enclave-kit";
import { concat, hexToBytes, keccak256, sha256, stringToBytes, type Hex } from "viem";
import { checkAppCompose } from "./composeCheck.ts";
import { DSTACK_IMAGE } from "./phala.ts";

/** 25 HBAR: the machine's account and its HCS fees until 10/12 (≈ 1 600 messages, spec S2 § 3). */
export const MACHINE_FUNDING_TINYBARS = 2_500_000_000n;
export const EXPECTED_DSTACK = "0.6.6";
/** An admission lasts 8 days (spec S1 § 1); route C signatures may not go further. */
export const ADMISSION_SECONDS = 8 * 86_400;
/** TCB statuses the contract accepts by default (0, 1, 2): route C applies the same rule off chain. */
export const ACCEPTED_TCB_STATUSES = ["UpToDate", "SWHardeningNeeded", "ConfigurationAndSWHardeningNeeded"] as const;

export type Route = "A" | "C";
export type Check = { name: string; ok: boolean; detail: string };
export type Step = { name: string; detail: string; hbar?: string };

export type AdmissionPlan = {
  machine: { url: string; role: string; address: `0x${string}`; hpkePublicKey: Hex; composeHash: Hex; dstack: string; account: string | null; agentId: string | null; operator: string | null };
  route: Route;
  vmSize: string;
  measurements: Pick<TdReport, "mrTd" | "rtMr0" | "rtMr1" | "rtMr2" | "rtMr3" | "mrConfigId" | "debug"> | null;
  osId: Hex | null;
  imageId: Hex | null;
  quoteHash: Hex;
  alreadyAdmitted: boolean;
  /** The current admission's end (unix seconds), 0 if none. */
  admittedUntil: number;
  /** An admission is sent (not admitted yet, or `renew`). */
  admits: boolean;
  checks: Check[];
  steps: Step[];
  ok: boolean;
};

/** The read-only chain and mirror calls of the admission. */
export interface AdmissionReads {
  osAllowed(osId: Hex): Promise<boolean>;
  /** `imageAllowedNow(roleId, imageId)`: the image and its system image allowed, and for a skill a version still verified or flagged. */
  imageAllowed(role: string, imageId: Hex): Promise<boolean>;
  /** `quoteUsed(quoteKey(quote))`: a quote admits once, either route (REGISTRY-2). */
  quoteUsed(quoteHash: Hex): Promise<boolean>;
  /** `operatorOf(key)` (null when none). */
  operatorOf(address: string): Promise<string | null>;
  isAdmitted(address: string, role: string): Promise<boolean>;
  /** The admission's end (unix seconds), 0 if none. */
  admissionExpiry(address: string, role: string): Promise<number>;
  /** The machine's account, once funded. */
  accountOf(evmAddress: string): Promise<string | null>;
  /** The ERC-8004 agent wallet of an identity. */
  agentWalletOf(agentId: bigint): Promise<string | null>;
}

/** The transactions of the admission (the operator's and, route C, the verifier's keys). */
export interface AdmissionWrites {
  fund(evmAddress: string, tinybars: bigint): Promise<{ txId: string }>;
  publish(topicId: string, message: Uint8Array): Promise<{ sequenceNumber: number; txId: string }>;
  admitRouteA(input: { quote: Hex; role: string; address: `0x${string}`; hpkeKey: Hex }): Promise<{ txHash: Hex }>;
  admitRouteC(input: { attested: AttestedAdmission; signature: Hex }): Promise<{ txHash: Hex }>;
  /** Frees the network clients once the admission is over, so the command can exit (test doubles need none). */
  close?(): void;
}

/** The measurements of a verified quote's TD report. */
export type VerifiedMeasurements = Pick<TdReport, "mrTd" | "rtMr0" | "rtMr1" | "rtMr2" | "rtMr3">;

/** Route C: the off-chain quote verification (`@phala/dcap-qvl` against Phala's PCCS). */
export interface QuoteVerifier {
  /** The TCB status, REPORTDATA and measurements of the verified TD report (never the unverified parse). */
  verify(quote: Uint8Array): Promise<{ status: string; reportData: Hex; measurements: VerifiedMeasurements }>;
}

/** Route C: the verifier key that signs admissions (EIP-712). */
export interface AdmissionSigner {
  address: `0x${string}`;
  signTypedData(args: { domain: typeof ADMISSION_DOMAIN; types: typeof ADMISSION_TYPES; primaryType: "Admission"; message: AttestedAdmission }): Promise<Hex>;
}

/** `EnclaveRegistry.AttestedAdmission` (contracts/README.md, route C). */
export type AttestedAdmission = {
  key: `0x${string}`;
  role: string;
  hpkeKey: Hex;
  imageId: Hex;
  quoteHash: Hex;
  hcsTopic: bigint;
  hcsSequence: bigint;
  expiresAt: bigint;
  /** The EnclaveRegistry the admission is for: a signed admission never works on another deployment. */
  registry: `0x${string}`;
};

export const ADMISSION_DOMAIN = { name: BRAND.name, version: "1", chainId: HEDERA_TESTNET_CHAIN_ID } as const;
export const ADMISSION_TYPES = {
  Admission: [
    { name: "key", type: "address" },
    { name: "role", type: "string" },
    { name: "hpkeKey", type: "bytes32" },
    { name: "imageId", type: "bytes32" },
    { name: "quoteHash", type: "bytes32" },
    { name: "hcsTopic", type: "uint64" },
    { name: "hcsSequence", type: "uint64" },
    { name: "expiresAt", type: "uint64" },
    { name: "registry", type: "address" },
  ],
} as const;

/** The EIP-712 type string, exactly `EnclaveRegistry.ADMISSION_TYPEHASH`'s preimage. */
export const ADMISSION_TYPE_STRING = `Admission(${ADMISSION_TYPES.Admission.map((f) => `${f.type} ${f.name}`).join(",")})`;

/** `keccak256(MRTD ‖ RTMR1 ‖ RTMR2)`: the system image (contracts/README.md). */
export function osIdOf(report: Pick<TdReport, "mrTd" | "rtMr1" | "rtMr2">): Hex {
  return keccak256(concat([report.mrTd, report.rtMr1, report.rtMr2]));
}

/** `keccak256(MRTD ‖ RTMR0 ‖ RTMR1 ‖ RTMR2 ‖ composeHash)`: the software image, one per VM size. */
export function imageIdOf(report: Pick<TdReport, "mrTd" | "rtMr0" | "rtMr1" | "rtMr2">, composeHash: Hex): Hex {
  return keccak256(concat([report.mrTd, report.rtMr0, report.rtMr1, report.rtMr2, composeHash]));
}

export class AdmissionError extends Error {
  override name = "AdmissionError";
}

/** Reads `/attestation` and parses it (never trusts it: the checks follow). */
export async function fetchAttestation(machineUrl: string, fetchFn: (url: string) => Promise<Response> = (u) => fetch(u)): Promise<AttestationDocument> {
  const response = await fetchFn(`${machineUrl.replace(/\/+$/, "")}/attestation`);
  if (!response.ok) throw new AdmissionError(`/attestation answered ${response.status}`);
  const parsed = AttestationDocumentSchema.safeParse(await response.json());
  if (!parsed.success) throw new AdmissionError(`/attestation is malformed: ${parsed.error.issues[0]?.path.join(".") ?? "?"}`);
  return parsed.data;
}

/** Asks the machine for a new quote over the same keys (`POST /attestation/renew`), and reads it. */
export async function renewQuote(machineUrl: string, fetchFn: (url: string, init?: RequestInit) => Promise<Response> = (u, i) => fetch(u, i)): Promise<AttestationDocument> {
  const response = await fetchFn(`${machineUrl.replace(/\/+$/, "")}/attestation/renew`, { method: "POST" });
  if (!response.ok) throw new AdmissionError(`/attestation/renew answered ${response.status}${response.headers.get("retry-after") ? ` (retry after ${response.headers.get("retry-after")} s)` : ""}`);
  const parsed = AttestationDocumentSchema.safeParse(await response.json());
  if (!parsed.success) throw new AdmissionError("/attestation/renew is malformed");
  return parsed.data;
}

export type PlanOptions = {
  machineUrl: string;
  role: string;
  route: Route;
  vmSize: string;
  reads?: AdmissionReads;
  /** Admit again although admitted now (a renewal before the end, with a new quote). */
  renew?: boolean;
  /** sha256 of pre-launch scripts the operator read and accepts (I14; none by default). */
  allowedPreLaunchScripts?: readonly string[];
  /**
   * The compose hash the operator built from the registered inputs (`@am/skill-base/compose`: the
   * gate image, the worker image the verifier built, the manifest's exact bytes, the gate config).
   * Required for a `skill:<id>` role (the check fails without it); compared for any role when given.
   */
  expectedComposeHash?: Hex;
};

/** Every check and the steps to come; nothing is sent. */
export async function planAdmission(doc: AttestationDocument, options: PlanOptions): Promise<AdmissionPlan> {
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  const quote = hexToBytes(doc.quote as Hex);
  // The contract's key of the quote (header, TD report and signature r): appended bytes or a flipped s do not
  // make a new quote, so route C signs the same key route A would store.
  let quoteHash: Hex = keccak256(quote);
  try {
    quoteHash = quoteKey(quote);
  } catch {
    // a quote without its signature (the kit's mock) keeps keccak256; one that is not TDX fails the check below
  }
  const composeHash = doc.composeHash as Hex;

  check("role", doc.role === options.role, `the machine serves role ${doc.role}; expected ${options.role}`);
  const expected = reportDataFor(doc.address, doc.hpkePublicKey as Hex, doc.role);
  check("reportdata", doc.reportData === expected, "REPORTDATA = sha256(address ‖ HPKE key ‖ role)");

  let report: TdReport | null = null;
  try {
    report = parseTdxQuote(quote);
    check("tdx-quote", true, `a TDX quote v${report.quoteVersion}`);
  } catch (error) {
    check("tdx-quote", false, error instanceof Error ? error.message : "not a TDX quote");
  }
  if (report) {
    check("quote-binds-keys", reportDataMatches(hexToBytes(report.reportData), expected), "the quote's REPORTDATA is the machine's, zero padded");
    check("not-debug", !report.debug, "the TD is not in debug mode");
  }
  check("dstack-version", doc.dstack === EXPECTED_DSTACK, `dstack ${doc.dstack}; only ${DSTACK_IMAGE} production is allowed (I14)`);

  const appCompose = doc.appCompose ?? null;
  if (appCompose === null) {
    check("compose-measured", false, "the machine does not serve its app-compose");
  } else {
    check("compose-measured", sha256(stringToBytes(appCompose)) === composeHash, "sha256(app-compose served) = the compose hash");
    const i14 = checkAppCompose(appCompose, { role: options.role, ...(options.allowedPreLaunchScripts ? { allowedPreLaunchScripts: options.allowedPreLaunchScripts } : {}) });
    check("compose-i14", i14.ok, i14.ok ? "no dev-box mark, logs and system information private, images pinned" : i14.errors.join("; "));
  }
  // a skill machine is admitted only for the compose built from its registered inputs
  const isSkill = options.role.startsWith("skill:") || doc.role.startsWith("skill:");
  if (options.expectedComposeHash !== undefined || isSkill) {
    const expectedHash = options.expectedComposeHash?.toLowerCase() ?? null;
    if (expectedHash === null) check("compose-expected", false, "a skill machine is admitted only against the compose built from its registered inputs (--expected-compose <app-compose.json>)");
    else check("compose-expected", expectedHash === composeHash.toLowerCase(), expectedHash === composeHash.toLowerCase() ? "the compose hash is the one built from the registered inputs" : `the machine serves compose ${composeHash}, not the one built from the registered inputs (${expectedHash})`);
  }
  // route C: the compose hash that counts is the one RTMR3 measured (the machine's own claim proves nothing)
  let measuredCompose: Hex | null = null;
  if (report) {
    const bound = composeHashFromMrConfigId(report.mrConfigId);
    const ok = bound === composeHash;
    if (options.route === "A") check("mrconfigid", ok, ok ? "MRCONFIGID binds the compose hash" : "MRCONFIGID does not bind the compose hash: use route C");
    else {
      checks.push({ name: "mrconfigid", ok: true, detail: ok ? "MRCONFIGID binds the compose hash" : "MRCONFIGID holds no compose hash (route C checks RTMR3)" });
      try {
        measuredCompose = composeHashFromEventLog(doc.eventLog, report.rtMr3);
        const same = measuredCompose === composeHash.toLowerCase();
        check("rtmr3-compose", same, same ? "the event log replays to RTMR3 and its compose-hash event is the compose hash" : `RTMR3 measured compose ${measuredCompose}, not the one served`);
      } catch (error) {
        check("rtmr3-compose", false, error instanceof Error ? error.message : "the event log does not bind the compose hash");
      }
    }
  }

  const osId = report ? osIdOf(report) : null;
  const imageId = report && (options.route === "A" || measuredCompose !== null) ? imageIdOf(report, options.route === "A" ? composeHash : measuredCompose!) : null;
  let alreadyAdmitted = false;
  let admittedUntil = 0;
  let operator: string | null = null;
  let account: string | null = doc.account ?? null;
  if (options.reads && osId && imageId) {
    check("os-allowed", await options.reads.osAllowed(osId), `osId ${osId} allowed on EnclaveRegistry (dstack 0.6.6 production only)`);
    check("image-allowed", await options.reads.imageAllowed(doc.role, imageId), `imageId ${imageId} allowed now for ${doc.role} (VM size ${options.vmSize})`);
    alreadyAdmitted = await options.reads.isAdmitted(doc.address, doc.role);
    admittedUntil = await options.reads.admissionExpiry(doc.address, doc.role);
    operator = await options.reads.operatorOf(doc.address);
    account ??= await options.reads.accountOf(doc.address);
  }
  const admits = !alreadyAdmitted || options.renew === true;
  if (options.reads && admits) {
    const used = await options.reads.quoteUsed(quoteHash);
    check("quote-unused", !used, used ? "this quote was already used for an admission: ask the machine for a new one (POST /attestation/renew)" : "the quote was never used (a quote admits once)");
  }

  const steps: Step[] = [];
  if (account === null) steps.push({ name: "fund", detail: `send 25 HBAR to ${doc.address}: creates its hollow account; the machine writes it as its HBAR cost`, hbar: "25" });
  if (!admits) steps.push({ name: "admitted", detail: `already admitted until ${new Date(admittedUntil * 1000).toISOString()}: nothing to send (--renew to renew with a new quote)` });
  else if (options.route === "A") steps.push({ name: "admit-route-a", detail: "EnclaveRegistry.admit(quote, role, address, hpkeKey), one jumbo transaction (≈ 7 M gas, ≈ 12 HBAR, to measure at test S2)" });
  else {
    steps.push({ name: "verify-quote", detail: "verify the quote off chain with @phala/dcap-qvl (Phala PCCS), TCB status 0, 1 or 2" });
    steps.push({ name: "publish-proof", detail: "machine-proof on the HCS machines topic" });
    steps.push({ name: "admit-route-c", detail: "the verifier signs the EIP-712 Admission; admitAttested(attested, signature)" });
  }
  steps.push({ name: "publish-verdict", detail: "machine-verdict on the HCS machines topic (with the proof's sequence number)" });
  steps.push({ name: "operator", detail: operator === null ? "the machine names its operator itself once admitted (setOperator, its MACHINE_OPERATOR setting); none named yet" : `operator on EnclaveRegistry: ${operator}` });
  steps.push({ name: "erc8004", detail: "the machine registers its own ERC-8004 identity once admitted; its agentWallet must be its address" });

  return {
    machine: { url: options.machineUrl, role: doc.role, address: doc.address as `0x${string}`, hpkePublicKey: doc.hpkePublicKey as Hex, composeHash, dstack: doc.dstack, account, agentId: doc.erc8004.agentId, operator },
    route: options.route,
    vmSize: options.vmSize,
    measurements: report ? { mrTd: report.mrTd, rtMr0: report.rtMr0, rtMr1: report.rtMr1, rtMr2: report.rtMr2, rtMr3: report.rtMr3, mrConfigId: report.mrConfigId, debug: report.debug } : null,
    osId,
    imageId,
    quoteHash,
    alreadyAdmitted,
    admittedUntil,
    admits,
    checks,
    steps,
    ok: checks.every((c) => c.ok),
  };
}

/**
 * The `machine-proof` message (several HCS chunks: the quote is a few KB). `publicUrl` is the
 * machine's public URL (the `--machine` URL the admission read `/attestation` from): it is checked
 * again here with the sdk's `publicMachineUrl` and published in its normalized form only when it
 * is a public https host name (no http, IP address, user, query, port-only or special-use host such
 * as `localhost` or `.internal`); anything else is left out, never published.
 */
export function machineProofMessage(doc: AttestationDocument, vmSize: string, publicUrl?: string | null): Uint8Array {
  const eventLog = bytesToBase64(new TextEncoder().encode(JSON.stringify(doc.eventLog)));
  const url = publicUrl === undefined || publicUrl === null ? null : publicMachineUrl(publicUrl);
  return encodeHcsMessage(MachinesTopicMessageSchema, {
    v: 1,
    type: "machine-proof",
    role: doc.role,
    address: doc.address,
    hpkePublicKey: doc.hpkePublicKey,
    composeHash: doc.composeHash,
    quote: bytesToBase64(hexToBytes(doc.quote as Hex)),
    ...(eventLog.length <= 60_000 ? { eventLog } : {}),
    osImage: DSTACK_IMAGE,
    vmSize,
    ...(url !== null ? { publicUrl: url } : {}),
  });
}

export type RunOptions = {
  dryRun: boolean;
  reads: AdmissionReads;
  writes?: AdmissionWrites;
  verifier?: QuoteVerifier;
  signer?: AdmissionSigner;
  /** The HCS `machines` topic (`0.0.x`); route C needs it. */
  machinesTopic?: string;
  /** The EnclaveRegistry address (route C binds the signed admission to it). */
  enclaveRegistry?: `0x${string}`;
  /**
   * The machine's public URL for the `machine-proof` message (discovery only): the CLI passes
   * `publicMachineUrl(--machine)`; `machineProofMessage` checks it again and leaves out anything
   * that is not a public https host name.
   */
  publicUrl?: string | null;
  now?: () => number;
};

export type AdmissionResult = {
  dryRun: boolean;
  plan: AdmissionPlan;
  funded?: { txId: string; tinybars: string };
  proofSequence?: number;
  admission?: { route: Route; txHash: Hex; expiresAt: number };
  verdictSequence?: number;
};

/** Runs the plan: refuses if a check failed; sends nothing in a dry run. */
export async function runAdmission(doc: AttestationDocument, plan: AdmissionPlan, options: RunOptions): Promise<AdmissionResult> {
  if (!plan.ok) throw new AdmissionError(`refused: ${plan.checks.filter((c) => !c.ok).map((c) => `${c.name} (${c.detail})`).join(", ")}`);
  if (options.dryRun) return { dryRun: true, plan };
  const writes = options.writes;
  if (!writes) throw new AdmissionError("no keys to send transactions (OPERATOR_ID, OPERATOR_KEY)");
  const result: AdmissionResult = { dryRun: false, plan };
  const now = options.now ?? Date.now;

  // Route C: the quote is verified off chain first (nothing is published for a quote that fails).
  if (plan.admits && plan.route === "C") {
    if (!options.verifier || !options.signer || !options.machinesTopic || !options.enclaveRegistry || !plan.imageId) {
      throw new AdmissionError("route C needs the quote verifier, the verifier key (VERIFIER_KEY), the machines topic and the EnclaveRegistry address");
    }
    const verified = await options.verifier.verify(hexToBytes(doc.quote as Hex));
    if (!(ACCEPTED_TCB_STATUSES as readonly string[]).includes(verified.status)) throw new AdmissionError(`TCB status ${verified.status} is not accepted`);
    if (!reportDataMatches(hexToBytes(verified.reportData), doc.reportData as Hex)) throw new AdmissionError("the verified quote does not carry the machine's REPORTDATA");
    // the image is rebuilt from the verified report: its RTMR3 must replay the event log, whose
    // compose-hash event must be the compose checked above (I13, I14)
    let measured: Hex;
    try {
      measured = composeHashFromEventLog(doc.eventLog, verified.measurements.rtMr3);
    } catch (error) {
      throw new AdmissionError(`the verified quote does not measure the compose: ${error instanceof Error ? error.message : "event log refused"}`);
    }
    if (measured !== plan.machine.composeHash.toLowerCase()) throw new AdmissionError(`the verified RTMR3 measures compose ${measured}, not ${plan.machine.composeHash}`);
    const verifiedImageId = imageIdOf(verified.measurements, measured);
    if (verifiedImageId !== plan.imageId) throw new AdmissionError("the verified quote's measurements are not the planned image");
  }

  if (plan.machine.account === null) {
    const funded = await writes.fund(plan.machine.address, MACHINE_FUNDING_TINYBARS);
    result.funded = { txId: funded.txId, tinybars: MACHINE_FUNDING_TINYBARS.toString() };
  }

  if (options.machinesTopic && plan.admits) result.proofSequence = (await writes.publish(options.machinesTopic, machineProofMessage(doc, plan.vmSize, options.publicUrl))).sequenceNumber;

  if (plan.admits) {
    let txHash: Hex;
    if (plan.route === "A") {
      txHash = (await writes.admitRouteA({ quote: doc.quote as Hex, role: doc.role, address: plan.machine.address, hpkeKey: plan.machine.hpkePublicKey })).txHash;
    } else {
      // a margin under the contract's 8-day limit, so that mining time never pushes it over
      const expiresAt = Math.floor(now() / 1000) + ADMISSION_SECONDS - 600;
      // an admission never replaces one that ends later (the contract refuses it)
      if (expiresAt < plan.admittedUntil) throw new AdmissionError(`the key is admitted until ${plan.admittedUntil}, later than a new admission would last (${expiresAt})`);
      const attested: AttestedAdmission = {
        key: plan.machine.address,
        role: doc.role,
        hpkeKey: plan.machine.hpkePublicKey,
        imageId: plan.imageId!,
        quoteHash: plan.quoteHash,
        hcsTopic: parseEntityId(options.machinesTopic!).num,
        hcsSequence: BigInt(result.proofSequence!),
        expiresAt: BigInt(expiresAt),
        registry: options.enclaveRegistry!.toLowerCase() as `0x${string}`,
      };
      const signature = await options.signer!.signTypedData({ domain: ADMISSION_DOMAIN, types: ADMISSION_TYPES, primaryType: "Admission", message: attested });
      txHash = (await writes.admitRouteC({ attested, signature })).txHash;
    }
    result.admission = { route: plan.route, txHash, expiresAt: await options.reads.admissionExpiry(plan.machine.address, doc.role) };
  }

  if (options.machinesTopic && result.proofSequence !== undefined && plan.imageId) {
    const verdict = encodeHcsMessage(MachinesTopicMessageSchema, {
      v: 1,
      type: "machine-verdict",
      role: doc.role,
      address: plan.machine.address,
      imageId: plan.imageId,
      route: plan.route,
      verdict: "admitted",
      expiresAt: result.admission?.expiresAt ?? (await options.reads.admissionExpiry(plan.machine.address, doc.role)),
      admissionTxId: null,
      proofSequence: result.proofSequence,
    });
    result.verdictSequence = (await writes.publish(options.machinesTopic, verdict)).sequenceNumber;
  }
  return result;
}

/** After the admission: the machine's ERC-8004 identity, and whether its agent wallet is its own address (I16). */
export async function checkIdentity(doc: AttestationDocument, reads: AdmissionReads): Promise<Check> {
  const agentId = doc.erc8004.agentId;
  if (agentId === null) return { name: "erc8004", ok: false, detail: "the machine has no ERC-8004 identity yet (it registers once admitted)" };
  const wallet = await reads.agentWalletOf(BigInt(agentId));
  const ok = wallet !== null && wallet.toLowerCase() === doc.address;
  return { name: "erc8004", ok, detail: ok ? `identity ${agentId}, agentWallet = the machine's address (its payTo)` : `identity ${agentId}: agentWallet ${wallet ?? "unset"} is not the machine's address` };
}
