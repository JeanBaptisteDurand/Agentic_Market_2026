/**
 * What the gateway sells (spec S2 § 2), in Circle USDC base units (6 decimals):
 * - a credit pack of 10 requests, `POST /v1/credits` (x402): 0.15 USDC with DeepSeek V4.1 Flash
 *   (the default), 0.50 USDC with GLM-5.3;
 * - one call paid in x402 for an agent without credit, at the same price per request:
 *   0.015 USDC (Flash), 0.05 USDC (GLM-5.3).
 *
 * The margin (COMPUTED in spec S2 § 2): a Claude Code request costs about 0.006 to 0.009 $ with
 * Flash and 0.025 to 0.039 $ with GLM-5.3 at RedPill. The prices are code, hence measured in the
 * image: changing them means a new image and a new admission.
 */
import { aiModelLabel } from "@am/sdk";

export type GatewayModel = {
  /** The model id, as RedPill and our receipts name it. */
  id: string;
  /** Display name (`DeepSeek V4.1 Flash`). */
  label: string;
  /** Price of a pack, base units. */
  packPrice: bigint;
  /** Requests in a pack. */
  packRequests: number;
  /** Price of one request, base units: the pack price divided by its size. */
  perCallPrice: bigint;
  /** What RedPill charges us, micro-dollars per million tokens (VERIFIED 1/12, spec S2 § 2): the declared off-chain cost. */
  upstreamCost: { input: bigint; output: bigint };
};

export const PACK_REQUESTS = 10;

function model(id: string, packPrice: bigint, upstreamCost: { input: bigint; output: bigint }): GatewayModel {
  return { id, label: aiModelLabel(id), packPrice, packRequests: PACK_REQUESTS, perCallPrice: packPrice / BigInt(PACK_REQUESTS), upstreamCost };
}

/** The default model. */
export const DEFAULT_MODEL_ID = "deepseek/deepseek-v4.1-flash-1017";

export const GATEWAY_MODELS: readonly GatewayModel[] = [
  model(DEFAULT_MODEL_ID, 150_000n, { input: 300_000n, output: 1_200_000n }),
  model("z-ai/glm-5.3", 500_000n, { input: 1_400_000n, output: 4_400_000n }),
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
