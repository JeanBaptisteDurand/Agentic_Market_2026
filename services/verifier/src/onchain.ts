/**
 * The on-chain step of a verification (spec S5 § 8.4 and § 8.5, spec S1 § 2, ARCHITECTURE F5 4-5),
 * behind an interface, with a dry run:
 *
 * 1. `SkillRegistry.setStatus(id, version, status, reportHash, measuredImageId, measuredPackageHash)`,
 *    signed by the verifier key (the contract refuses `verified` and `flagged` when the measured
 *    fingerprints differ from the published ones: I13 is enforced on chain too);
 * 2. a `verify-report` message on the HCS `verify` topic (sdk `VerifyReportMessageSchema`);
 * 3. for `verified` and `flagged`: the platform's `allowImage("skill:<id>", …)` with **the
 *    verifier's** measurements. The verifier does not hold the platform key: it returns the exact
 *    inputs of `contracts/script/AllowImage.s.sol` for the platform to run (a decision to check).
 */
import {
  VerifyReportMessageSchema,
  encodeHcsMessage,
  toDashTransactionId,
  type VerifyReportMessage,
} from "@am/sdk";
import { encodeFunctionData, parseAbi, type Hex } from "viem";
import type { MachineTemplate } from "./hashes.ts";
import type { VerifyOutcome } from "./verify.ts";

export const SKILL_REGISTRY_WRITE_ABI = parseAbi([
  "function setStatus(string id, string version, uint8 status, bytes32 reportHash, bytes32 measuredImageId, bytes32 measuredPackageHash)",
]);

/** `SkillRegistry.Status` (None = 0, Pending, Verified, Flagged, Rejected, Revoked). */
export const STATUS_INDEX = { verified: 2, flagged: 3, rejected: 4 } as const;

const ZERO32 = `0x${"0".repeat(64)}` as const;

export type SetStatusCall = {
  id: string;
  version: string;
  status: keyof typeof STATUS_INDEX;
  reportHash: `0x${string}`;
  measuredImageId: `0x${string}`;
  measuredPackageHash: `0x${string}`;
  /** The ABI-encoded call. */
  data: Hex;
};

export type AllowImagePlan = {
  role: string;
  mrtd: Hex;
  rtmr0: Hex;
  rtmr1: Hex;
  rtmr2: Hex;
  composeHash: `0x${string}`;
  /** What `allowImage` returns: must equal the measured imageId. */
  imageId: `0x${string}`;
  /** The environment line for `contracts/script/AllowImage.s.sol` (no secret in it). */
  env: string;
};

export interface ChainWriter {
  /** Calls `SkillRegistry.setStatus`; returns the Hedera transaction id (dash form) when known. */
  setStatus(call: SetStatusCall): Promise<{ txId: string | null }>;
  /** Submits a message to an HCS topic; returns the transaction id. */
  submitMessage(topicId: string, bytes: Uint8Array): Promise<{ txId: string | null }>;
}

export class OnChainRefused extends Error {
  override name = "OnChainRefused";
}

export function setStatusCall(outcome: VerifyOutcome): SetStatusCall {
  const { report } = outcome;
  if (report.skill === null || report.version === null) throw new OnChainRefused("the manifest has no readable id and version: nothing to set on chain");
  const status = report.status;
  const measuredImageId = report.measured.imageId ?? ZERO32;
  if (status !== "rejected") {
    // I13: the contract would refuse it anyway; refuse before spending a fee.
    if (report.measured.imageId === null) throw new OnChainRefused(`${status} needs the measured imageId (push the image and give the machine template)`);
    if (report.published === null) throw new OnChainRefused(`${status} needs the published fingerprints from SkillRegistry`);
    if (report.checks.fingerprints.imageIdMatches !== true || report.checks.fingerprints.packageHashMatches !== true) throw new OnChainRefused("the measured fingerprints differ from the published ones (I13)");
  }
  const args = [report.skill, report.version, STATUS_INDEX[status], outcome.reportHash, measuredImageId, report.measured.packageHash] as const;
  return {
    id: report.skill,
    version: report.version,
    status,
    reportHash: outcome.reportHash,
    measuredImageId,
    measuredPackageHash: report.measured.packageHash,
    data: encodeFunctionData({ abi: SKILL_REGISTRY_WRITE_ABI, functionName: "setStatus", args }),
  };
}

export function verifyMessage(outcome: VerifyOutcome, reportUrl: string, setStatusTxId: string | null): VerifyReportMessage {
  const { report } = outcome;
  return VerifyReportMessageSchema.parse({
    v: 1,
    type: "verify-report",
    skill: report.skill,
    version: report.version,
    status: report.status,
    reportHash: outcome.reportHash,
    reportUrl,
    measuredImageId: report.measured.imageId,
    measuredPackageHash: report.measured.packageHash,
    findings: report.findings,
    setStatusTxId,
  });
}

export function allowImagePlan(outcome: VerifyOutcome, template: MachineTemplate | null): AllowImagePlan | null {
  const { report } = outcome;
  if (report.status === "rejected" || template === null || report.measured.imageId === null || report.measured.composeHash === null || report.skill === null) return null;
  const role = `skill:${report.skill}`;
  return {
    role,
    mrtd: template.mrtd,
    rtmr0: template.rtmr0,
    rtmr1: template.rtmr1,
    rtmr2: template.rtmr2,
    composeHash: report.measured.composeHash,
    imageId: report.measured.imageId,
    env: `ROLE=${role} MRTD=${template.mrtd} RTMR0=${template.rtmr0} RTMR1=${template.rtmr1} RTMR2=${template.rtmr2} COMPOSE_HASH=${report.measured.composeHash}`,
  };
}

export type PublishResult = {
  dryRun: boolean;
  setStatus: SetStatusCall;
  setStatusTxId: string | null;
  message: VerifyReportMessage;
  messageTxId: string | null;
  /** For the platform (verified and flagged only). */
  allowImage: AllowImagePlan | null;
};

function dashOrNull(txId: string | null): string | null {
  if (txId === null) return null;
  try {
    return toDashTransactionId(txId);
  } catch {
    return null;
  }
}

/** The on-chain step. With `writer: null` (dry run) nothing is sent and the calls are returned. */
export async function publishVerification(options: {
  outcome: VerifyOutcome;
  reportUrl: string;
  verifyTopic: string;
  machineTemplate: MachineTemplate | null;
  writer: ChainWriter | null;
}): Promise<PublishResult> {
  const call = setStatusCall(options.outcome);
  const allow = allowImagePlan(options.outcome, options.machineTemplate);
  if (options.writer === null) {
    return { dryRun: true, setStatus: call, setStatusTxId: null, message: verifyMessage(options.outcome, options.reportUrl, null), messageTxId: null, allowImage: allow };
  }
  const { txId } = await options.writer.setStatus(call);
  const setStatusTxId = dashOrNull(txId);
  const message = verifyMessage(options.outcome, options.reportUrl, setStatusTxId);
  const bytes = encodeHcsMessage(VerifyReportMessageSchema, message);
  const sent = await options.writer.submitMessage(options.verifyTopic, bytes);
  return { dryRun: false, setStatus: call, setStatusTxId, message, messageTxId: dashOrNull(sent.txId), allowImage: allow };
}

/**
 * The most one verifier transaction may cost, HBAR (a cap; Hedera charges the real fee): the SDK's
 * 2 HBAR default for a contract call left little margin at testnet's exchange rate of December 5,
 * 2026, where a plain allowance or association already cost 1 to 2 HBAR.
 */
export const VERIFIER_MAX_TRANSACTION_FEE_HBAR = 10;

/**
 * The live writer: the verifier's Hedera account and key (from the environment, never printed),
 * `ContractExecuteTransaction` for `setStatus` (so the transaction id is known) and
 * `TopicMessageSubmitTransaction` for the report. The key's EVM address must be the verifier set
 * in `SkillRegistry` (`setVerifier`).
 */
export async function hederaChainWriter(options: { accountId: string; privateKeyHex: string; skillRegistryContractId: string; gas?: number }): Promise<ChainWriter & { close(): void }> {
  const { AccountId, Client, ContractExecuteTransaction, ContractId, Hbar, PrivateKey, Status, TopicId, TopicMessageSubmitTransaction } = await import("@hiero-ledger/sdk");
  const client = Client.forTestnet();
  client.setOperator(AccountId.fromString(options.accountId), PrivateKey.fromStringECDSA(options.privateKeyHex.replace(/^0x/, "")));
  client.setDefaultMaxTransactionFee(new Hbar(VERIFIER_MAX_TRANSACTION_FEE_HBAR));
  return {
    async setStatus(call) {
      const response = await new ContractExecuteTransaction()
        .setContractId(ContractId.fromString(options.skillRegistryContractId))
        .setGas(options.gas ?? 400_000)
        .setFunctionParameters(Buffer.from(call.data.slice(2), "hex"))
        .execute(client);
      const receipt = await response.getReceipt(client);
      if (receipt.status !== Status.Success) throw new Error(`setStatus failed: ${receipt.status.toString()}`);
      return { txId: response.transactionId.toString() };
    },
    async submitMessage(topicId, bytes) {
      const response = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(topicId)).setMessage(bytes).execute(client);
      const receipt = await response.getReceipt(client);
      if (receipt.status !== Status.Success) throw new Error(`the topic message failed: ${receipt.status.toString()}`);
      return { txId: response.transactionId.toString() };
    },
    close: () => client.close(),
  };
}
