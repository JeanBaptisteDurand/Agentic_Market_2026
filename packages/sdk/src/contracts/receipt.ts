/**
 * The receipt a machine signs for every paid call (ARCHITECTURE § 5.2, spec S2 § 1).
 *
 * It is signed as EIP-712 typed data so that `ReceiptVotes` can check it with `ecrecover`
 * (domain, type string and the exact bytes: docs/contracts/receipts.md). Its hash (the
 * EIP-712 digest) is what goes on HCS, as one line of `ledger-<agent>` (I9), and what
 * `ReceiptVotes` records so that a receipt votes once (I10).
 */
import { z } from "zod";
import { isDashTransactionId } from "../ids.ts";
import {
  BaseUnitsSchema,
  Bytes32Schema,
  LowercaseAddressSchema,
  PaidRoleSchema,
  SignatureSchema,
  UnixSecondsSchema,
} from "./primitives.ts";

/** The receipt format version (`version` field). */
export const RECEIPT_VERSION = 1;

/**
 * How the call was paid: the Hedera transaction id of the x402 settlement (dash form),
 * or `credit:<id>` for a call served from a credit pack (the id is the gateway's).
 */
export const PaymentRefSchema = z
  .string()
  .max(96)
  .refine(
    (v) => isDashTransactionId(v) || /^credit:[0-9A-Za-z_-]{8,64}$/.test(v),
    "expected a transaction id 0.0.x-seconds-nanos or credit:<id>",
  );

export const ReceiptSchema = z.strictObject({
  /** Receipt format version: 1. */
  version: z.literal(RECEIPT_VERSION),
  /** The `EnclaveRegistry` role of the signing machine: `inference` or `skill:<id>` (the skill id follows `skill:`). */
  role: PaidRoleSchema,
  /** The skill version (`1.0.0`), or for `inference` the model id that served the call. */
  serviceVersion: z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._/-]*$/, "lowercase letters, digits, . _ / - only"),
  /** The payer's EVM address (lowercase); `ReceiptVotes` requires it to be the voter. */
  payer: LowercaseAddressSchema,
  /** What the call cost, in Circle USDC base units (6 decimals). */
  amount: BaseUnitsSchema,
  paymentRef: PaymentRefSchema,
  /** sha256 of the request body, in clear (before HPKE). */
  requestHash: Bytes32Schema,
  /** sha256 of the response body, in clear. */
  responseHash: Bytes32Schema,
  /** Gateway: hash of the GPU verification it relied on; skills: 32 zero bytes. */
  gpuAttestationHash: Bytes32Schema,
  /** When the machine signed, unix seconds. */
  timestamp: UnixSecondsSchema,
  /** 32 random bytes. */
  nonce: Bytes32Schema,
});
export type Receipt = z.infer<typeof ReceiptSchema>;

/** A receipt with its signer (the admitted machine key) and its 65-byte signature. */
export const SignedReceiptSchema = z.strictObject({
  receipt: ReceiptSchema,
  signer: LowercaseAddressSchema,
  signature: SignatureSchema,
});
export type SignedReceipt = z.infer<typeof SignedReceiptSchema>;
