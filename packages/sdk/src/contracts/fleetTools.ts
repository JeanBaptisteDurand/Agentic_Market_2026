/**
 * The `fleet_*` tools of the local MCP (lane C writes them, lane D registers them and the
 * panel calls them): their inputs and their structured outputs (spec S3 § 3, spec S6 § 4,
 * spec S7 § 6 and § 8.1). docs/contracts/fleet-tools.md lists inputs, outputs, errors and
 * which tools must open the confirmation dialog (I15).
 *
 * Every output is `{ ok: true, ... }` or `{ ok: false, error: { code, message } }`.
 * Inputs typed by a person or a model use decimal amounts (`"2.00"`); outputs use base units.
 */
import { z } from "zod";
import { AgentRowStateSchema } from "./agentState.ts";
import { AgentsJsonAgentSchema } from "./agentsJson.ts";
import { FleetAgentSchema, JournalRowSchema } from "./fleetApi.ts";
import {
  AgentNameSchema,
  AiModelIdSchema,
  BaseUnitsSchema,
  Bytes32Schema,
  EntityIdSchema,
  HashscanUrlSchema,
  HbarDecimalSchema,
  IsoDateTimeSchema,
  TemplateIdSchema,
  TransactionIdSchema,
  TxRefSchema,
  UsdcDecimalSchema,
} from "./primitives.ts";
import { VaultRulesSchema } from "./vaultRules.ts";

export const FLEET_TOOL_NAMES = [
  "fleet_list",
  "fleet_plan",
  "fleet_launch",
  "fleet_status",
  "fleet_logs",
  "fleet_pause",
  "fleet_resume",
  "fleet_stop",
  "fleet_topup",
  "fleet_test_vault",
  "fleet_test_sentinel",
  "fleet_approve",
] as const;
export type FleetToolName = (typeof FLEET_TOOL_NAMES)[number];

/**
 * I15: the fleet spends. Before signing anything, the MCP opens its confirmation dialog
 * (an elicitation) with at least one mandatory field (type the total budget, or tick
 * "I confirm", unticked by default). Missing, wrong, declined or empty → nothing is signed;
 * a host that cannot show the dialog → the MCP refuses.
 */
export const FLEET_SPEND_TOOLS = ["fleet_launch", "fleet_topup", "fleet_test_vault", "fleet_approve"] as const satisfies readonly FleetToolName[];

/** The tools the panel mod may call with `$.mcp.call` (spec S3 § 3; `fleet_approve` in P2). */
export const FLEET_PANEL_TOOLS = [
  "fleet_list",
  "fleet_pause",
  "fleet_resume",
  "fleet_stop",
  "fleet_topup",
  "fleet_logs",
  "fleet_test_vault",
  "fleet_approve",
] as const satisfies readonly FleetToolName[];

export function isFleetSpendTool(name: string): boolean {
  return (FLEET_SPEND_TOOLS as readonly string[]).includes(name);
}

// ---------------------------------------------------------------- errors

export const FLEET_ERROR_CODES = [
  /** The input does not match the tool's schema. */
  "invalid-input",
  "unknown-agent",
  "unknown-draft",
  "draft-expired",
  /** `fleet_plan` was asked what to buy: we transcribe the person's rule, we never recommend. */
  "no-recommendation",
  /** I15: the host (Claude Code, OpenCode) cannot show the confirmation dialog: refused. */
  "confirmation-unsupported",
  /** I15: the person declined or cancelled the dialog. */
  "confirmation-declined",
  /** I15: the mandatory field is missing, empty or wrong. */
  "confirmation-invalid",
  /** `~/.config/<name>/owner.json` does not exist (never the `init` wallet, I11). */
  "owner-wallet-missing",
  "insufficient-funds",
  /** The agent is stopped (killed, or past its end date): it cannot be resumed or topped up. */
  "agent-stopped",
  /** The piece is not delivered (the Sentinel, the green light). */
  "not-supported",
  "network-error",
  /** A Hedera transaction failed (the message says which, with its link when there is one). */
  "chain-error",
  "host-unreachable",
  "timeout",
] as const;
export const FleetErrorCodeSchema = z.enum(FLEET_ERROR_CODES);
export type FleetErrorCode = z.infer<typeof FleetErrorCodeSchema>;

export const FleetToolErrorSchema = z.object({
  ok: z.literal(false),
  error: z.object({
    code: FleetErrorCodeSchema,
    /** English, for the person and the model; never a key, never a keyed URL. */
    message: z.string().min(1).max(300),
  }),
});
export type FleetToolError = z.infer<typeof FleetToolErrorSchema>;

function toolResult<T extends z.ZodRawShape>(shape: T) {
  return z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), ...shape }), FleetToolErrorSchema]);
}

// ---------------------------------------------------------------- shared pieces

/** A message written on an HCS topic: its topic, sequence number, transaction and link. */
export const HcsRefSchema = z.object({
  topicId: EntityIdSchema,
  sequence: z.number().int().min(1),
  txId: TransactionIdSchema,
  url: HashscanUrlSchema,
});
export type HcsRef = z.infer<typeof HcsRefSchema>;

export const DraftIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{3,39}$/, "expected a draft id like draft-7f3a9c");

/** One step of `fleet_launch` (spec S6 § 4): 1 confirmation, 2 vault, 3 allowances, 4 orders topic and set-rules, 5 birth, 6 HBAR, journal and ERC-8004, 7 registerAgent and agents.json. */
export const LaunchStepSchema = z.object({
  step: z.number().int().min(1).max(7),
  label: z.string().min(1).max(60),
  /** The step's transaction on HashScan; null for a step without one (the confirmation). */
  url: HashscanUrlSchema.nullable(),
});
export type LaunchStep = z.infer<typeof LaunchStepSchema>;

/** A launch in progress (spec S7 § 8.1). */
export const LaunchSchema = z.object({
  draftId: DraftIdSchema,
  /** The step running now, 1 to 7 (the agent shows "Starting 3/7"). */
  step: z.number().int().min(1).max(7),
  stepLabel: z.string().min(1).max(60),
  /** The steps already done, with their links. */
  steps: z.array(LaunchStepSchema).max(7),
});
export type Launch = z.infer<typeof LaunchSchema>;

/** What `fleet_plan` transcribed: rules and total budget. Nothing is signed, nothing is recommended. */
export const DraftSchema = z.object({
  draftId: DraftIdSchema,
  template: TemplateIdSchema,
  aiModel: AiModelIdSchema.nullable(),
  /** The rules as they would be published; `fleet_launch` sets `endsAt` again from the launch time. */
  rules: VaultRulesSchema,
  rulesHash: Bytes32Schema,
  durationDays: z.number().int().min(1).max(30),
  /** The total budget the confirmation dialog shows, in base units. */
  totalBudget: z.object({
    /** SaucerSwap USDC `0.0.5449` (swaps). */
    saucerUsdc: BaseUnitsSchema,
    /** Circle USDC `0.0.429274` (`topUp` and `pay`: the agent's AI). */
    circleUsdc: BaseUnitsSchema,
    /** HBAR for the agent's fees, in tinybars. */
    hbar: BaseUnitsSchema,
  }),
  /** The card the panel shows ("Draft: Smart DCA+ · 0.50/trade · 2.00/day · 7 days · total budget …"). */
  card: z.string().min(1).max(200),
  expiresAt: IsoDateTimeSchema,
});
export type Draft = z.infer<typeof DraftSchema>;

const AgentInput = { agent: AgentNameSchema };

// ---------------------------------------------------------------- inputs

export const FleetListInputSchema = z.strictObject({});
export const FleetPlanInputSchema = z.strictObject({
  /** The person's sentence ("buy HBAR every hour when it's cheap, max 2 USDC a day, for a week"). */
  instruction: z.string().min(1).max(500),
});
export const FleetLaunchInputSchema = z.strictObject({ draftId: DraftIdSchema });
export const FleetStatusInputSchema = z.strictObject(AgentInput);
export const FleetLogsInputSchema = z.strictObject({ ...AgentInput, limit: z.number().int().min(1).max(50).optional() });
export const FleetPauseInputSchema = z.strictObject(AgentInput);
export const FleetResumeInputSchema = z.strictObject(AgentInput);
export const FleetStopInputSchema = z.strictObject(AgentInput);
export const FleetTopupInputSchema = z
  .strictObject({
    ...AgentInput,
    /** Raise the SaucerSwap USDC allowance by this much (decimal, 6 digits at most). */
    saucerUsdc: UsdcDecimalSchema.optional(),
    /** Raise the Circle USDC allowance by this much. */
    circleUsdc: UsdcDecimalSchema.optional(),
    /** Send this much HBAR to the agent's account. */
    hbar: HbarDecimalSchema.optional(),
  })
  .refine(
    (i) => [i.saucerUsdc, i.circleUsdc, i.hbar].some((v) => v !== undefined && /[1-9]/.test(v)),
    "give at least one amount above zero",
  );
export const FleetTestVaultInputSchema = z.strictObject({
  ...AgentInput,
  /** SaucerSwap USDC to try to swap; default "200" (spec S6 § 5). */
  amount: UsdcDecimalSchema.optional(),
});
export const FleetTestSentinelInputSchema = z.strictObject(AgentInput);
export const FleetApproveInputSchema = z.strictObject({ ...AgentInput, requestId: z.string().regex(/^[0-9]{1,20}$/) });

// ---------------------------------------------------------------- outputs

export const FleetListOutputSchema = toolResult({
  /** The owner's public account; null before `owner.json` exists. Never a key. */
  owner: EntityIdSchema.nullable(),
  agents: z.array(AgentsJsonAgentSchema).max(64),
  launches: z.array(LaunchSchema).max(8),
});
export const FleetPlanOutputSchema = toolResult({ draft: DraftSchema });
export const FleetLaunchOutputSchema = toolResult({
  agent: AgentsJsonAgentSchema,
  steps: z.array(LaunchStepSchema).length(7),
});
export const FleetStatusOutputSchema = toolResult({ agent: FleetAgentSchema });
export const FleetLogsOutputSchema = toolResult({
  agent: AgentNameSchema,
  /** Newest first; reasons filtered (spec S7 § 10.3). */
  lines: z.array(JournalRowSchema).max(50),
});

const OrderResultShape = {
  agent: AgentNameSchema,
  /** The state read on chain after the order. */
  state: AgentRowStateSchema,
  /** The order written on `orders-<agent>` ("HCS ✓ ↗"). */
  order: HcsRefSchema,
  /** The vault call ("vault ✓ ↗"); null for an agent without a vault. */
  vaultTx: TxRefSchema.nullable(),
};
export const FleetPauseOutputSchema = toolResult(OrderResultShape);
export const FleetResumeOutputSchema = toolResult(OrderResultShape);
export const FleetStopOutputSchema = toolResult({
  ...OrderResultShape,
  /** The person ticked "Also set its allowances to 0?" and it was done. */
  allowancesZeroed: z.boolean(),
  allowanceTxs: z.array(TxRefSchema).max(4),
});
export const FleetTopupOutputSchema = toolResult({
  agent: AgentNameSchema,
  allowances: z
    .array(z.object({ tokenId: EntityIdSchema, previous: BaseUnitsSchema, current: BaseUnitsSchema, tx: TxRefSchema }))
    .max(4),
  /** Tinybars sent to the agent; null if none. */
  hbarSent: BaseUnitsSchema.nullable(),
  hbarTx: TxRefSchema.nullable(),
});
export const FleetTestVaultOutputSchema = toolResult({
  agent: AgentNameSchema,
  /** The `test-vault` order. */
  order: HcsRefSchema,
  /** `refused`: the expected result; `pending`: no answer from the host yet; `unexpected-success`: an alarm. */
  outcome: z.enum(["refused", "pending", "unexpected-success"]),
  /** `vault`: CONTRACT_REVERT_EXECUTED by our contract; `allowance`: AMOUNT_EXCEEDS_ALLOWANCE. */
  refusedBy: z.enum(["vault", "allowance"]).nullable(),
  /** The refused (reverted) transaction. */
  tx: TxRefSchema.nullable(),
  reason: z.string().max(200).nullable(),
});
export const FleetTestSentinelOutputSchema = toolResult({
  agent: AgentNameSchema,
  /** The `test-sentinel` order (a fake reading, marked TEST). */
  order: HcsRefSchema,
  outcome: z.enum(["paused", "pending", "no-pause"]),
  /** The real pauses it triggered. */
  pausedVaults: z.array(z.object({ agentAccount: EntityIdSchema, tx: TxRefSchema })).max(8),
});
export const FleetApproveOutputSchema = toolResult({
  agent: AgentNameSchema,
  requestId: z.string().regex(/^[0-9]{1,20}$/),
  tx: TxRefSchema,
});

export type FleetListOutput = z.infer<typeof FleetListOutputSchema>;
export type FleetPlanOutput = z.infer<typeof FleetPlanOutputSchema>;
export type FleetLaunchOutput = z.infer<typeof FleetLaunchOutputSchema>;
export type FleetStatusOutput = z.infer<typeof FleetStatusOutputSchema>;
export type FleetLogsOutput = z.infer<typeof FleetLogsOutputSchema>;
export type FleetPauseOutput = z.infer<typeof FleetPauseOutputSchema>;
export type FleetResumeOutput = z.infer<typeof FleetResumeOutputSchema>;
export type FleetStopOutput = z.infer<typeof FleetStopOutputSchema>;
export type FleetTopupOutput = z.infer<typeof FleetTopupOutputSchema>;
export type FleetTestVaultOutput = z.infer<typeof FleetTestVaultOutputSchema>;
export type FleetTestSentinelOutput = z.infer<typeof FleetTestSentinelOutputSchema>;
export type FleetApproveOutput = z.infer<typeof FleetApproveOutputSchema>;

/** Every tool: its schemas, whether it spends (I15), whether the panel may call it, and its priority. */
export const FLEET_TOOLS = {
  fleet_list: { input: FleetListInputSchema, output: FleetListOutputSchema, spends: false, panel: true, priority: "P0" },
  fleet_plan: { input: FleetPlanInputSchema, output: FleetPlanOutputSchema, spends: false, panel: false, priority: "P0" },
  fleet_launch: { input: FleetLaunchInputSchema, output: FleetLaunchOutputSchema, spends: true, panel: false, priority: "P0" },
  fleet_status: { input: FleetStatusInputSchema, output: FleetStatusOutputSchema, spends: false, panel: false, priority: "P0" },
  fleet_logs: { input: FleetLogsInputSchema, output: FleetLogsOutputSchema, spends: false, panel: true, priority: "P0" },
  fleet_pause: { input: FleetPauseInputSchema, output: FleetPauseOutputSchema, spends: false, panel: true, priority: "P0" },
  fleet_resume: { input: FleetResumeInputSchema, output: FleetResumeOutputSchema, spends: false, panel: true, priority: "P0" },
  fleet_stop: { input: FleetStopInputSchema, output: FleetStopOutputSchema, spends: false, panel: true, priority: "P0" },
  fleet_topup: { input: FleetTopupInputSchema, output: FleetTopupOutputSchema, spends: true, panel: true, priority: "P0" },
  fleet_test_vault: { input: FleetTestVaultInputSchema, output: FleetTestVaultOutputSchema, spends: true, panel: true, priority: "P0" },
  fleet_test_sentinel: { input: FleetTestSentinelInputSchema, output: FleetTestSentinelOutputSchema, spends: false, panel: false, priority: "P1" },
  fleet_approve: { input: FleetApproveInputSchema, output: FleetApproveOutputSchema, spends: true, panel: true, priority: "P2" },
} as const satisfies Record<FleetToolName, { input: z.ZodType; output: z.ZodType; spends: boolean; panel: boolean; priority: "P0" | "P1" | "P2" }>;
