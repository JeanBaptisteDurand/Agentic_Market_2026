/**
 * What the indexer (lane B, `services/api`) serves to the panel and to the agent page
 * (lane D, lane B): `GET /api/fleet?owner=<0.0.x>`, `GET /api/agents/:id` and
 * `GET /api/templates` (spec S4 § 2.1, spec S7 § 8). Field names are the ones proposed in
 * spec S4 § 2.1; docs/contracts/fleet-api.md describes each field with an example.
 *
 * Public data only: no key, no content of `~/.config/<name>/`. Amounts are base-unit
 * strings; times are ISO 8601 UTC; links are HashScan links without `@`.
 *
 * These schemas strip unknown fields (a newer indexer can add fields without breaking an
 * older panel); a missing or malformed field is an error.
 */
import { z } from "zod";
import { AgentRowStateSchema, AlertSchema } from "./agentState.ts";
import { JournalEntryKindSchema } from "./hcsMessages.ts";
import {
  AgentNameSchema,
  AiModelIdSchema,
  BaseUnitsSchema,
  Bytes32Schema,
  ContractRefSchema,
  EntityIdSchema,
  HashscanUrlSchema,
  HttpsUrlSchema,
  IsoDateTimeSchema,
  TemplateIdSchema,
} from "./primitives.ts";
import { VaultRulesSchema } from "./vaultRules.ts";

/** Where the data comes from: our indexer, or the panel's direct fallback on the mirror node. */
export const DataSourceSchema = z.enum(["indexer", "mirror node"]);
export type DataSource = z.infer<typeof DataSourceSchema>;

/** The budget of one token for today, in the token's base units. */
export const TokenBudgetSchema = z.object({
  tokenId: EntityIdSchema,
  /** Display symbol: `USDC` (Circle `0.0.429274`), `USDC (SaucerSwap)` (`0.0.5449`), `WHBAR`. */
  symbol: z.string().min(1).max(24),
  decimals: z.number().int().min(0).max(18),
  spentToday: BaseUnitsSchema,
  dailyCap: BaseUnitsSchema,
  maxPerOp: BaseUnitsSchema,
  /** What remains of the owner's HIP-336 allowance to the vault (mirror node); null if unknown. */
  allowanceLeft: BaseUnitsSchema.nullable(),
});
export type TokenBudget = z.infer<typeof TokenBudgetSchema>;

export const AgentBudgetSchema = z.object({
  tokens: z.array(TokenBudgetSchema).max(8),
  /** Circle USDC spent today on AI decisions (via `topUp`); null for an agent without AI. */
  aiSpentToday: BaseUnitsSchema.nullable(),
  /** The `topUp` sub-cap per 24 h, Circle USDC base units; null without a vault. */
  topUpDailyCap: BaseUnitsSchema.nullable(),
  /** The agent account's HBAR balance, in tinybars. */
  hbarBalance: BaseUnitsSchema,
});
export type AgentBudget = z.infer<typeof AgentBudgetSchema>;

/** The machine that hosts the agent (the fleet host) and its admission on Hedera. */
export const HostInfoSchema = z.object({
  account: EntityIdSchema,
  admitted: z.boolean(),
  expiresAt: IsoDateTimeSchema.nullable(),
  admissionUrl: HashscanUrlSchema.nullable(),
});
export type HostInfo = z.infer<typeof HostInfoSchema>;

export const LastActionSchema = z.object({
  /** Written by the indexer from structured journal data (never an AI's words), 60 characters at most. */
  text: z.string().min(1).max(60),
  at: IsoDateTimeSchema,
  url: HashscanUrlSchema.nullable(),
});
export type LastAction = z.infer<typeof LastActionSchema>;

/** One agent of `GET /api/fleet`. */
export const FleetAgentSchema = z.object({
  /** The short name, unique per owner (`dca-1`); `fleet_list` calls it `id`. */
  name: AgentNameSchema,
  template: TemplateIdSchema,
  /** The model id that takes the agent's AI decisions; null for an agent without AI. */
  aiModel: AiModelIdSchema.nullable(),
  state: AgentRowStateSchema,
  stateSince: IsoDateTimeSchema,
  /** For `paused`: who paused it. */
  pausedBy: z.enum(["owner", "guardian"]).nullable(),
  /** The agent's Hedera account (born in the enclave). */
  account: EntityIdSchema,
  /** The agent's vault; null for an agent without one (the Sentinel). */
  vault: ContractRefSchema.nullable(),
  journalTopic: EntityIdSchema,
  ordersTopic: EntityIdSchema,
  /** The ERC-8004 identity token id, as a decimal string; null until registered. */
  erc8004AgentId: z.string().regex(/^(0|[1-9]\d{0,77})$/).nullable(),
  host: HostInfoSchema.nullable(),
  budget: AgentBudgetSchema,
  /** `policyOf()` of the vault, if the read is delivered (spec S1 § 4.1). */
  policyHash: Bytes32Schema.nullable(),
  /** `isStopped()` of the vault, if the read is delivered. */
  isStopped: z.boolean().nullable(),
  lastAction: LastActionSchema.nullable(),
  nextTurn: IsoDateTimeSchema.nullable(),
  alerts: z.array(AlertSchema).max(16),
});
export type FleetAgent = z.infer<typeof FleetAgentSchema>;

/** `GET /api/fleet?owner=<0.0.x>`. */
export const FleetResponseSchema = z.object({
  updatedAt: IsoDateTimeSchema,
  source: DataSourceSchema,
  /** The owner account of the query. */
  owner: EntityIdSchema,
  agents: z.array(FleetAgentSchema).max(64),
});
export type FleetResponse = z.infer<typeof FleetResponseSchema>;

/** One line of the journal, ready to show (the 20 newest in `GET /api/agents/:id`; also `fleet_logs`). */
export const JournalRowSchema = z.object({
  /** The HCS sequence number (of the first chunk). */
  sequence: z.number().int().min(1),
  at: IsoDateTimeSchema,
  kind: JournalEntryKindSchema,
  /** A short summary written by our code (`Bought 4.12 HBAR for 0.50 USDC on V2`). */
  text: z.string().min(1).max(120),
  /** The reason, filtered again by the reader (src/textFilter.ts); null when there is none. Display only. */
  reason: z.string().max(200).nullable(),
  /** The model that took this AI decision (shown as "AI decision (DeepSeek V4.1 Flash)"); null otherwise. */
  aiModel: AiModelIdSchema.nullable(),
  url: HashscanUrlSchema.nullable(),
  /** True for the demo's refusal and the Sentinel's TEST reading. */
  test: z.boolean(),
});
export type JournalRow = z.infer<typeof JournalRowSchema>;

export const RefusalRowSchema = z.object({
  at: IsoDateTimeSchema,
  refusedBy: z.enum(["vault", "allowance", "host"]),
  reason: z.string().max(200),
  url: HashscanUrlSchema.nullable(),
  /** The demo's refusal (`fleet_test_vault`) is marked `test`. */
  test: z.boolean(),
});
export type RefusalRow = z.infer<typeof RefusalRowSchema>;

/** P2, the green light: a spend waiting for `approve`. */
export const ApprovalRowSchema = z.object({
  requestId: z.string().regex(/^[0-9]{1,20}$/),
  amount: BaseUnitsSchema,
  tokenId: EntityIdSchema,
  expiresAt: IsoDateTimeSchema,
  status: z.enum(["pending", "approved", "executed", "expired"]),
});
export type ApprovalRow = z.infer<typeof ApprovalRowSchema>;

/** The rules published in `set-rules`, and whether their hash matches the vault. */
export const AgentRulesSchema = z.object({
  json: VaultRulesSchema,
  /** keccak256 of the canonical rules JSON (as published in `set-rules`). */
  hash: Bytes32Schema,
  /** What the vault's `policyOf()` returns; null if the read is not delivered. */
  onChainHash: Bytes32Schema.nullable(),
  /** `hash === onChainHash`; null when `onChainHash` is null. */
  matches: z.boolean().nullable(),
  /** The `set-rules` message on HashScan. */
  url: HashscanUrlSchema.nullable(),
});
export type AgentRules = z.infer<typeof AgentRulesSchema>;

export const AgentLinksSchema = z.object({
  vault: HashscanUrlSchema.nullable(),
  /** The ERC-8004 identity (a page of our site, or the registry contract on HashScan). */
  identity: HttpsUrlSchema.nullable(),
  hostAdmission: HashscanUrlSchema.nullable(),
  ordersTopic: HashscanUrlSchema,
  journalTopic: HashscanUrlSchema,
});
export type AgentLinks = z.infer<typeof AgentLinksSchema>;

/** `GET /api/agents/:id`, where `:id` is the agent's account `0.0.x`: the fleet row plus the detail. */
export const AgentDetailSchema = FleetAgentSchema.extend({
  updatedAt: IsoDateTimeSchema,
  source: DataSourceSchema,
  owner: EntityIdSchema,
  rules: AgentRulesSchema.nullable(),
  /** The 20 newest journal lines, newest first. */
  journal: z.array(JournalRowSchema).max(20),
  refusals: z.array(RefusalRowSchema).max(50),
  /** P2; empty when the green light is not delivered. */
  approvals: z.array(ApprovalRowSchema).max(20),
  links: AgentLinksSchema,
});
export type AgentDetail = z.infer<typeof AgentDetailSchema>;

/** An agent template that really runs (the "Agent templates" page, the panel's empty state). */
export const TemplateSchema = z.object({
  id: TemplateIdSchema,
  /** Display name (`Smart DCA+`). */
  name: z.string().min(1).max(40),
  /** The sentence to type in Claude Code ("Use this example" fills it in). */
  examplePrompt: z.string().min(1).max(200),
  /** What the agent pays for (`its AI decisions, 0.015 USDC each, via x402`). */
  paysFor: z.string().min(1).max(120),
  /** What protects the owner (`vault caps per token`, `HIP-336 allowances`, `stop at any time`). */
  protections: z.array(z.string().min(1).max(80)).min(1).max(8),
  /** Price per action in Circle USDC base units; null when the agent buys nothing (the Sentinel). */
  pricePerAction: BaseUnitsSchema.nullable(),
  aiModel: AiModelIdSchema.nullable(),
  /** The page of an agent of this template that runs now; null if none runs. */
  liveAgentUrl: HttpsUrlSchema.nullable(),
});
export type Template = z.infer<typeof TemplateSchema>;

/** `GET /api/templates`: only templates that ran end to end, never a P3 one. */
export const TemplatesResponseSchema = z.object({
  updatedAt: IsoDateTimeSchema,
  templates: z.array(TemplateSchema).max(16),
});
export type TemplatesResponse = z.infer<typeof TemplatesResponseSchema>;
