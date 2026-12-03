/**
 * Sealed HTTP between the workstation and a machine (COMMON.md, "Sealed HTTP"):
 * `POST <machine>/sealed/v1`, `application/octet-stream`, body = `sealRequest(...)` of the sdk
 * (`enc ‖ ciphertext`), HPKE `info` = the sdk default, `aad` = UTF-8 of `POST /sealed/v1`.
 * The inner request and response are UTF-8 JSON; the inner response carries the machine's
 * signed receipt, checked here against the admitted key.
 */
import {
  DEFAULT_HPKE_INFO,
  SignedReceiptSchema,
  hashBody,
  sealRequest,
  verifyReceipt,
  type SealedRequest,
  type SignedReceipt,
} from "@am/sdk";
import { z } from "zod";

export const SEALED_PATH = "/sealed/v1";
export const SEALED_AAD = new TextEncoder().encode(`POST ${SEALED_PATH}`);

export type InnerRequest = {
  v: 1;
  method: "POST";
  path: string;
  headers: Record<string, string>;
  body: unknown;
};

export const InnerResponseSchema = z.object({
  v: z.literal(1),
  status: z.number().int().min(100).max(599),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.unknown(),
  receipt: z.unknown(),
});
export type InnerResponse = z.infer<typeof InnerResponseSchema>;

export type SealedMessage = {
  sealed: SealedRequest;
  /** The inner request in clear (what the receipt's `requestHash` covers). */
  plaintext: Uint8Array;
};

/** Encrypts the inner request to the machine's admitted HPKE key (read on chain). */
export async function sealInner(hpkePublicKey: Uint8Array, inner: InnerRequest): Promise<SealedMessage> {
  const plaintext = new TextEncoder().encode(JSON.stringify(inner));
  const sealed = await sealRequest(hpkePublicKey, plaintext, { info: DEFAULT_HPKE_INFO, aad: SEALED_AAD });
  return { sealed, plaintext };
}

export class SealedResponseError extends Error {
  override name = "SealedResponseError";
}

/** Opens the machine's sealed answer and reads the inner response. */
export async function openInner(message: SealedMessage, bytes: Uint8Array): Promise<InnerResponse> {
  let opened: Uint8Array;
  try {
    opened = await message.sealed.openResponse(bytes);
  } catch {
    throw new SealedResponseError("the machine's answer cannot be opened with this request's key");
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(opened));
  } catch {
    throw new SealedResponseError("the machine's answer is not JSON");
  }
  const parsed = InnerResponseSchema.safeParse(json);
  if (!parsed.success) throw new SealedResponseError(`the machine's answer is malformed: ${parsed.error.issues[0]?.message}`);
  return parsed.data;
}

export type ReceiptCheck = { ok: true; signed: SignedReceipt; receiptHash: `0x${string}` } | { ok: false; reason: string };

/**
 * Checks a receipt (docs/contracts/receipts.md, "What each lane checks"): signed by the key
 * admitted for the role, for this role (and skill version), paid by us, and for what we sent.
 * `requestHash` is accepted over the inner request bytes, or over the JSON of its body.
 */
export async function checkReceipt(
  raw: unknown,
  expected: { signer: string; role: string; payer: string; skillVersion?: string; sent: SealedMessage; sentBody: unknown },
): Promise<ReceiptCheck> {
  const verified = await verifyReceipt(raw, { expectedSigner: expected.signer });
  if (!verified.ok) return { ok: false, reason: verified.reason };
  const r = verified.receipt;
  if (r.role !== expected.role) return { ok: false, reason: `the receipt is for ${r.role}, not ${expected.role}` };
  if (expected.skillVersion !== undefined && r.skillVersion !== expected.skillVersion) return { ok: false, reason: `the receipt is for version ${r.skillVersion}, not ${expected.skillVersion}` };
  if (r.payer !== expected.payer.toLowerCase()) return { ok: false, reason: "the receipt names another payer" };
  const candidates = new Set<string>([hashBody(expected.sent.plaintext), hashBody(JSON.stringify(expected.sentBody))]);
  if (!candidates.has(r.requestHash)) return { ok: false, reason: "the receipt is not for the request we sent" };
  return { ok: true, signed: SignedReceiptSchema.parse(raw), receiptHash: verified.receiptHash };
}
