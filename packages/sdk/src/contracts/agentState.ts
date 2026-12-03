/**
 * The 7 states of an agent in the panel (spec S7 § 5), its alerts (spec S4 § 2.1) and the
 * groups of the list (spec S7 § 4.2). The rule that computes a state is `deriveAgentState`
 * (src/agentState.ts), shared by the indexer and the panel's mirror-node fallback.
 *
 * The alert fields and kinds are those the panel reads (packages/claude-plugin/types).
 */
import { z } from "zod";
import { HashscanUrlSchema, IsoDateTimeSchema } from "./primitives.ts";

/**
 * - `no-agent`: the owner has no agent (the panel's empty state; never the state of a row);
 * - `starting`: `fleet_launch` runs its 7 steps;
 * - `running`: vault active, newest journal entry less than 2 turns old;
 * - `paused`: the vault is paused (by the owner, or by the Sentinel);
 * - `stopped`: the vault is killed, or its end date has passed;
 * - `error`: last turn failed, under 5 HBAR, AI budget spent, or host admission ending within 24 h;
 * - `offline`: no journal entry for more than 2 turns while the vault is active.
 */
export const AGENT_STATES = ["no-agent", "starting", "running", "paused", "stopped", "error", "offline"] as const;
export const AgentStateSchema = z.enum(AGENT_STATES);
export type AgentState = z.infer<typeof AgentStateSchema>;

/** The state of one agent row: every state but `no-agent`. */
export const AgentRowStateSchema = AgentStateSchema.exclude(["no-agent"]);
export type AgentRowState = z.infer<typeof AgentRowStateSchema>;

/**
 * - `low-hbar`: under 5 HBAR for fees;
 * - `ai-budget-spent`: today's AI budget is spent;
 * - `host-expiring`: the host's admission ends within 24 h;
 * - `silent`: no journal entry for 2 turns;
 * - `refusal`: a refused spend (unwanted unless `isTest`);
 * - `other`: anything else (a failed turn), with its text.
 */
export const ALERT_KINDS = ["low-hbar", "ai-budget-spent", "host-expiring", "silent", "refusal", "other"] as const;
export const AlertKindSchema = z.enum(ALERT_KINDS);
export type AlertKind = z.infer<typeof AlertKindSchema>;

export const AlertSchema = z.object({
  kind: AlertKindSchema,
  /** English text for the screen, written by our code (never by an AI). */
  text: z.string().min(1).max(120),
  at: IsoDateTimeSchema.optional(),
  link: HashscanUrlSchema.optional(),
  /** A refusal the owner asked for (the demo's `fleet_test_vault`): not "to check". */
  isTest: z.boolean().optional(),
});
export type Alert = z.infer<typeof AlertSchema>;

/** The groups of the list, in display order: "To check" first, then launches, "Stopped" folded. */
export const AGENT_GROUPS = ["to-check", "starting", "running", "paused", "stopped"] as const;
export const AgentGroupSchema = z.enum(AGENT_GROUPS);
export type AgentGroup = z.infer<typeof AgentGroupSchema>;
