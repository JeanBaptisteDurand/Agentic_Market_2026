/**
 * The gateway's own environment (on top of the kit's `readMachineEnv`); see `main.ts`. An empty
 * value means unset (the kit's `parseMachineEnv`): an empty `REDPILL_API_KEY` is still missing and
 * stops the gateway; the others take their default, which is the strict one (`CREDIT_PROOF`
 * required, `RECEIPT_AUDIT` sync, a 20 $ budget).
 */
import { parseMachineEnv, type RawEnv } from "@am/enclave-kit";
import { z } from "zod";

export const GatewayEnvSchema = z.object({
  REDPILL_API_KEY: z.string().min(8),
  REDPILL_BASE_URL: z.url({ protocol: /^https$/ }).default("https://api.redpill.ai/v1"),
  REDPILL_ACCEPTED_COMPOSE_HASHES: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((s) => s.trim().replace(/^0x/, "").toLowerCase()).filter((s) => s.length > 0))
    .refine((list) => list.every((h) => /^[0-9a-f]{64}$/.test(h)), "compose hashes are 64 hex digits"),
  CREDIT_PROOF: z.enum(["optional", "required"]).default("required"),
  RECEIPT_AUDIT: z.enum(["sync", "async"]).default("sync"),
  REDPILL_COST_PER_DAY_FLUSH_MS: z.coerce.number().int().min(60_000).default(86_400_000),
  SITE_URL: z.url({ protocol: /^https$/ }).optional(),
  /** The day's provider budget, in dollars of provider cost (docs/contracts/enclave-api.md, "Provider budget"). */
  PROVIDER_DAILY_BUDGET_USD: z
    .string()
    .regex(/^\d{1,6}(\.\d{1,6})?$/, "a positive amount of dollars, like 20 or 12.5")
    .default("20")
    .transform((v) => {
      const [whole = "0", fraction = ""] = v.split(".");
      return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
    })
    .refine((micro) => micro > 0n, "the provider budget must be above zero"),
});
export type GatewayEnv = z.infer<typeof GatewayEnvSchema>;

/** Reads the gateway's environment, an empty value meaning unset (throws with the names of the bad variables, never their values). */
export function readGatewayEnv(env: RawEnv = process.env): GatewayEnv {
  return parseMachineEnv(GatewayEnvSchema, env);
}
