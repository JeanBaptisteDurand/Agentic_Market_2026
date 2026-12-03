/**
 * `GET /model-attestation` (COMMON.md): the gateway's last verification of the model provider,
 * signed by the admitted machine key:
 *
 *   { "v": 1, "provider": "redpill", "model": "…", "verifiedAt": ISO-8601, "expiresAt": ISO-8601,
 *     "reportHash": "0x…", "verifier": "@phala/aci-verifier@0.11.1", "ok": true, "signature": "0x…" }
 *
 * The signature is EIP-191 over the canonical JSON of every other field (`signDocument` of the
 * kit). The receipts' `gpuCheckHash` is sha256 of those same canonical bytes, so the bridge can tie
 * a receipt to the attestation it read: `gpuCheckHash == sha256(canonicalJson(doc without signature))`.
 */
import { canonicalJsonBytes } from "@am/sdk";
import { signDocument, type JsonSigner } from "@am/enclave-kit";
import { sha256, type Hex } from "viem";
import { ACI_VERIFIER, type ProviderCheck } from "./provider.ts";

export type ModelAttestationFields = {
  v: 1;
  provider: string;
  model: string;
  verifiedAt: string;
  expiresAt: string;
  reportHash: Hex;
  verifier: string;
  ok: true;
};

const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export function modelAttestationFields(check: ProviderCheck, model: string): ModelAttestationFields {
  return {
    v: 1,
    provider: check.provider,
    model,
    verifiedAt: iso(check.verifiedAt),
    expiresAt: iso(check.expiresAt),
    reportHash: check.reportHash,
    verifier: ACI_VERIFIER,
    ok: true,
  };
}

/** The receipts' `gpuCheckHash`: sha256 of the canonical JSON of the unsigned model attestation. */
export function gpuCheckHash(fields: ModelAttestationFields): Hex {
  return sha256(canonicalJsonBytes(fields));
}

export async function signedModelAttestation(check: ProviderCheck, model: string, signer: JsonSigner) {
  return signDocument(modelAttestationFields(check, model), signer);
}
