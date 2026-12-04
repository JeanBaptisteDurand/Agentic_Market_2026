/**
 * The messages of our HCS topics (spec S1 § 5; docs/contracts/hcs-messages.md).
 *
 * Every message is one JSON object, written as canonical JSON (src/hcs.ts). Our own
 * messages carry `v` (format version, 1) and `type` (what the message is: `pause`,
 * `decision`, `ledger-line`…), with their fields beside it; the `skills` topic follows HCS-2
 * (`p: "hcs-2"`, `op`, `t_id`, `uid`, `metadata`, `m`) with our record under `skill`.
 *
 * | topic            | writer (submit key)           | messages                                   |
 * |------------------|-------------------------------|--------------------------------------------|
 * | `machines`       | platform or verifier          | `machine-proof`, `machine-verdict`         |
 * | `skills` (HCS-2) | platform                      | HCS-2 `register`, `update`, `delete`       |
 * | `verify`         | verifier                      | `verify-report`                            |
 * | `ledger-<agent>` | the sealed agent's own key    | `ledger-line` (1 KB, one chunk)            |
 * | `journal-<agent>`| the night agent's own key     | `born` first, then `decision`, `action`…   |
 * | `orders-<agent>` | the owner only                | `set-rules` first, then `pause`, `stop`…   |
 *
 * HCS is public and permanent: never a first name, an e-mail address or an IP address in
 * a message (CRITIQUE M5).
 */
import { z } from "zod";
import { rulesHashOfText } from "../rules.ts";
import { codePointLength, detectUnsafeText, MAX_REASON_CHARS } from "../textFilter.ts";
import { SignedBirthCertificateSchema } from "./birthCertificate.ts";
import { LedgerLineSchema } from "./ledgerLine.ts";
import {
  AgentNameSchema,
  AiModelIdSchema,
  BaseUnitsSchema,
  Bytes32Schema,
  EntityIdSchema,
  HttpsUrlSchema,
  LowercaseAddressSchema,
  MachineRoleSchema,
  PublicMachineUrlSchema,
  SemverSchema,
  SkillIdSchema,
  TemplateIdSchema,
  TransactionIdSchema,
  UnixSecondsSchema,
  UsdPriceSchema,
} from "./primitives.ts";
import { SkillSplitSchema, SkillStatusSchema } from "./skillManifest.ts";
import { VaultRulesSchema } from "./vaultRules.ts";

export const HCS_FORMAT_VERSION = 1;
const V = z.literal(HCS_FORMAT_VERSION);

/**
 * A reason written by an AI (or a short cause written by our code), as stored on HCS:
 * filtered by the writer (src/textFilter.ts `filterReason`) before it is sent: 200
 * characters at most, no link, no code, no instruction words. Readers filter again
 * before showing it, and show it only (spec S7 § 10.3).
 */
export const StoredReasonSchema = z
  .string()
  .min(1)
  .refine((r) => codePointLength(r) <= MAX_REASON_CHARS, `at most ${MAX_REASON_CHARS} characters`)
  .refine((r) => detectUnsafeText(r).length === 0, "the reason must be filtered (no link, code or instruction words)");

const Base64Schema = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, "expected base64");

// ---------------------------------------------------------------- machines

/** The raw Intel proof of a machine (several chunks: the quote alone is a few KB). */
export const MachineProofMessageSchema = z.object({
  v: V,
  type: z.literal("machine-proof"),
  role: MachineRoleSchema,
  /** The machine key's EVM address: its Hedera account, its receipt signer. */
  address: LowercaseAddressSchema,
  /** The machine's X25519 HPKE public key (32 bytes). */
  hpkePublicKey: Bytes32Schema,
  /** sha256 of the docker compose measured in RTMR3. */
  composeHash: Bytes32Schema,
  /** The TDX quote, base64. */
  quote: Base64Schema.min(4).max(24_000),
  /** The dstack event log, base64 of its JSON; may go in a second message if it is large. */
  eventLog: Base64Schema.max(60_000).optional(),
  /** `dstack-0.6.6` (I14). */
  osImage: z.string().regex(/^dstack-\d+\.\d+\.\d+$/),
  /** The Phala VM size (`tdx.small`): RTMR0 depends on it. */
  vmSize: z.string().regex(/^[a-z0-9.-]{1,32}$/),
  /**
   * Optional (added later; older messages lack it): the machine's public URL, its `PUBLIC_URL`
   * (the base of its paid routes, e.g. `<url>/v1/snapshot` for the data seller). Discovery only:
   * readers validate it (`publicMachineUrl`) and show it; the indexer never fetches it.
   */
  publicUrl: PublicMachineUrlSchema.optional(),
});

/** The verdict of an admission, with the link to the proof message. */
export const MachineVerdictMessageSchema = z.object({
  v: V,
  type: z.literal("machine-verdict"),
  role: MachineRoleSchema,
  address: LowercaseAddressSchema,
  imageId: Bytes32Schema,
  /** A: `admit` verified the quote on chain; C: our verifier did, then `admitAttested`. */
  route: z.enum(["A", "C"]),
  verdict: z.enum(["admitted", "refused"]),
  /** Why it was refused (our code's words). */
  reason: StoredReasonSchema.optional(),
  /** End of the admission, unix seconds (8 days by default). */
  expiresAt: UnixSecondsSchema.nullable(),
  admissionTxId: TransactionIdSchema.nullable(),
  /** The sequence number of the first chunk of the `machine-proof` message. */
  proofSequence: z.number().int().min(1),
});

export const MachinesTopicMessageSchema = z.discriminatedUnion("type", [MachineProofMessageSchema, MachineVerdictMessageSchema]);
export type MachinesTopicMessage = z.infer<typeof MachinesTopicMessageSchema>;

// ---------------------------------------------------------------- skills (HCS-2)

/** Our record of a skill version, copied from `SkillRegistry` (spec S1 § 2). */
export const SkillRecordSchema = z.object({
  id: SkillIdSchema,
  version: SemverSchema,
  manifestHash: Bytes32Schema,
  packageHash: Bytes32Schema,
  /** null for a local skill (no image). */
  imageId: Bytes32Schema.nullable(),
  /** Price per call in Circle USDC base units (micro-USDC), as in `SkillRegistry`. */
  price: BaseUnitsSchema,
  split: SkillSplitSchema,
  creator: LowercaseAddressSchema,
  status: SkillStatusSchema,
  reportHash: Bytes32Schema.nullable(),
  /** The `publish` or `setStatus` transaction. */
  txId: TransactionIdSchema,
});
export type SkillRecord = z.infer<typeof SkillRecordSchema>;

const Hcs2Base = {
  p: z.literal("hcs-2"),
  /** HCS-2: a memo, 500 characters at most. */
  m: z.string().max(500).optional(),
};
const UidSchema = z.string().regex(/^[1-9]\d*$/, "expected the sequence number of the register message");

export const SkillsTopicMessageSchema = z.discriminatedUnion("op", [
  /** A new skill version. `t_id` is the topic the entry points to (see docs/contracts/hcs-messages.md). */
  z.object({
    ...Hcs2Base,
    op: z.literal("register"),
    t_id: EntityIdSchema,
    metadata: z.string().max(1000).optional(),
    skill: SkillRecordSchema,
  }),
  /** A status change (`verified`, `flagged`, `revoked`…): `uid` is the register message's sequence number. */
  z.object({
    ...Hcs2Base,
    op: z.literal("update"),
    uid: UidSchema,
    t_id: EntityIdSchema,
    metadata: z.string().max(1000).optional(),
    skill: SkillRecordSchema,
  }),
  z.object({ ...Hcs2Base, op: z.literal("delete"), uid: UidSchema }),
]);
export type SkillsTopicMessage = z.infer<typeof SkillsTopicMessageSchema>;

/** The memo of the `skills` topic: HCS-2, indexed (every message counts), cache 1 day. */
export const SKILLS_TOPIC_MEMO = "hcs-2:0:86400";

// ---------------------------------------------------------------- verify

/** The rule families of the verifier (spec S5 § 8). */
export const VERIFY_FINDINGS = ["network", "reads-outside-in", "obfuscated-code", "secrets"] as const;

export const VerifyReportMessageSchema = z.object({
  v: V,
  type: z.literal("verify-report"),
  skill: SkillIdSchema,
  version: SemverSchema,
  status: z.enum(["verified", "flagged", "rejected"]),
  /** sha256 of the full report (JSON), also given to `SkillRegistry.setStatus`. */
  reportHash: Bytes32Schema,
  reportUrl: HttpsUrlSchema,
  /** The image the verifier built from source (I13); null for a local skill or a failed build. */
  measuredImageId: Bytes32Schema.nullable(),
  measuredPackageHash: Bytes32Schema,
  findings: z.array(z.enum(VERIFY_FINDINGS)).max(VERIFY_FINDINGS.length),
  setStatusTxId: TransactionIdSchema.nullable(),
});
export type VerifyReportMessage = z.infer<typeof VerifyReportMessageSchema>;

// ---------------------------------------------------------------- ledger-<agent>

export const LedgerLineMessageSchema = z.object({
  v: V,
  type: z.literal("ledger-line"),
  line: LedgerLineSchema,
});
export type LedgerLineMessage = z.infer<typeof LedgerLineMessageSchema>;

// ---------------------------------------------------------------- journal-<agent>

/**
 * Numbers and identifiers a recipe records with a decision (prices, quotes, gaps).
 * Values are short tokens without spaces (decimals as strings), booleans or null: no prose.
 */
export const JournalDataSchema = z
  .record(
    z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/, "expected a camelCase key"),
    z.union([z.string().regex(/^[0-9A-Za-z._:+-]{0,64}$/, "expected a short token without spaces"), z.boolean(), z.null()]),
  )
  .refine((d) => Object.keys(d).length <= 16, "at most 16 data fields");

/** A one-line summary written by the host's code from structured data ("Bought 9.97 HBAR for 0.50 USDC on V2"). */
export const JournalTextSchema = z
  .string()
  .min(1)
  .refine((t) => codePointLength(t) <= 80, "at most 80 characters")
  .refine((t) => detectUnsafeText(t).length === 0, "the text must be filtered (no link, code or instruction words)");

export const VENUES = ["saucerswap-v1", "saucerswap-v2"] as const;
const VenueSchema = z.enum(VENUES);

/** The vault operations an agent's journal names. */
export const VAULT_OPS = ["swap", "pay", "top-up", "pause", "unpause", "kill", "request-large"] as const;
const VaultOpSchema = z.enum(VAULT_OPS);

const SentinelCauseSchema = z.enum(["oracle-gap", "stale-price", "fast-spend", "low-hbar"]);

/** Every journal message: `v`, its `type`, and an optional display `text`. */
const journal = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ v: V, type: z.literal(type), text: JournalTextSchema.optional(), ...shape });

/** The threshold order's reference (spec S6 § 2 quater): the price at its start and its trigger, USD. */
export const BornReferenceSchema = z.object({
  price: UsdPriceSchema,
  triggerPrice: UsdPriceSchema,
});
export type BornReference = z.infer<typeof BornReferenceSchema>;

/** The first message, written when the host creates the topic with the agent key. */
export const BornMessageSchema = journal("born", {
  name: AgentNameSchema,
  /** The template id (`smart-dca-plus`). */
  template: TemplateIdSchema,
  /** The model id that takes the agent's AI decisions; null without AI. */
  aiModel: AiModelIdSchema.nullable(),
  /** The period between turns, seconds (3600; shorter in an accelerated demo). */
  turnSeconds: z.number().int().min(10).max(7 * 86_400),
  certificate: SignedBirthCertificateSchema,
  erc8004AgentId: z.string().regex(/^(0|[1-9]\d{0,77})$/).nullable(),
  /**
   * Optional (added later; older messages lack it): `orders-<agent>`, the topic the agent reads its
   * owner's orders on. The fleet host writes it in every `born`, so a reader (the indexer) does not
   * have to guess it (the Sentinel has no vault, hence no `set-rules` that would name it).
   */
  ordersTopic: EntityIdSchema.optional(),
  /**
   * Optional (added later; older messages and other templates lack it): the threshold order's
   * reference, when the host set it at activation (both oracles fresh and agreeing then): the
   * price at its start and the price at or under which it buys, in USD. Without it, the first good
   * check sets the reference in a `watch` decision (`data.refPrice`, `data.triggerPrice`).
   */
  reference: BornReferenceSchema.optional(),
});

/** A turn's decision. With an AI decision, `aiModel` names the model (shown as "AI decision (…)"). */
export const DecisionMessageSchema = journal("decision", {
  turn: z.number().int().min(1),
  /** A short verb chosen by the recipe: `buy`, `skip`, `wait`… */
  decision: z.string().regex(/^[a-z][a-z-]{0,23}$/),
  amount: BaseUnitsSchema.nullable(),
  tokenId: EntityIdSchema.nullable(),
  venue: VenueSchema.nullable(),
  reason: StoredReasonSchema,
  aiModel: AiModelIdSchema.nullable(),
  /** The gateway receipt of the AI decision (its EIP-712 hash). */
  aiReceiptHash: Bytes32Schema.nullable(),
  data: JournalDataSchema,
});

/** A transaction the agent made. */
export const ActionMessageSchema = journal("action", {
  op: VaultOpSchema,
  txId: TransactionIdSchema,
  amountIn: BaseUnitsSchema.nullable(),
  tokenIn: EntityIdSchema.nullable(),
  amountOut: BaseUnitsSchema.nullable(),
  tokenOut: EntityIdSchema.nullable(),
  venue: VenueSchema.nullable(),
  /** For the Sentinel's `pause`: the account of the agent whose vault it paused. */
  target: EntityIdSchema.nullable(),
});

/** A spend that was refused. The demo's refusal (`fleet_test_vault`) has `test: true`. */
export const RefusalMessageSchema = journal("refusal", {
  op: VaultOpSchema,
  /** The reverted transaction (CONTRACT_REVERT_EXECUTED on HashScan); null if the host refused before sending. */
  txId: TransactionIdSchema.nullable(),
  refusedBy: z.enum(["vault", "allowance", "host"]),
  reason: StoredReasonSchema,
  test: z.boolean(),
  amount: BaseUnitsSchema.nullable(),
  tokenId: EntityIdSchema.nullable(),
});

/** The Sentinel saw something wrong. A reading from `fleet_test_sentinel` has `test: true`. */
export const AlertMessageSchema = journal("alert", {
  cause: SentinelCauseSchema,
  target: EntityIdSchema.nullable(),
  reason: StoredReasonSchema,
  test: z.boolean(),
});

/** The host read an order of `orders-<agent>` and obeyed it. */
export const OrderAckMessageSchema = journal("order-ack", {
  orderType: z.enum(["set-rules", "pause", "resume", "stop", "test-vault", "test-sentinel"]),
  /** The sequence number of the order on `orders-<agent>`. */
  orderSequence: z.number().int().min(1),
});

/** P2, the green light: a spend above the soft limit waits for the owner's `approve(id)` (I18). */
export const ApprovalRequestMessageSchema = journal("approval-request", {
  /** The vault's request id. */
  id: z.string().regex(/^[0-9]{1,20}$/),
  amount: BaseUnitsSchema,
  tokenId: EntityIdSchema,
  /**
   * Until when the owner can approve it, unix seconds: the request time + 1 hour (`REQUEST_TTL`).
   * Once approved, the agent has 30 minutes (`APPROVAL_WINDOW`) to make exactly that spend.
   */
  expiresAt: UnixSecondsSchema,
});

/** A turn that failed (the panel shows the agent in Error). */
export const ErrorMessageSchema = journal("error", {
  turn: z.number().int().min(1).nullable(),
  reason: StoredReasonSchema,
});

const JOURNAL_MEMBERS = [
  BornMessageSchema,
  DecisionMessageSchema,
  ActionMessageSchema,
  RefusalMessageSchema,
  AlertMessageSchema,
  OrderAckMessageSchema,
  ApprovalRequestMessageSchema,
  ErrorMessageSchema,
] as const;

/** The message types of `journal-<agent>` (the first one is always `born`). */
export const JOURNAL_TYPES = ["born", "decision", "action", "refusal", "alert", "order-ack", "approval-request", "error"] as const;
export const JournalTypeSchema = z.enum(JOURNAL_TYPES);
export type JournalType = z.infer<typeof JournalTypeSchema>;

export const JournalMessageSchema = z.discriminatedUnion("type", [...JOURNAL_MEMBERS]);
export type JournalMessage = z.infer<typeof JournalMessageSchema>;

// ---------------------------------------------------------------- orders-<agent>

/**
 * The first order of the topic: the rules JSON text and its hash. `rulesHash` is keccak256 of
 * the exact UTF-8 bytes of `rulesJson`, which is what the vault's `policyOf()` returns.
 */
export const SetRulesMessageSchema = z
  .object({
    v: V,
    type: z.literal("set-rules"),
    /** The rules JSON text, exactly as given to the vault (canonical JSON when we write it). */
    rulesJson: z.string().min(2).max(8000),
    rulesHash: Bytes32Schema,
  })
  .superRefine((m, ctx) => {
    if (typeof m.rulesJson !== "string" || typeof m.rulesHash !== "string") return;
    if (rulesHashOfText(m.rulesJson) !== m.rulesHash) {
      ctx.addIssue({ code: "custom", path: ["rulesHash"], message: "rulesHash is not keccak256 of rulesJson" });
    }
    let json: unknown;
    try {
      json = JSON.parse(m.rulesJson);
    } catch {
      ctx.addIssue({ code: "custom", path: ["rulesJson"], message: "rulesJson is not JSON" });
      return;
    }
    if (!VaultRulesSchema.safeParse(json).success) {
      ctx.addIssue({ code: "custom", path: ["rulesJson"], message: "rulesJson does not match the vault rules format" });
    }
  });

export const PauseMessageSchema = z.object({ v: V, type: z.literal("pause") });
export const ResumeMessageSchema = z.object({ v: V, type: z.literal("resume") });
export const StopMessageSchema = z.object({
  v: V,
  type: z.literal("stop"),
  /** The owner also set both allowances to 0 (the box of the stop question). */
  zeroAllowances: z.boolean(),
});

/** The demo of the vault's refusal: the host signs a spend beyond the rules, without its own check. */
export const TestVaultMessageSchema = z.object({
  v: V,
  type: z.literal("test-vault"),
  tokenId: EntityIdSchema,
  amount: BaseUnitsSchema,
});

/** A fake reading for the Sentinel, marked TEST; the pause it triggers is real. */
export const TestSentinelMessageSchema = z.object({
  v: V,
  type: z.literal("test-sentinel"),
  test: z.literal(true),
  reading: z.object({
    source: z.enum(["chainlink", "supra"]),
    /** HBAR/USD as a decimal string. */
    price: z.string().regex(/^\d+(?:\.\d{1,18})?$/),
    ageSeconds: z.number().int().min(0),
  }),
  target: EntityIdSchema.nullable(),
});

const ORDER_MEMBERS = [
  SetRulesMessageSchema,
  PauseMessageSchema,
  ResumeMessageSchema,
  StopMessageSchema,
  TestVaultMessageSchema,
  TestSentinelMessageSchema,
] as const;

/** The message types of `orders-<agent>` (the first one is always `set-rules`). */
export const ORDER_TYPES = ["set-rules", "pause", "resume", "stop", "test-vault", "test-sentinel"] as const;

export const OrderMessageSchema = z.discriminatedUnion("type", [...ORDER_MEMBERS]);
export type OrderMessage = z.infer<typeof OrderMessageSchema>;

// ---------------------------------------------------------------- all our typed messages

export const HcsMessageSchema = z.discriminatedUnion("type", [
  MachineProofMessageSchema,
  MachineVerdictMessageSchema,
  VerifyReportMessageSchema,
  LedgerLineMessageSchema,
  ...JOURNAL_MEMBERS,
  ...ORDER_MEMBERS,
]);
export type HcsMessage = z.infer<typeof HcsMessageSchema>;
