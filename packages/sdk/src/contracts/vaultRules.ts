/**
 * The rules JSON of an `AgentVault` (ARCHITECTURE § 5.4 and § 5.9, spec S1 § 4 and § 4.1).
 *
 * It is published as the first `set-rules` order of `orders-<agent>`, and its hash
 * (`rulesHash`: keccak256 of its canonical JSON bytes) is what the vault's `policyOf()`
 * returns. Only the rules are hashed, not the vault's state (paused, killed).
 *
 * The schema accepts the normalized form only (lowercase addresses, recipients sorted and
 * unique), so one set of rules has exactly one JSON text and one hash. Build it with
 * `buildVaultRules`; hash it with `rulesHash` (src/rules.ts).
 */
import { z } from "zod";
import { tryBaseUnits } from "../amounts.ts";
import { BaseUnitsSchema, EntityIdSchema, LowercaseAddressSchema, UnixSecondsSchema } from "./primitives.ts";

/** The caps of one token: per 24 h and per operation, in the token's base units. */
export const TokenCapsSchema = z
  .strictObject({
    dailyCap: BaseUnitsSchema,
    maxPerOp: BaseUnitsSchema,
  })
  .refine((c) => {
    const maxPerOp = tryBaseUnits(c.maxPerOp);
    const dailyCap = tryBaseUnits(c.dailyCap);
    return maxPerOp === null || dailyCap === null || maxPerOp <= dailyCap;
  }, "maxPerOp cannot be above dailyCap");
export type TokenCaps = z.infer<typeof TokenCapsSchema>;

/** P2 (the green light, I18): above the soft threshold, a spend waits for the owner's `approve`. */
export const ApprovalRulesSchema = z.strictObject({
  /** Per token id, in base units; must stay below the token's `maxPerOp` to ever trigger. */
  softThreshold: z.record(EntityIdSchema, BaseUnitsSchema),
  /** How long an approval stays valid, in seconds (1 min to 24 h). */
  windowSeconds: z.number().int().min(60).max(86_400),
});
export type ApprovalRules = z.infer<typeof ApprovalRulesSchema>;

function isSortedUnique(values: readonly string[]): boolean {
  for (let i = 1; i < values.length; i++) if (values[i - 1]! >= values[i]!) return false;
  return true;
}

export const VaultRulesSchema = z
  .strictObject({
    version: z.literal(1),
    /** Per token (`0.0.5449` SaucerSwap USDC for `swap`, `0.0.429274` Circle USDC for `pay` and `topUp`). */
    tokens: z.record(EntityIdSchema, TokenCapsSchema).refine((t) => Object.keys(t).length >= 1, "at least one token"),
    /** Sub-cap of `topUp` per 24 h, in Circle USDC base units (0.40 USDC in the demo). */
    topUpDailyCap: BaseUnitsSchema,
    /** Allowed recipients (routers, the gateway), lowercase, sorted, unique. */
    recipients: z
      .array(LowercaseAddressSchema)
      .max(16)
      .refine(isSortedUnique, "recipients must be sorted and unique (use buildVaultRules)"),
    /** The Sentinel's address, which can only pause (I17, proposed); null when there is none. */
    guardian: LowercaseAddressSchema.nullable(),
    /** End of the rules, unix seconds: after it the vault refuses everything. */
    endsAt: UnixSecondsSchema,
    approval: ApprovalRulesSchema.optional(),
  })
  .superRefine((rules, ctx) => {
    // Refinements must not throw: zod may run them on partly invalid input.
    const thresholds: unknown = rules.approval?.softThreshold;
    const tokens: unknown = rules.tokens;
    if (typeof thresholds !== "object" || thresholds === null || typeof tokens !== "object" || tokens === null) return;
    for (const tokenId of Object.keys(thresholds)) {
      if (!Object.hasOwn(tokens, tokenId)) {
        ctx.addIssue({ code: "custom", path: ["approval", "softThreshold", tokenId], message: "threshold for a token without caps" });
      }
    }
  });
export type VaultRules = z.infer<typeof VaultRulesSchema>;
