/** The gateway's own environment (on top of the kit's `readMachineEnv`); see `main.ts`. */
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
});
