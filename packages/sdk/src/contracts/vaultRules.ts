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
 *
 * Two rules of the reviewed contract (contracts/README.md, "Vault rules file"):
 * - `recipients` are `pay` recipients only: a SaucerSwap router there makes `createVault`
 *   revert (`AgentVault: a router is never a pay recipient`); the routers go in `routerV2` /
 *   `routerV1`;
 * - `swapRoutes` lists the only swaps the agent may make (8 at most): the venue and the exact
 *   packed path (so every pool and the output token), with an optional floor `minRate`.
 */
import { z } from "zod";
import { AddressSchema, HexBytesSchema, TemplateIdSchema, UnixSecondsSchema } from "./primitives.ts";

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

/** `AgentVault.Venue`: `V2` = SaucerSwap SwapRouter V2 (`exactInput`), `V1` = RouterV3 of V1. */
export const SWAP_VENUES = ["V2", "V1"] as const;
export type SwapVenue = (typeof SWAP_VENUES)[number];

/** The contract's limit on `swapRoutes` (`AgentVault.MAX_SWAP_ROUTES`). */
export const MAX_SWAP_ROUTES = 8;

/** True when `bytes` is a path the contract accepts for this venue (`AgentVault._pathShape`). */
export function isSwapPathShape(venue: SwapVenue, bytes: number): boolean {
  return venue === "V2" ? bytes >= 43 && (bytes - 20) % 23 === 0 : bytes >= 40 && bytes % 20 === 0;
}

/**
 * `minRate`: the least output per unit of input × 1e18, in the tokens' base units (0 = only a
 * non-zero minimum output). A uint256: a JSON integer while it is a safe integer, else a decimal
 * string (Foundry's `parseJsonUint` reads both). One form per value, so the text stays canonical.
 */
export const MinRateSchema = z.union([
  z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  z
    .string()
    .regex(/^[1-9][0-9]{0,77}$/, "expected a decimal integer string")
    .refine((v) => BigInt(v) > BigInt(Number.MAX_SAFE_INTEGER) && BigInt(v) < 2n ** 256n, "write a safe integer as a JSON number, and stay under 2^256"),
]);

/** One swap the owner allows (`AgentVault.SwapRoute`). */
export const SwapRouteSchema = z
  .object({
    venue: z.enum(SWAP_VENUES),
    /** V2: token, 3-byte fee, token, …; V1: token, token, … (packed, lowercase hex). */
    path: HexBytesSchema,
    /** Absent = 0 (`CreateVault.s.sol` reads it as 0); `buildVaultRules` always writes it. */
    minRate: MinRateSchema.optional(),
  })
  .superRefine((route, ctx) => {
    if (typeof route.path !== "string" || (route.venue !== "V2" && route.venue !== "V1")) return;
    if (!isSwapPathShape(route.venue, (route.path.length - 2) / 2)) {
      ctx.addIssue({ code: "custom", path: ["path"], message: route.venue === "V2" ? "a V2 path is token, 3-byte fee, token, …" : "a V1 path is 20-byte tokens, two at least" });
    }
  });
export type SwapRoute = z.infer<typeof SwapRouteSchema>;

/** The input token of a packed path (its first 20 bytes), lowercase. */
export function swapPathTokenIn(path: string): string {
  return `0x${path.slice(2, 42).toLowerCase()}`;
}

/** The output token of a packed path (its last 20 bytes), lowercase. */
export function swapPathTokenOut(path: string): string {
  return `0x${path.slice(-40).toLowerCase()}`;
}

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
    /** Allowed `pay` recipients, for example the AI gateway (16 at most); never a router. */
    recipients: z.array(AddressSchema).max(16),
    /** SaucerSwap SwapRouter V2; the zero address = no V2 swaps. */
    routerV2: AddressSchema,
    /** SaucerSwap RouterV3 of V1; the zero address = no V1 swaps. */
    routerV1: AddressSchema,
    /** End of the rules, unix seconds: nothing runs at or after it. */
    endsAt: UnixSecondsSchema,
    /** The Sentinel, which can only pause (I17); the zero address = none. */
    guardian: AddressSchema,
    /** The only swaps the agent may make (8 at most; empty = no swap). */
    swapRoutes: z.array(SwapRouteSchema).max(MAX_SWAP_ROUTES),
  })
  .superRefine((rules, ctx) => {
    // Refinements must not throw: zod may run them on partly invalid input.
    if (!Array.isArray(rules.tokens) || typeof rules.topUpToken !== "string") return;
    const tokens = rules.tokens.map((t) => String((t as { token?: unknown }).token).toLowerCase());
    if (new Set(tokens).size !== tokens.length) ctx.addIssue({ code: "custom", path: ["tokens"], message: "a token is listed twice" });
    if (!tokens.includes(rules.topUpToken.toLowerCase())) {
      ctx.addIssue({ code: "custom", path: ["topUpToken"], message: "topUpToken must be one of tokens" });
    }
    const routers = [rules.routerV2, rules.routerV1].filter((r) => typeof r === "string" && r.toLowerCase() !== NO_ADDRESS).map((r) => r.toLowerCase());
    if (Array.isArray(rules.recipients) && rules.recipients.some((r) => typeof r === "string" && routers.includes(r.toLowerCase()))) {
      ctx.addIssue({ code: "custom", path: ["recipients"], message: "a router is never a pay recipient (createVault would revert)" });
    }
    if (!Array.isArray(rules.swapRoutes)) return;
    const keys = new Set<string>();
    rules.swapRoutes.forEach((route, i) => {
      if (typeof route?.path !== "string") return;
      const key = `${route.venue}|${route.path.toLowerCase()}`;
      if (keys.has(key)) ctx.addIssue({ code: "custom", path: ["swapRoutes", i], message: "a swap route is listed twice" });
      keys.add(key);
      if (!tokens.includes(swapPathTokenIn(route.path))) {
        ctx.addIssue({ code: "custom", path: ["swapRoutes", i, "path"], message: "a swap route must start with one of tokens" });
      }
    });
  });
export type VaultRules = z.infer<typeof VaultRulesSchema>;
