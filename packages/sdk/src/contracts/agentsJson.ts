/**
 * `~/.config/<name>/agents.json`: the owner's local registry of agents (ARCHITECTURE § 5.6,
 * spec S3 § 3). Written by `fleet_launch`, read by the MCP only: never by the panel mod
 * (I15). It holds public data only (ids, topics, hashes), never a key. `fleet_list` returns
 * its agents as they are (spec S7 § 8.1), so the names are the ones the panel reads.
 */
import { z } from "zod";
import { AgentNameSchema, AddressSchema, Bytes32Schema, EntityIdSchema, IsoDateTimeSchema, TemplateIdSchema } from "./primitives.ts";

const DisplayName = z.string().min(1).max(40);

/** One agent of the registry. */
export const AgentsJsonAgentSchema = z.object({
  /** The short name, unique per owner (`dca-1`); the API calls it `name`. */
  id: AgentNameSchema,
  /** The template's display name (`Smart DCA+`). */
  template: DisplayName,
  /** The template id (`smart-dca-plus`), for the MCP's own use. */
  templateId: TemplateIdSchema.optional(),
  /** The AI model's display name (`DeepSeek V4.1 Flash`); null without AI. */
  aiModel: DisplayName.nullable(),
  /** The agent's Hedera account. */
  account: EntityIdSchema,
  /** The vault's `0.0.x` id; null for an agent without a vault (the Sentinel). */
  vault: EntityIdSchema.nullable(),
  /** The vault's EVM address (what the MCP calls). */
  vaultAddress: AddressSchema.nullable().optional(),
  journalTopic: EntityIdSchema,
  ordersTopic: EntityIdSchema,
  /** The rules hash published in `set-rules` (= `policyOf()`); null for an agent without a vault. */
  rulesHash: Bytes32Schema.nullable(),
  bornAt: IsoDateTimeSchema,
});
export type AgentsJsonAgent = z.infer<typeof AgentsJsonAgentSchema>;

export const AgentsJsonSchema = z
  .object({
    version: z.literal(1),
    /** The owner's public account (`0.0.x`), never its key; null before the owner wallet exists. */
    owner: EntityIdSchema.nullable(),
    agents: z.array(AgentsJsonAgentSchema).max(64),
  })
  .refine((file) => new Set(file.agents.map((a) => a.id)).size === file.agents.length, "agent ids must be unique");
export type AgentsJson = z.infer<typeof AgentsJsonSchema>;

/** An empty registry, as `fleet_launch` creates it the first time. */
export function emptyAgentsJson(owner: string | null = null): AgentsJson {
  return AgentsJsonSchema.parse({ version: 1, owner, agents: [] });
}
