/**
 * `~/.config/<name>/agents.json`: the owner's local registry of agents (ARCHITECTURE § 5.6,
 * spec S3 § 3). Written by `fleet_launch`, read by the MCP only: never by the panel mod
 * (I15). It holds public data only (ids, topics, hashes), never a key.
 */
import { z } from "zod";
import { AgentNameSchema, AiModelIdSchema, Bytes32Schema, ContractRefSchema, EntityIdSchema, IsoDateTimeSchema, TemplateIdSchema } from "./primitives.ts";

/** One agent of the registry; `fleet_list` returns these objects as they are (spec S7 § 8.1). */
export const AgentsJsonAgentSchema = z.object({
  /** The short name, unique per owner (`dca-1`); the API calls it `name`. */
  id: AgentNameSchema,
  template: TemplateIdSchema,
  aiModel: AiModelIdSchema.nullable(),
  /** The agent's Hedera account. */
  account: EntityIdSchema,
  vault: ContractRefSchema.nullable(),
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
