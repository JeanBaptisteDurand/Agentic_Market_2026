/**
 * What the indexer (lane B, `services/api`) serves to the panel and to the agent page
 * (lane D, lane B): `GET /api/fleet?owner=<0.0.x>`, `GET /api/agents/<name>?owner=<0.0.x>`
 * and `GET /api/templates` (spec S4 § 2.1, spec S7 § 8). docs/contracts/fleet-api.md
 * describes each field with an example.
 *
 * The top-level names are those of spec S4 § 2.1; the sub-fields are the ones the panel
 * already reads (packages/claude-plugin/types/index.d.ts), so that the indexer and the panel
 * agree.
 *
 * Public data only: no key, nothing from `~/.config/<name>/`. Amounts are exact decimal
 * strings in token units (`"0.50"` USDC, `"24.12"` HBAR): these are display APIs. `template`
 * and `aiModel` are display names (`Smart DCA+`, `DeepSeek V4.1 Flash`). Times are ISO 8601
 * UTC; links are HashScan links without `@`. Unknown fields are ignored (stripped).
 */
import { z } from "zod";
import { AgentRowStateSchema, AlertSchema } from "./agentState.ts";
import { BornReferenceSchema, JournalTypeSchema } from "./hcsMessages.ts";
import {
  AddressSchema,
  AgentNameSchema,
  Bytes32Schema,
  EntityIdSchema,
  HashscanUrlSchema,
  HexBytesSchema,
  HttpsUrlSchema,
  IsoDateTimeSchema,
  TemplateIdSchema,
} from "./primitives.ts";
import { SWAP_VENUES, VaultRulesSchema, isSwapPathShape } from "./vaultRules.ts";

/** Where the data comes from: our indexer, or the panel's direct fallback on the mirror node. */
export const DataSourceSchema = z.enum(["indexer", "mirror node"]);
export type DataSource = z.infer<typeof DataSourceSchema>;

/** An exact amount in token units, as a decimal string (`"0.50"`, `"14"`, `"24.12"`). */
export const TokenAmountSchema = z.string().regex(/^\d+(?:\.\d{1,18})?$/, "expected a decimal amount in token units, like 0.50");

/** A display name (`Smart DCA+`, `DeepSeek V4.1 Flash`): `templateLabel(id)`, `aiModelLabel(id)`. */
export const DisplayNameSchema = z.string().min(1).max(40);

/** The budget of one token for today, in token units. */
export const TokenBudgetSchema = z.object({
  tokenId: EntityIdSchema,
  /** `USDC` (Circle `0.0.429274` or SaucerSwap `0.0.5449`), `WHBAR`. */
  symbol: z.string().min(1).max(24),
  spentToday: TokenAmountSchema,
  dailyCap: TokenAmountSchema,
  maxPerOperation: TokenAmountSchema,
  /** What remains of the owner's HIP-336 allowance to the vault (mirror node); null if unknown. */
  allowanceLeft: TokenAmountSchema.nullable(),
});
export type TokenBudget = z.infer<typeof TokenBudgetSchema>;

export const AgentBudgetSchema = z.object({
  /** The trading token first. */
  tokens: z.array(TokenBudgetSchema).max(8),
  /** Circle USDC spent today on the agent's AI decisions (via `topUp`); null without AI. */
  aiSpentToday: TokenAmountSchema.nullable(),
  /** The `topUp` sub-cap per 24 h (Circle USDC); null without a vault. */
  topUpDailyCap: TokenAmountSchema.nullable(),
  /** HBAR on the agent's account. */
  hbarBalance: TokenAmountSchema,
});
export type AgentBudget = z.infer<typeof AgentBudgetSchema>;

/** The machine that hosts the agent (the fleet host) and its admission on Hedera. */
export const HostInfoSchema = z.object({
  account: EntityIdSchema,
  admittedAt: IsoDateTimeSchema.nullable(),
  expiresAt: IsoDateTimeSchema.nullable(),
  admissionLink: HashscanUrlSchema.nullable(),
});
export type HostInfo = z.infer<typeof HostInfoSchema>;

export const LastActionSchema = z.object({
  /** Written by the indexer from structured journal data (never an AI's words), 60 characters at most. */
  text: z.string().min(1).max(60),
  at: IsoDateTimeSchema,
  link: HashscanUrlSchema.nullable(),
  /** The action was a refusal by the vault. */
  isRefusal: z.boolean().optional(),
  /** The demo's refusal (`fleet_test_vault`), marked "test". */
  isTest: z.boolean().optional(),
});
export type LastAction = z.infer<typeof LastActionSchema>;

/** One agent of `GET /api/fleet`. */
export const FleetAgentSchema = z.object({
  /** The short name, unique per owner (`dca-1`); `fleet_list` calls it `id`. */
  name: AgentNameSchema,
  /** The template's display name (`Smart DCA+`). */
  template: DisplayNameSchema,
  /** The display name of the model that takes the agent's AI decisions; null without AI. */
  aiModel: DisplayNameSchema.nullable(),
  state: AgentRowStateSchema,
  stateSince: IsoDateTimeSchema,
  /** The agent's Hedera account (born in the enclave). */
  account: EntityIdSchema,
  /** Its vault, `0.0.x` (an EVM address is accepted); null for an agent without one (the Sentinel). */
  vault: z.union([EntityIdSchema, AddressSchema]).nullable(),
  journalTopic: EntityIdSchema,
  ordersTopic: EntityIdSchema,
  /** The ERC-8004 identity token id, as a decimal string; null until registered. */
  erc8004AgentId: z.string().regex(/^(0|[1-9]\d{0,77})$/).nullable(),
  host: HostInfoSchema.nullable(),
  budget: AgentBudgetSchema.nullable(),
  /** `policyOf()` of the vault, if that read is delivered (spec S1 § 4.1). */
  policyHash: Bytes32Schema.nullable().optional(),
  /** `isStopped()` of the vault, if delivered. */
  isStopped: z.boolean().nullable().optional(),
  lastAction: LastActionSchema.nullable(),
  nextTurn: IsoDateTimeSchema.nullable(),
  alerts: z.array(AlertSchema).max(16),
  /** For `paused`: who paused it, the owner or the Sentinel. */
  pausedBy: z.enum(["owner", "sentinel"]).nullable().optional(),
  /** For a Sentinel: the names of the agents it watches ("Sentinel · watching dca-1"). */
  watching: z.array(AgentNameSchema).max(16).optional(),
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

/** One line of the journal, ready to show (the 20 newest in `GET /api/agents/…`; also `fleet_logs`). */
export const JournalRowSchema = z.object({
  at: IsoDateTimeSchema,
  /** The line: the decision (`Buy 0.50 USDC of HBAR on V2`) or our summary of the action, 60 characters at most. */
  decision: z.string().min(1).max(60),
  /** The reason, filtered again by the reader (`filterReason`); null when there is none. Display only. */
  reason: z.string().max(200).nullable(),
  /** The model that took this AI decision (shown as "AI decision (DeepSeek V4.1 Flash)"); null otherwise. */
  aiModel: DisplayNameSchema.nullable(),
  link: HashscanUrlSchema.nullable(),
  isRefusal: z.boolean().optional(),
  /** The demo's refusal and the Sentinel's TEST reading. */
  isTest: z.boolean().optional(),
  /** The journal message type (`decision`, `action`, `refusal`…). */
  type: JournalTypeSchema.optional(),
  /** The HCS sequence number of the message. */
  sequence: z.number().int().min(1).optional(),
});
export type JournalRow = z.infer<typeof JournalRowSchema>;

export const RefusalRowSchema = z.object({
  at: IsoDateTimeSchema,
  /** `Refused by vault: 200 > daily cap` (our words, 80 characters at most). */
  text: z.string().min(1).max(80),
  link: HashscanUrlSchema.nullable(),
  /** The demo's refusal (`fleet_test_vault`) is marked `test`. */
  isTest: z.boolean().optional(),
  refusedBy: z.enum(["vault", "allowance", "host"]).optional(),
});
export type RefusalRow = z.infer<typeof RefusalRowSchema>;

/** `AgentVault.REQUEST_TTL`: the owner approves a request within 1 hour of it, or never. */
export const VAULT_REQUEST_TTL_SECONDS = 3600;
/** `AgentVault.APPROVAL_WINDOW`: once approved, the agent has 30 minutes to make the spend. */
export const VAULT_APPROVAL_WINDOW_SECONDS = 1800;

/**
 * P2, the green light: a spend waiting for the owner's `approve(id)`. Only the latest request of
 * each action (`pendingRequestOf(action)`), from the current agent, can be approved; `expiresAt`
 * is `requestedAt + VAULT_REQUEST_TTL_SECONDS` while pending, then `approvedUntil` once approved;
 * a request replaced by a newer one of the same action, or older than the TTL, is `expired`.
 */
/** `AgentVault.Action` of a request, in words. */
export const APPROVAL_ACTIONS = ["pay", "top-up", "swap"] as const;

/**
 * The one swap a request is for, as the vault recorded it (`LargeSwapRequested`): once approved,
 * the agent can make exactly this swap (same venue, path and minimum output) and nothing else.
 */
export const ApprovalSwapSchema = z
  .object({
    venue: z.enum(SWAP_VENUES),
    /** The packed path (V2: token, 3-byte fee, token, …; V1: token, token, …), lowercase hex. */
    path: HexBytesSchema,
    tokenIn: EntityIdSchema,
    tokenOut: EntityIdSchema,
    /** The output token's symbol (`WHBAR`). */
    symbolOut: z.string().min(1).max(24),
    /** The least output the swap accepts (`amountOutMin`), in `tokenOut` units. */
    minimumOut: TokenAmountSchema,
  })
  .superRefine((swap, ctx) => {
    if (typeof swap.path !== "string" || (swap.venue !== "V2" && swap.venue !== "V1")) return;
    if (!isSwapPathShape(swap.venue, (swap.path.length - 2) / 2)) ctx.addIssue({ code: "custom", path: ["path"], message: "not a swap path of this venue" });
  });
export type ApprovalSwap = z.infer<typeof ApprovalSwapSchema>;

export const ApprovalRowSchema = z.object({
  /** The vault's request id (what `fleet_approve` takes). */
  id: z.string().regex(/^[0-9]{1,20}$/),
  /** The amount in (for a swap: what leaves the vault). */
  amount: TokenAmountSchema,
  symbol: z.string().min(1).max(24),
  expiresAt: IsoDateTimeSchema,
  status: z.enum(["pending", "approved", "executed", "expired"]).optional(),
  tokenId: EntityIdSchema.optional(),
  /** Optional (added later; older readers ignore it): what the request is for. */
  action: z.enum(APPROVAL_ACTIONS).optional(),
  /** Optional, for `action: "swap"`: the exact route and minimum output the agent asked for. */
  swap: ApprovalSwapSchema.optional(),
});
export type ApprovalRow = z.infer<typeof ApprovalRowSchema>;

export const AgentLinksSchema = z.object({
  vault: HashscanUrlSchema.nullable(),
  /** The ERC-8004 identity (a page of our site, or the registry on HashScan). */
  identity: HttpsUrlSchema.nullable(),
  hostAdmission: HashscanUrlSchema.nullable(),
  /** The `orders-<agent>` topic. */
  orders: HashscanUrlSchema,
  /** The `journal-<agent>` topic. */
  journal: HashscanUrlSchema.optional(),
});
export type AgentLinks = z.infer<typeof AgentLinksSchema>;

/** A threshold order's reference as the agent detail gives it (the born message's, or its first `watch` line's). */
export const AgentReferenceSchema = BornReferenceSchema.extend({
  source: z.enum(["born", "watch"]),
  at: IsoDateTimeSchema,
  link: HashscanUrlSchema,
});
export type AgentReference = z.infer<typeof AgentReferenceSchema>;

/** `GET /api/agents/<name>?owner=<0.0.x>`: the fleet row of the agent, plus its detail. */
export const AgentDetailSchema = FleetAgentSchema.extend({
  updatedAt: IsoDateTimeSchema,
  source: DataSourceSchema,
  owner: EntityIdSchema,
  /** The rules published in `set-rules` (parsed from its `rulesJson`); null for an agent without a vault. */
  rules: VaultRulesSchema.nullable(),
  /** keccak256 of the published rules text; the panel compares it with `policyHash`. */
  rulesHash: Bytes32Schema.nullable(),
  /** The 20 newest journal lines, newest first. */
  journal: z.array(JournalRowSchema).max(20),
  refusals: z.array(RefusalRowSchema).max(50),
  /** P2; empty when the green light is not delivered. */
  approvals: z.array(ApprovalRowSchema).max(20),
  links: AgentLinksSchema,
  /**
   * Optional (added later): a threshold order's reference, in USD: the price at its start and the
   * price at or under which it buys, with where it was written (`born` at activation, or the first
   * `watch` decision that set it) and that message's link. Null for a threshold order without a
   * reference yet; absent for other templates.
   */
  reference: AgentReferenceSchema.nullable().optional(),
});
export type AgentDetail = z.infer<typeof AgentDetailSchema>;

/** An agent template that really runs (the "Agent templates" page, the panel's empty state). */
export const TemplateSchema = z.object({
  id: TemplateIdSchema,
  /** Display name (`Smart DCA+`). */
  name: DisplayNameSchema,
  /** The sentence to type in Claude Code ("Use this example" fills it in). */
  sentence: z.string().min(1).max(160),
  /** What the agent pays for (`its AI decisions, 0.015 USDC each, via x402`). */
  paysFor: z.string().min(1).max(120),
  /** What protects the owner (`vault caps per token`, `HIP-336 allowances`, `stop at any time`). */
  protections: z.array(z.string().min(1).max(80)).min(1).max(8),
  /** Price per action in Circle USDC (token units); null when the agent buys nothing (the Sentinel). */
  pricePerAction: TokenAmountSchema.nullable(),
  aiModel: DisplayNameSchema.nullable(),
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
