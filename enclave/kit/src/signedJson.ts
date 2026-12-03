/**
 * Documents signed by the machine key over their canonical JSON: `/model-attestation` and the
 * credit token (COMMON.md, shared wire formats).
 *
 * The signature is EIP-191 (`personal_sign`) over the UTF-8 bytes of the canonical JSON
 * (`canonicalJson` of `@am/sdk`: sorted keys, no spaces, integers only) of the fields without
 * `signature`:
 *
 *   digest = keccak256("\x19Ethereum Signed Message:\n" ‖ len(bytes) ‖ bytes)
 *
 * Why EIP-191 and not a raw digest: the same key signs Hedera transactions (keccak256 of the
 * body bytes) and EIP-712 receipts; the EIP-191 prefix keeps a signed JSON from ever being a
 * transaction or a receipt. Signatures are 65 bytes, low `s`, `v` 27 or 28 (the sdk's rule).
 */
import { canonicalJsonBytes, recoverDigestSigner } from "@am/sdk";
import { hashMessage, type Hex, type LocalAccount } from "viem";

export type JsonSigner = Pick<LocalAccount, "address" | "signMessage">;

/** The digest a document's signature is made over. */
export function documentDigest(fields: Record<string, unknown>): Hex {
  return hashMessage({ raw: canonicalJsonBytes(fields) });
}

/** Signs the canonical JSON of `fields` (which must not hold `signature`). */
export async function signDocumentFields(fields: Record<string, unknown>, signer: JsonSigner): Promise<Hex> {
  if ("signature" in fields) throw new Error("the signed fields must not include signature");
  const signature = await signer.signMessage({ message: { raw: canonicalJsonBytes(fields) } });
  return signature.toLowerCase() as Hex;
}

/** `fields` plus their `signature`. */
export async function signDocument<T extends Record<string, unknown>>(fields: T, signer: JsonSigner): Promise<T & { signature: Hex }> {
  return { ...fields, signature: await signDocumentFields(fields, signer) };
}

export type DocumentCheck = { ok: true; signer: `0x${string}` } | { ok: false; reason: string };

/** Recovers the signer of a document (every field but `signature`) and compares it when expected. */
export async function verifyDocument(document: Record<string, unknown>, expectedSigner?: string): Promise<DocumentCheck> {
  const { signature, ...fields } = document;
  if (typeof signature !== "string") return { ok: false, reason: "no signature" };
  let digest: Hex;
  try {
    digest = documentDigest(fields);
  } catch {
    return { ok: false, reason: "the document is not canonical JSON (floats or unsupported values)" };
  }
  const recovered = await recoverDigestSigner(digest, signature);
  if (!recovered.ok) return { ok: false, reason: recovered.reason };
  if (expectedSigner !== undefined && recovered.signer !== expectedSigner.toLowerCase()) {
    return { ok: false, reason: "signed by another key" };
  }
  return { ok: true, signer: recovered.signer };
}
