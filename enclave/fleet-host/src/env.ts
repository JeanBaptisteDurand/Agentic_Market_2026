/**
 * The fleet host's own environment, on top of the kit's (`readMachineEnv`: PORT, PUBLIC_URL,
 * ENCLAVE_REGISTRY, the relays, MACHINE_OPERATOR…). All of them are written in the clear in the
 * compose (measured in the compose hash), except a keyed relay, which the kit reads encrypted.
 *
 * | Variable | Default | What |
 * |---|---|---|
 * | `DEPLOYMENTS_FILE` | the repository's `deployments/hedera-testnet.json` (in the image) | contracts, tokens, venues, oracles |
 * | `GATEWAY_URL` | none | the private gateway; without it the agents decide by their rule alone (`aiModel` null) |
 * | `GATEWAY_KEY` | none | the gateway's admitted key, when pinned in the compose |
 * | `AI_MODEL` | DeepSeek V4.1 Flash | the model of the decisions |
 * | `AI_MAX_PRICE` | `15000` | one decision at most, base units of Circle USDC (`50000` with GLM-5.3); public in `/health`, the MCP prices the AI cap with it |
 * | `AI_DAILY_CAP` | none | a host-wide ceiling on one agent's AI spending per UTC day (each agent's own cap is its vault's top-up cap) |
 * | `AGENT_PAGE_BASE_URL` | none | the site's agent pages, for the ERC-8004 card |
 * | `MAX_AGENTS` | 5 | agent slots |
 * | `POLL_MS` | 5000 | the host's tick |
 */
import { z } from "zod";
import { REPO_DEPLOYMENTS_FILE } from "./deployments.ts";
import { DEFAULT_DECISION_MODEL, DEFAULT_DECISION_PRICE } from "./host/gatewayAi.ts";

export const FleetHostEnvSchema = z.object({
  DEPLOYMENTS_FILE: z.string().min(1).default(REPO_DEPLOYMENTS_FILE),
  GATEWAY_URL: z.url({ protocol: /^https$/ }).optional(),
  GATEWAY_KEY: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
  AI_MODEL: z.string().min(1).max(120).default(DEFAULT_DECISION_MODEL),
  AI_MAX_PRICE: z.coerce.bigint().positive().default(DEFAULT_DECISION_PRICE),
  AI_DAILY_CAP: z.coerce.bigint().positive().optional(),
  AGENT_PAGE_BASE_URL: z.url({ protocol: /^https$/ }).optional(),
  MAX_AGENTS: z.coerce.number().int().min(1).max(50).default(5),
  POLL_MS: z.coerce.number().int().min(500).max(600_000).default(5000),
});
export type FleetHostEnv = z.infer<typeof FleetHostEnvSchema>;

/** Reads the environment (throws with the names of the bad variables, never their values). */
export function readFleetHostEnv(env: Record<string, string | undefined> = process.env): FleetHostEnv {
  const parsed = FleetHostEnvSchema.safeParse(env);
  if (!parsed.success) throw new Error(`bad environment: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  return parsed.data;
}
