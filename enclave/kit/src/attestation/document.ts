/**
 * `GET /attestation`, served in the clear by every machine (COMMON.md, shared wire formats):
 *
 *   { "v": 1, "role", "address", "hpkePublicKey", "reportData", "quote", "eventLog", "composeHash",
 *     "dstack": "0.6.6", "erc8004": { "agentId" }, "ledgerTopic", "version" }
 *
 * plus three fields readers may ignore: `account` (the machine's Hedera account once funded),
 * `appCompose` (the verbatim app-compose whose sha256 is `composeHash`, for the I14 checks of the
 * admission script) and `attestation` (dstack's whole versioned attestation, for dstack-verifier).
 *
 * Only public data: the HPKE and secp256k1 public keys, the quote. Never a private key.
 */
import { EntityIdSchema, MachineRoleSchema } from "@am/sdk";
import { bytesToHex, hexToBytes, type Hex } from "viem";
import { z } from "zod";
import { reportDataFor, reportDataMatches } from "../reportData.ts";
import type { MachineKeys } from "../keys.ts";
import type { AttestationEvidence, TeeAttester, TeeInfo } from "./evidence.ts";
import { parseTdxQuote } from "./tdxQuote.ts";

const Hex32 = z.string().regex(/^0x[0-9a-f]{64}$/);
const HexBytes = z.string().regex(/^0x(?:[0-9a-f]{2})+$/);

export const AttestationDocumentSchema = z.object({
  v: z.literal(1),
  role: MachineRoleSchema,
  address: z.string().regex(/^0x[0-9a-f]{40}$/),
  hpkePublicKey: Hex32,
  /** REPORTDATA[0:32] = sha256(address ‖ hpkePublicKey ‖ role). */
  reportData: Hex32,
  quote: HexBytes,
  eventLog: z.array(z.unknown()),
  composeHash: Hex32,
  /** The guest agent's version: `0.6.6` (I14). */
  dstack: z.string().min(1).max(32),
  erc8004: z.object({ agentId: z.string().regex(/^(0|[1-9]\d{0,77})$/).nullable() }),
  ledgerTopic: EntityIdSchema.nullable(),
  /** The image version (the machine's own build). */
  version: z.string().min(1).max(64),
  account: EntityIdSchema.nullable().optional(),
  appCompose: z.string().nullable().optional(),
  attestation: HexBytes.optional(),
});
export type AttestationDocument = z.infer<typeof AttestationDocumentSchema>;

export class ProofError extends Error {
  override name = "ProofError";
}

/** One proof of the machine: REPORTDATA bound to its keys and role, checked before it is ever served. */
export type MachineProof = {
  role: string;
  reportData: Hex;
  evidence: AttestationEvidence;
  info: TeeInfo;
};

/**
 * Asks the TEE for a proof over REPORTDATA = sha256(address ‖ hpkePublicKey ‖ role) and checks
 * that the quote carries it (in `stack.data.report_data` and in the quote's TD report). A proof
 * that does not bind our keys is never served.
 */
export async function proveMachine(keys: MachineKeys, role: string, attester: TeeAttester): Promise<MachineProof> {
  const reportData = reportDataFor(keys.address, keys.hpkePublicKey, role);
  const evidence = await attester.attest(hexToBytes(reportData));
  if (!reportDataMatches(evidence.reportData, reportData)) throw new ProofError("the attested report data is not our REPORTDATA");
  const report = parseTdxQuote(evidence.quote);
  if (!reportDataMatches(hexToBytes(report.reportData), reportData)) {
    throw new ProofError("the quote's report data is not our REPORTDATA");
  }
  const info = await attester.info();
  return { role, reportData, evidence, info };
}

export type AttestationState = {
  erc8004AgentId: bigint | null;
  ledgerTopic: string | null;
  account: string | null;
};

/** The `/attestation` document. */
export function attestationDocument(keys: MachineKeys, proof: MachineProof, state: AttestationState, imageVersion: string): AttestationDocument {
  return {
    v: 1,
    role: proof.role,
    address: keys.address,
    hpkePublicKey: keys.hpkePublicKey,
    reportData: proof.reportData,
    quote: bytesToHex(proof.evidence.quote),
    eventLog: proof.evidence.eventLog,
    composeHash: proof.info.composeHash,
    dstack: proof.info.dstackVersion,
    erc8004: { agentId: state.erc8004AgentId === null ? null : state.erc8004AgentId.toString() },
    ledgerTopic: state.ledgerTopic,
    version: imageVersion,
    account: state.account,
    appCompose: proof.info.appCompose,
    attestation: bytesToHex(proof.evidence.raw),
  };
}
