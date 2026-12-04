/**
 * Receipts: build, hash (EIP-712), sign, verify, and write as canonical JSON.
 *
 * - The hashed and signed bytes are the EIP-712 encoding:
 *   `keccak256(0x19 ‖ 0x01 ‖ domainSeparator ‖ hashStruct(Receipt))` (docs/contracts/receipts.md).
 * - That digest is the receipt hash: the one value written on HCS (`ledger-<agent>`)
 *   and recorded by `ReceiptVotes`.
 * - The canonical JSON is for storage and transport (`~/.config/<name>/receipts.jsonl`,
 *   HTTP headers); it is never what is signed.
 */
import { hashTypedData, sha256, toHex, type Hex } from "viem";
import { canonicalJson } from "./canonicalJson.ts";
import {
  RECEIPT_VERSION,
  ReceiptSchema,
  SignedReceiptSchema,
  type Receipt,
  type SignedReceipt,
} from "./contracts/receipt.ts";
import { EIP712_DOMAIN, recoverDigestSigner, type DigestSigner } from "./eip712.ts";
import { isTransactionId, toDashTransactionId } from "./ids.ts";

/** The EIP-712 types of a receipt (field order is part of the format). */
export const RECEIPT_TYPES = {
  Receipt: [
    { name: "version", type: "uint16" },
    { name: "role", type: "string" },
    { name: "skillVersion", type: "string" },
    { name: "payer", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "payment", type: "string" },
    { name: "requestHash", type: "bytes32" },
    { name: "responseHash", type: "bytes32" },
    { name: "gpuCheckHash", type: "bytes32" },
    { name: "timestamp", type: "uint64" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

/** The type string of `ReceiptVotes.RECEIPT_TYPEHASH` (contracts/src/ReceiptVotes.sol), character for character. */
export const RECEIPT_TYPE_STRING =
  "Receipt(uint16 version,string role,string skillVersion,address payer,uint256 amount,string payment,bytes32 requestHash,bytes32 responseHash,bytes32 gpuCheckHash,uint64 timestamp,bytes32 nonce)";

export const ZERO_BYTES32: Hex = `0x${"00".repeat(32)}`;

/** sha256 of a request or response body (bytes, or a string taken as UTF-8). */
export function hashBody(body: Uint8Array | string): Hex {
  return sha256(typeof body === "string" ? new TextEncoder().encode(body) : body);
}

export type ReceiptInput = {
  role: string;
  /** The skill's version; leave it out (or "") for `inference`. */
  skillVersion?: string;
  /** The payer's EVM address, any case. */
  payer: string;
  /** Circle USDC base units. */
  amount: bigint | string;
  /** The settlement transaction id (either form), or `credit:<id>`. */
  payment: string;
  requestHash: string;
  responseHash: string;
  /** Defaults to 32 zero bytes (skills). */
  gpuCheckHash?: string;
  /** Unix seconds; defaults to now. */
  timestamp?: number;
  /** Defaults to 32 random bytes. */
  nonce?: string;
};

export type ReceiptOptions = {
  now?: () => number;
  randomBytes?: (length: number) => Uint8Array;
};

const defaultRandomBytes = (length: number): Uint8Array => crypto.getRandomValues(new Uint8Array(length));

/** Builds and validates a receipt (lowercases the payer and the hashes; fills timestamp and nonce). */
export function buildReceipt(input: ReceiptInput, options: ReceiptOptions = {}): Receipt {
  const now = options.now ?? (() => Date.now());
  const randomBytes = options.randomBytes ?? defaultRandomBytes;
  return ReceiptSchema.parse({
    version: RECEIPT_VERSION,
    role: input.role,
    skillVersion: input.skillVersion ?? "",
    payer: input.payer.toLowerCase(),
    amount: typeof input.amount === "bigint" ? input.amount.toString() : input.amount,
    payment: isTransactionId(input.payment) ? toDashTransactionId(input.payment) : input.payment,
    requestHash: input.requestHash.toLowerCase(),
    responseHash: input.responseHash.toLowerCase(),
    gpuCheckHash: (input.gpuCheckHash ?? ZERO_BYTES32).toLowerCase(),
    timestamp: input.timestamp ?? Math.floor(now() / 1000),
    nonce: (input.nonce ?? toHex(randomBytes(32))).toLowerCase(),
  });
}

/** The EIP-712 digest of a receipt: what is signed, what goes on HCS, what `ReceiptVotes` records. */
export function receiptHash(receipt: Receipt): Hex {
  const r = ReceiptSchema.parse(receipt);
  return hashTypedData({
    domain: EIP712_DOMAIN,
    types: RECEIPT_TYPES,
    primaryType: "Receipt",
    message: {
      version: r.version,
      role: r.role,
      skillVersion: r.skillVersion,
      payer: r.payer as Hex,
      amount: BigInt(r.amount),
      payment: r.payment,
      requestHash: r.requestHash as Hex,
      responseHash: r.responseHash as Hex,
      gpuCheckHash: r.gpuCheckHash as Hex,
      timestamp: BigInt(r.timestamp),
      nonce: r.nonce as Hex,
    },
  });
}

/** Signs the receipt's digest with a machine key (a viem `LocalAccount`, or any `DigestSigner`). */
export async function signReceipt(receipt: Receipt, signer: DigestSigner): Promise<SignedReceipt> {
  const signature = await signer.sign({ hash: receiptHash(receipt) });
  return SignedReceiptSchema.parse({
    receipt,
    signer: signer.address.toLowerCase(),
    signature: signature.toLowerCase(),
  });
}

export type ReceiptVerification =
  | { ok: true; receiptHash: Hex; signer: `0x${string}`; receipt: Receipt }
  | { ok: false; reason: string };

/**
 * Checks a signed receipt: its shape, its signature (recovered signer = `signer`), and,
 * when given, that the signer is the expected machine key (the key admitted on Hedera
 * for the role; reading the admission is the caller's job). Never throws: any input it
 * cannot check gives `{ ok: false }`.
 */
export async function verifyReceipt(
  signed: unknown,
  options: { expectedSigner?: string } = {},
): Promise<ReceiptVerification> {
  // A second guard behind the schema: whatever a machine sends, verifying refuses, never throws.
  try {
    const parsed = SignedReceiptSchema.safeParse(signed);
    if (!parsed.success) return { ok: false, reason: `malformed receipt: ${parsed.error.issues[0]?.message ?? "invalid"}` };
    const { receipt, signer, signature } = parsed.data;
    const digest = receiptHash(receipt);
    const recovered = await recoverDigestSigner(digest, signature);
    if (!recovered.ok) return { ok: false, reason: recovered.reason };
    if (recovered.signer !== signer) return { ok: false, reason: "the signature was not made by the stated signer" };
    if (options.expectedSigner !== undefined && String(options.expectedSigner).toLowerCase() !== signer) {
      return { ok: false, reason: "the receipt is not signed by the expected machine key" };
    }
    return { ok: true, receiptHash: digest, signer, receipt };
  } catch {
    return { ok: false, reason: "the receipt cannot be hashed or its signature cannot be read" };
  }
}

/** One line of `receipts.jsonl`: the canonical JSON of a signed receipt. */
export function signedReceiptToJson(signed: SignedReceipt): string {
  return canonicalJson(SignedReceiptSchema.parse(signed));
}

/** Reads a signed receipt written by `signedReceiptToJson` (shape only: call `verifyReceipt` to trust it). */
export function signedReceiptFromJson(text: string): SignedReceipt {
  return SignedReceiptSchema.parse(JSON.parse(text));
}
