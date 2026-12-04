/**
 * The receipt a machine signs for every paid call (ARCHITECTURE § 5.2, spec S2 § 1).
 *
 * It is signed as EIP-712 typed data so that `ReceiptVotes` can check it with `ecrecover`
 * (domain, type string and the exact bytes: docs/contracts/receipts.md). Its hash (the
 * EIP-712 digest) is what goes on HCS, as one line of `ledger-<agent>` (I9), and what
 * `ReceiptVotes` records so that a receipt votes once (I10).
 *
 * Field names and order are those of `ReceiptVotes.Receipt` (contracts/src/ReceiptVotes.sol):
 * in EIP-712 the names are part of the type hash, so they must match exactly.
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

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** 2^256: `amount` is a `uint256` in the EIP-712 type, so it must stay below. */
const UINT256_LIMIT = 2n ** 256n;
/** True for a decimal string of at most 78 digits whose value fits a `uint256` (never throws, never parses a long string). */
const fitsUint256 = (a: string): boolean => /^\d{1,78}$/.test(a) && BigInt(a) < UINT256_LIMIT;

/** The receipt format version (`version` field). */
export const RECEIPT_VERSION = 1;

/**
 * How the call was paid (`payment`): the Hedera transaction id of the x402 settlement
 * (dash form), or `credit:<id>` / `session:<id>` for a call served from a credit pack.
 */
export const PaymentSchema = z
  .string()
  .max(96)
  .refine(
    (v) => isDashTransactionId(v) || /^(?:credit|session):[0-9A-Za-z_-]{8,64}$/.test(v),
    "expected a transaction id 0.0.x-seconds-nanos, credit:<id> or session:<id>",
  );

export const ReceiptSchema = z
  .strictObject({
    /** Receipt format version: 1. */
    version: z.literal(RECEIPT_VERSION),
    /** The `EnclaveRegistry` role of the signing machine: `inference`, `data-seller` or `skill:<id>` (the skill id follows `skill:`). */
    role: PaidRoleSchema,
    /** The version of the skill that served the call (`1.0.0`); `""` for a role that is not a skill. */
    skillVersion: z.string().max(40),
    /** The payer's EVM address (lowercase); `ReceiptVotes` requires it to be the voter. */
    payer: LowercaseAddressSchema,
    /** What the call cost, in Circle USDC base units (6 decimals); above 0 and below 2^256 (a `uint256`). */
    amount: BaseUnitsSchema.refine((a) => a !== "0", "a receipt is for a paid call").refine(fitsUint256, "a receipt amount is a uint256 (below 2^256)"),
    payment: PaymentSchema,
    /** sha256 of the request body, in clear (before HPKE). */
    requestHash: Bytes32Schema,
    /** sha256 of the response body, in clear. */
    responseHash: Bytes32Schema,
    /** Gateway: hash of the GPU verification it relied on; skills: 32 zero bytes. */
    gpuCheckHash: Bytes32Schema,
    /** When the machine signed, unix seconds. */
    timestamp: UnixSecondsSchema,
    /** 32 random bytes. */
    nonce: Bytes32Schema,
  })
  .superRefine((r, ctx) => {
    if (r.role.startsWith("skill:") ? !SEMVER_RE.test(r.skillVersion) : r.skillVersion !== "") {
      ctx.addIssue({ code: "custom", path: ["skillVersion"], message: 'skillVersion is the skill\'s version (1.0.0), or "" for a role that is not a skill' });
    }
  });
export type Receipt = z.infer<typeof ReceiptSchema>;

/** A receipt with its signer (the admitted machine key) and its 65-byte signature. */
export const SignedReceiptSchema = z.strictObject({
  receipt: ReceiptSchema,
  signer: LowercaseAddressSchema,
  signature: SignatureSchema,
});
export type SignedReceipt = z.infer<typeof SignedReceiptSchema>;
