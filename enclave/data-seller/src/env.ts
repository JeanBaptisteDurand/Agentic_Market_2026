/**
 * The data seller's own environment, on top of the kit's (`readMachineEnv`). Every value is a
 * setting written in the clear in the compose (so measured in the compose hash): no secret here.
 *
 * | Variable | Default | What |
 * |---|---|---|
 * | `GATEWAY_URL` | none | our inference gateway (the AI summaries); none: the numbers only |
 * | `SNAPSHOT_PRICE` | 20000 | one snapshot, Circle USDC base units (0.02 USDC) |
 * | `PRICE_STEP` | 5000 | the adaptive step (0.005 USDC) |
 * | `PRICE_CAP` | 50000 | the highest price (0.05 USDC) |
 * | `BALANCE_FLOOR` | 15000 | under this USDC balance the price goes up (one AI summary) |
 * | `STOP_BELOW` | none | at the cap and under this balance, the sales stop (503 with the reason) |
 * | `BALANCE_CHECK_MS` | 300000 | how often the balance is read (5 min) |
 * | `SUMMARY_MODEL` | DeepSeek V4.1 Flash | the gateway model of the summaries |
 * | `SUMMARY_PRICE` | 15000 | the one accepted price of a summary (0.015 USDC): any other amount is refused before signing |
 * | `SUMMARY_WINDOW_MS` | 900000 | one AI summary per window at most (15 min) |
 * | `AI_DAILY_CAP` | 360000 | the AI spending per UTC day at most (0.36 USDC, 24 summaries) |
 * | `READ_TIMEOUT_MS` | 10000 | one chain read at most |
 * | `CHAINLINK_MAX_AGE_S`, `SUPRA_MAX_AGE_S` | 10800 | older prices are `stale` (3 h) |
 * | `SITE_URL` | none | our site, for the machine's page in the ERC-8004 file |
 *
 * An empty value means unset (the kit's `parseMachineEnv`), except `STOP_BELOW`, the seller's
 * safety stop, which an empty value refuses (`DATA_SELLER_ENV_REFUSE_EMPTY`).
 */
import { parseMachineEnv, type RawEnv } from "@am/enclave-kit";
import { z } from "zod";

const Units = z.coerce.bigint().refine((v) => v >= 0n && v < 10n ** 15n, "expected base units");

export const DataSellerEnvSchema = z.object({
  GATEWAY_URL: z.url({ protocol: /^https?$/ }).optional(),
  SNAPSHOT_PRICE: Units.default(20_000n),
  PRICE_STEP: Units.default(5_000n),
  PRICE_CAP: Units.default(50_000n),
  BALANCE_FLOOR: Units.default(15_000n),
  STOP_BELOW: Units.optional(),
  BALANCE_CHECK_MS: z.coerce.number().int().min(10_000).default(300_000),
  SUMMARY_MODEL: z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,79}$/).default("deepseek/deepseek-v4.1-flash-1017"),
  SUMMARY_PRICE: Units.default(15_000n),
  SUMMARY_WINDOW_MS: z.coerce.number().int().min(60_000).default(900_000),
  AI_DAILY_CAP: Units.default(360_000n),
  READ_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
  CHAINLINK_MAX_AGE_S: z.coerce.number().int().min(60).default(10_800),
  SUPRA_MAX_AGE_S: z.coerce.number().int().min(60).default(10_800),
  COSTS_FLUSH_MS: z.coerce.number().int().min(60_000).default(86_400_000),
  SITE_URL: z.url({ protocol: /^https$/ }).optional(),
});
export type DataSellerEnv = z.infer<typeof DataSellerEnvSchema>;

/** Settings whose absence lifts a limit: empty is refused, never read as unset. */
export const DATA_SELLER_ENV_REFUSE_EMPTY = ["STOP_BELOW"] as const;

/** Reads the environment, an empty value meaning unset (throws with the names of the bad variables, never their values). */
export function readDataSellerEnv(env: RawEnv = process.env): DataSellerEnv {
  return parseMachineEnv(DataSellerEnvSchema, env, { refuseEmpty: DATA_SELLER_ENV_REFUSE_EMPTY });
}
