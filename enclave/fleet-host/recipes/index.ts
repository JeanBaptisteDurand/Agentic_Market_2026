/**
 * The recipes of the fleet host: one file per agent template (spec S6 § 1).
 * - `smart-dca-plus` (P0): Smart DCA+;
 * - `sentinel` (P1): pauses watched vaults, and nothing else (I17);
 * - `threshold-order` (P2): one swap when the price drops a given share below the reference, then
 *   it closes.
 * The green light (P1-P2) is not a template: it is a soft limit in the rules of Smart DCA+ or of the
 * threshold order (`softLimit`), which the executor turns into `requestLargeSwap`.
 */
import { SENTINEL } from "./sentinel.ts";
import { SMART_DCA_PLUS } from "./smartDcaPlus.ts";
import { THRESHOLD_ORDER } from "./thresholdOrder.ts";
import type { RecipeInfo } from "./types.ts";

export * from "./types.ts";
export * as smartDcaPlus from "./smartDcaPlus.ts";
export * as sentinel from "./sentinel.ts";
export * as thresholdOrder from "./thresholdOrder.ts";
export { SMART_DCA_PLUS, SMART_DCA_PLUS_ID, SmartDcaPlusParamsSchema, type SmartDcaPlusParams } from "./smartDcaPlus.ts";
export { SENTINEL, SENTINEL_ID, SentinelParamsSchema, type SentinelParams } from "./sentinel.ts";
export { THRESHOLD_ORDER, THRESHOLD_ORDER_ID, ThresholdOrderParamsSchema, type ThresholdOrderParams } from "./thresholdOrder.ts";

/** Every delivered recipe, by template id. */
export const RECIPES: Readonly<Record<string, RecipeInfo<unknown>>> = {
  [SMART_DCA_PLUS.id]: SMART_DCA_PLUS as RecipeInfo<unknown>,
  [SENTINEL.id]: SENTINEL as RecipeInfo<unknown>,
  [THRESHOLD_ORDER.id]: THRESHOLD_ORDER as RecipeInfo<unknown>,
};

export function getRecipe(templateId: string): RecipeInfo<unknown> | null {
  return Object.hasOwn(RECIPES, templateId) ? RECIPES[templateId]! : null;
}
