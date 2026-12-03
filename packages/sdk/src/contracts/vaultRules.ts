/**
 * The rules JSON of an `AgentVault` (ARCHITECTURE § 5.4 and § 5.9, spec S1 § 4.1), in the
 * shape `contracts/script/CreateVault.s.sol` reads (`contracts/script/vault-rules.example.json`):
 * the fields of `AgentVault.Config`, plus `version` and `template`.
 *
 * The rules hash (`policyOf()`) is keccak256 of the exact bytes of this JSON text, the bytes
 * published in the first `set-rules` message of `orders-<agent>`. We write that text in
 * canonical form (`canonicalRulesJson`), so it can also be recomputed from the parsed rules.
 *
 * Amounts are JSON integers in the token's base units (Foundry's `parseJsonUint` reads them);
 * a zero address means "none" (`routerV2`, `routerV1`, `guardian`).
 */
import { z } from "zod";
import { AddressSchema, TemplateIdSchema, UnixSecondsSchema } from "./primitives.ts";

/** The zero address: no router, no guardian. */
export const NO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** A non-negative integer amount in base units, as a JSON number (safe integers only). */
const UintSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** One token the agent may spend, with its limits (`AgentVault.TokenLimit`). */
export const TokenLimitSchema = z
  .object({
    /** The token's EVM address (the long-zero address of `0.0.x`). */
    token: AddressSchema,
    /** Cap per rolling 24 h, base units. */
    dailyCap: UintSchema,
    /** Maximum per operation, base units. */
    maxPerOp: UintSchema,
    /** P2 (I18): above it, a spend needs the owner's approval; absent or 0 = off. */
    softLimit: UintSchema.optional(),
  })
  .refine((t) => !(t.maxPerOp > t.dailyCap), "maxPerOp cannot be above dailyCap");
export type TokenLimit = z.infer<typeof TokenLimitSchema>;

export const VaultRulesSchema = z
  .object({
    version: z.literal(1),
    /** The agent template id (`smart-dca-plus`); informative, not read by the contract. */
    template: TemplateIdSchema.optional(),
    /** The tokens the agent may spend (8 at most). */
    tokens: z.array(TokenLimitSchema).min(1).max(8),
    /** The token of `topUp` (Circle USDC); it must be in `tokens`. */
    topUpToken: AddressSchema,
    /** Sub-cap of `topUp` per 24 h, base units (400000 = 0.40 USDC in the demo). */
    topUpDailyCap: UintSchema,
    /** Allowed recipients: the gateway for `pay`, the routers for `swap` (16 at most). */
    recipients: z.array(AddressSchema).max(16),
    /** SaucerSwap SwapRouter V2; the zero address = no V2 swaps. */
    routerV2: AddressSchema,
    /** SaucerSwap RouterV3 of V1; the zero address = no V1 swaps. */
    routerV1: AddressSchema,
    /** End of the rules, unix seconds: nothing runs at or after it. */
    endsAt: UnixSecondsSchema,
    /** The Sentinel, which can only pause (I17); the zero address = none. */
    guardian: AddressSchema,
  })
  .superRefine((rules, ctx) => {
    // Refinements must not throw: zod may run them on partly invalid input.
    if (!Array.isArray(rules.tokens) || typeof rules.topUpToken !== "string") return;
    const tokens = rules.tokens.map((t) => String((t as { token?: unknown }).token).toLowerCase());
    if (new Set(tokens).size !== tokens.length) ctx.addIssue({ code: "custom", path: ["tokens"], message: "a token is listed twice" });
    if (!tokens.includes(rules.topUpToken.toLowerCase())) {
      ctx.addIssue({ code: "custom", path: ["topUpToken"], message: "topUpToken must be one of tokens" });
    }
  });
export type VaultRules = z.infer<typeof VaultRulesSchema>;
