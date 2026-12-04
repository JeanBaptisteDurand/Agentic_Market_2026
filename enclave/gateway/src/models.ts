/**
 * What the gateway sells (spec S2 § 2), in Circle USDC base units (6 decimals), **by size** since
 * 4/12 (`@am/sdk` `aiPricing.ts`; docs/contracts/enclave-api.md, "Price by size"):
 * - one **size unit** = a sealed body of 1 MB + 16 KiB (the limit every call had before 4/12):
 *   0.015 USDC with DeepSeek V4.1 Flash (the default), 0.05 USDC with GLM-5.3;
 * - a call costs its started units (at least one): a call of 1 MB or less costs one unit, as before;
 *   a 3.2 MB call 4 units; a 12 MB call 12 units;
 * - a credit pack, `POST /v1/credits` (x402): 10 units, 0.15 USDC (Flash) or 0.50 USDC (GLM-5.3).
 *
 * The margin (COMPUTED in spec S2 § 2): a usual Claude Code request costs about 0.006 to 0.009 $
 * with Flash and 0.025 to 0.039 $ with GLM-5.3 at RedPill. The prices are code (the sdk's
 * `AI_UNIT_PRICES`, in the image), hence measured: changing them means a new image and a new admission.
 */
import { AI_PACK_UNITS, AI_UNIT_PRICES, aiModelLabel } from "@am/sdk";

export type GatewayModel = {
  /** The model id, as RedPill and our receipts name it. */
  id: string;
  /** Display name (`DeepSeek V4.1 Flash`). */
  label: string;
  /** Price of a pack, base units. */
  packPrice: bigint;
  /** Size units in a pack (the token's `requests`). */
  packUnits: number;
  /** Price of one size unit, base units (a call of 1 MB or less): the pack price divided by its units. */
  unitPrice: bigint;
  /** What RedPill charges us, micro-dollars per million tokens (VERIFIED 1/12, spec S2 § 2): the declared off-chain cost. */
  upstreamCost: { input: bigint; output: bigint };
};

function model(id: string, upstreamCost: { input: bigint; output: bigint }): GatewayModel {
  const unitPrice = AI_UNIT_PRICES[id];
  if (unitPrice === undefined) throw new Error(`no unit price for ${id}`);
  return { id, label: aiModelLabel(id), packPrice: unitPrice * BigInt(AI_PACK_UNITS), packUnits: AI_PACK_UNITS, unitPrice, upstreamCost };
}

/** The default model. */
export const DEFAULT_MODEL_ID = "deepseek/deepseek-v4.1-flash-1017";

export const GATEWAY_MODELS: readonly GatewayModel[] = [
  model(DEFAULT_MODEL_ID, { input: 300_000n, output: 1_200_000n }),
  model("z-ai/glm-5.3", { input: 1_400_000n, output: 4_400_000n }),
];

/** The model cost of one request, micro-dollars, from the token counts the provider reports. */
export function upstreamCostMicroUsd(model: GatewayModel, usage: { input: number; output: number }): bigint {
  const tokens = (n: number) => BigInt(Number.isSafeInteger(n) && n > 0 ? n : 0);
  return (tokens(usage.input) * model.upstreamCost.input + tokens(usage.output) * model.upstreamCost.output) / 1_000_000n;
}

/** The model of a request: its `model` field, or the default one when absent. Null when we do not sell it. */
export function findModel(id: unknown): GatewayModel | null {
  if (id === undefined || id === null || id === "") return GATEWAY_MODELS.find((m) => m.id === DEFAULT_MODEL_ID) ?? null;
  if (typeof id !== "string") return null;
  return GATEWAY_MODELS.find((m) => m.id === id) ?? null;
}
