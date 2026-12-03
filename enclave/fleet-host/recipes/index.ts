/**
 * The recipes of the fleet host: one file per agent template (spec S6 § 1).
 * - `smart-dca-plus` (P0): Smart DCA+;
 * - `sentinel` (P1): pauses watched vaults, and nothing else (I17).
 * The threshold order (P2) and the green light (P2) are not delivered.
 */
import { SENTINEL } from "./sentinel.ts";
import { SMART_DCA_PLUS } from "./smartDcaPlus.ts";
import type { RecipeInfo } from "./types.ts";

export * from "./types.ts";
export * as smartDcaPlus from "./smartDcaPlus.ts";
export * as sentinel from "./sentinel.ts";
export { SMART_DCA_PLUS, SMART_DCA_PLUS_ID, SmartDcaPlusParamsSchema, type SmartDcaPlusParams } from "./smartDcaPlus.ts";
export { SENTINEL, SENTINEL_ID, SentinelParamsSchema, type SentinelParams } from "./sentinel.ts";

/** Every delivered recipe, by template id. */
export const RECIPES: Readonly<Record<string, RecipeInfo<unknown>>> = {
  [SMART_DCA_PLUS.id]: SMART_DCA_PLUS as RecipeInfo<unknown>,
  [SENTINEL.id]: SENTINEL as RecipeInfo<unknown>,
};

export function getRecipe(templateId: string): RecipeInfo<unknown> | null {
  return Object.hasOwn(RECIPES, templateId) ? RECIPES[templateId]! : null;
}
