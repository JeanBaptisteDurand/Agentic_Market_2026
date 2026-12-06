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
 * | `MAX_AGENTS_PER_OWNER` | 3 | live agents of one owner account at once |
 * | `OWNER_ALLOWLIST` | none | comma-separated owner accounts (`0.0.x`) allowed to launch (the demo); none: any owner whose signature checks |
 * | `TEAM_OWNERS` | none | without `OWNER_ALLOWLIST`: comma-separated owner accounts that keep `MAX_AGENTS_PER_OWNER` and may take the reserved slots |
 * | `MAX_AGENTS_PER_OPEN_OWNER` | 1 | without `OWNER_ALLOWLIST`: live agents (and launches under way) of any other owner at once |
 * | `RESERVED_TEAM_SLOTS` | 0 | without `OWNER_ALLOWLIST`: slots only `TEAM_OWNERS` may take |
 * | `LAUNCH_IN_FLIGHT` | 4 | launches reading the chain at once (beyond: `busy`) |
 * | `POLL_MS` | 5000 | the host's tick |
 *
 * An empty value means unset (the kit's `parseMachineEnv`), except the settings whose absence
 * would widen trust (`FLEET_HOST_ENV_REFUSE_EMPTY`): an empty `OWNER_ALLOWLIST` would let any owner
 * launch, an empty `GATEWAY_KEY` would unpin the gateway, an empty `AI_DAILY_CAP` would lift the
 * host-wide ceiling. Those stop the host when empty.
 */
import { parseMachineEnv, type RawEnv } from "@am/enclave-kit";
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
  MAX_AGENTS_PER_OWNER: z.coerce.number().int().min(1).max(50).default(3),
  OWNER_ALLOWLIST: z
    .string()
    .regex(/^\s*0\.0\.\d{1,12}(\s*,\s*0\.0\.\d{1,12})*\s*$/)
    .transform((v) => v.split(",").map((a) => a.trim()))
    .optional(),
  TEAM_OWNERS: z
    .string()
    .regex(/^\s*0\.0\.\d{1,12}(\s*,\s*0\.0\.\d{1,12})*\s*$/)
    .transform((v) => v.split(",").map((a) => a.trim()))
    .optional(),
  MAX_AGENTS_PER_OPEN_OWNER: z.coerce.number().int().min(1).max(50).default(1),
  RESERVED_TEAM_SLOTS: z.coerce.number().int().min(0).max(49).default(0),
  LAUNCH_IN_FLIGHT: z.coerce.number().int().min(1).max(32).default(4),
  POLL_MS: z.coerce.number().int().min(500).max(600_000).default(5000),
});
export type FleetHostEnv = z.infer<typeof FleetHostEnvSchema>;

/** Settings whose absence widens trust or lifts a limit: empty is refused, never read as unset. */
export const FLEET_HOST_ENV_REFUSE_EMPTY = ["OWNER_ALLOWLIST", "GATEWAY_KEY", "AI_DAILY_CAP"] as const;

/** Reads the environment, an empty value meaning unset (throws with the names of the bad variables, never their values). */
export function readFleetHostEnv(env: RawEnv = process.env): FleetHostEnv {
  return parseMachineEnv(FleetHostEnvSchema, env, { refuseEmpty: FLEET_HOST_ENV_REFUSE_EMPTY });
}
