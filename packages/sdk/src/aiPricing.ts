/**
 * The price of one AI call by its size (docs/contracts/enclave-api.md, "Price by size"; the team's
 * decision of 4/12), shared by the gateway (which asks for it in its `402` and takes it from a
 * credit pack) and the bridge (which computes it before sealing, to keep the I11 per-call cap).
 *
 * - **Size unit**: the sealed body (`enc ‖ ciphertext`, the outer `POST /sealed/v1` body) is cut in
 *   units of `AI_SIZE_UNIT_BYTES` = 1 MB + 16 KiB (the limit every call had before 4/12, the kit's
 *   `MAX_SEALED_BYTES`): a call of 1 MB of JSON or less is one unit, as before.
 * - **Price** = the model's unit price × the started units (at least one): 0.5 MB → 1 unit,
 *   3.2 MB → 4 units, 12 MB (the largest call, `AI_SEALED_MAX_BYTES`) → 12 units.
 * - **Credit pack**: `AI_PACK_UNITS` units for 10 × the unit price; a call takes as many units as
 *   its size.
 *
 * The gateway measures the size on the bytes it actually reads (never on a declared header): the
 * bridge seals with the same HPKE envelope, so it knows the same number before sending.
 */
import { AI_SEALED_MAX_BYTES } from "./constants.ts";
import { HPKE_ENC_LENGTH } from "./hpke.ts";

/** One size unit of an AI call: 1 MB (decimal) of body plus 16 KiB of wrapping, in sealed bytes. */
export const AI_SIZE_UNIT_BYTES = 1_000_000 + 16 * 1024;

/** What the HPKE envelope adds to the inner request's plaintext: `enc` (32 bytes) and the AEAD tag (16). */
export const SEALED_REQUEST_OVERHEAD_BYTES = HPKE_ENC_LENGTH + 16;

/** The most units one call can take (the gateway's 12 MB + 64 KiB limit): 12. */
export const AI_MAX_SIZE_UNITS = Math.ceil(AI_SEALED_MAX_BYTES / AI_SIZE_UNIT_BYTES);

/** Units in a credit pack (`POST /v1/credits`): a call of N started MB takes N of them. */
export const AI_PACK_UNITS = 10;

/**
 * The price of one size unit per model, in Circle USDC base units (spec S2 § 2): what a call of 1 MB
 * or less costs. A pack costs `AI_PACK_UNITS` times this. Code, hence measured in the gateway's image.
 */
export const AI_UNIT_PRICES: Readonly<Record<string, bigint>> = {
  /** DeepSeek V4.1 Flash: 0.015 USDC per unit, 0.15 a pack. */
  "deepseek/deepseek-v4.1-flash-1017": 15_000n,
  /** GLM-5.3: 0.05 USDC per unit, 0.50 a pack. */
  "z-ai/glm-5.3": 50_000n,
};

/** The unit price of a model the gateway sells; null for any other. */
export function aiUnitPrice(modelId: string): bigint | null {
  return Object.hasOwn(AI_UNIT_PRICES, modelId) ? (AI_UNIT_PRICES[modelId] ?? null) : null;
}

/** The sealed size (outer body bytes) of an inner request of `plaintextBytes` bytes. */
export function sealedBytesOf(plaintextBytes: number): number {
  if (!Number.isSafeInteger(plaintextBytes) || plaintextBytes < 0) throw new RangeError("a size is a whole number of bytes");
  return plaintextBytes + SEALED_REQUEST_OVERHEAD_BYTES;
}

/** The size units of a sealed body: one per started `AI_SIZE_UNIT_BYTES`, at least one. */
export function aiSizeUnits(sealedBytes: number): number {
  if (!Number.isSafeInteger(sealedBytes) || sealedBytes < 0) throw new RangeError("a size is a whole number of bytes");
  return Math.max(1, Math.ceil(sealedBytes / AI_SIZE_UNIT_BYTES));
}

/** The price of a call of `sealedBytes` with this unit price (base units). */
export function aiSizePrice(unitPrice: bigint, sealedBytes: number): bigint {
  return unitPrice * BigInt(aiSizeUnits(sealedBytes));
}

/** "3.20 MB" (decimal megabytes, two decimals): sizes in messages. */
export function formatMegabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}
