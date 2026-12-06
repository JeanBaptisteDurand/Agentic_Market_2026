/**
 * The fleet host's HTTP API (docs/contracts/fleet-host-api.md). Clear routes carry public data
 * only; the routes that carry the owner's strategy go through the sealed envelope of COMMON.md
 * (`POST /sealed/v1`, HPKE to the key admitted on `EnclaveRegistry`).
 *
 * | Route | Where | What |
 * |---|---|---|
 * | `GET /attestation` | clear | the kit's attestation document (role `fleet-host`) |
 * | `GET /health` | clear | `{ v, ok, role, agents, slots, version }` |
 * | `GET /agents/<address>` | clear (and sealed) | the public status of one agent |
 * | `POST /agents` | sealed | launch: draw the key, sign the birth certificate citing the vault |
 * | `POST /agents/<address>/activate` | sealed | after the owner funded the agent: journal, ledger, ERC-8004, `born` |
 */
import {
  AddressSchema,
  AgentNameSchema,
  AiModelIdSchema,
  Bytes32Schema,
  EntityIdSchema,
  HashscanUrlSchema,
  IsoDateTimeSchema,
  SignedBirthCertificateSchema,
  TemplateIdSchema,
  TransactionIdSchema,
} from "@am/sdk";
import { z } from "zod";
import { LaunchAuthSchema } from "./host/launchAuth.ts";

export const HOST_API_VERSION = 1;
const V = z.literal(HOST_API_VERSION);

/** One vault the Sentinel watches. */
export const WatchEntrySchema = z.strictObject({
  name: AgentNameSchema,
  /** The watched agent's account (`0.0.x`), for the journal; null if unknown. */
  account: EntityIdSchema.nullable(),
  vault: AddressSchema,
});
export type WatchEntry = z.infer<typeof WatchEntrySchema>;

/** `POST /agents` (sealed): the vault, its rules and its orders topic exist already (spec S6 § 4). */
export const LaunchRequestSchema = z.strictObject({
  v: V,
  /** The short name, unique per owner (`dca-1`). */
  name: AgentNameSchema,
  /** The template id (`smart-dca-plus`, `sentinel`). */
  template: TemplateIdSchema,
  /** The owner's account (`0.0.x`): public; the certificate's owner is read on the vault. */
  ownerAccount: EntityIdSchema,
  /** The vault (created by the owner before the birth); null for the Sentinel. */
  vault: AddressSchema.nullable(),
  vaultId: EntityIdSchema.nullable().optional(),
  /** `orders-<agent>`, created by the owner (or by our launch relay); its first order is `set-rules` (agents with a vault). */
  ordersTopic: EntityIdSchema,
  /**
   * True: `ordersTopic` is written by our launch relay, so only orders signed by the vault's owner
   * count there (`host/orderAuth.ts`); absent or false: a topic the owner created with its own submit
   * key (today's path). Part of the signed body; a launch signed with EIP-191 is always true.
   */
  ordersSigned: z.boolean().optional(),
  /** The exact rules text published in `set-rules`; keccak256 of it must be the vault's `policyOf()`. */
  rulesJson: z.string().min(2).max(8000).nullable(),
  /** The recipe's params (validated by the recipe's schema); `{}` = the defaults. */
  params: z.record(z.string(), z.unknown()).default({}),
  /** The model of its AI decisions (`deepseek/deepseek-v4.1-flash-1017`); null without AI. */
  aiModel: AiModelIdSchema.nullable(),
  /** Seconds between turns (3600; shorter in an accelerated demo). */
  turnSeconds: z.number().int().min(60).max(7 * 86_400),
  /** The Sentinel's watch list. */
  watch: z.array(WatchEntrySchema).max(16).optional(),
  /**
   * The owner's signature of this body (without `auth`), this host and a short validity, with the
   * key the mirror node shows for `ownerAccount` (`host/launchAuth.ts`). Required by the host the
   * enclave runs; a launch without it, or signed by another key, is refused before any chain read.
   */
  auth: LaunchAuthSchema.optional(),
});
export type LaunchRequest = z.input<typeof LaunchRequestSchema>;

export const AGENT_PHASES = ["born", "active", "stopped", "failed"] as const;
export const AgentPhaseSchema = z.enum(AGENT_PHASES);
export type AgentPhase = z.infer<typeof AgentPhaseSchema>;

export const LaunchResponseSchema = z.object({
  v: V,
  agent: z.object({
    name: AgentNameSchema,
    /** The agent key's EVM address: the owner sends its HBAR there (a hollow account). */
    address: AddressSchema,
    phase: AgentPhaseSchema,
    /** Signed by the host's admitted key; `registerAgent` checks it (I6). */
    certificate: SignedBirthCertificateSchema,
    /** Activate within this time, or the slot is freed. */
    activateBefore: IsoDateTimeSchema,
  }),
});
export type LaunchResponse = z.infer<typeof LaunchResponseSchema>;

export const ActivateResponseSchema = z.object({
  v: V,
  agent: z.object({
    name: AgentNameSchema,
    address: AddressSchema,
    account: EntityIdSchema,
    journalTopic: EntityIdSchema,
    ledgerTopic: EntityIdSchema,
    /** Null when the ERC-8004 registration failed (the agent runs anyway; the journal says so). */
    erc8004AgentId: z.string().regex(/^(0|[1-9]\d{0,77})$/).nullable(),
    links: z.object({
      journal: HashscanUrlSchema,
      ledger: HashscanUrlSchema,
      /** The ERC-8004 registration transaction, or null. */
      identity: HashscanUrlSchema.nullable(),
    }),
    /** The transaction that created the journal (it completed the agent's account). */
    journalTxId: TransactionIdSchema,
  }),
});
export type ActivateResponse = z.infer<typeof ActivateResponseSchema>;

/** `GET /agents/<address>`: public data only. */
export const AgentStatusSchema = z.object({
  v: V,
  name: AgentNameSchema,
  template: TemplateIdSchema,
  address: AddressSchema,
  phase: AgentPhaseSchema,
  ownerAccount: EntityIdSchema,
  account: EntityIdSchema.nullable(),
  vault: AddressSchema.nullable(),
  ordersTopic: EntityIdSchema,
  journalTopic: EntityIdSchema.nullable(),
  ledgerTopic: EntityIdSchema.nullable(),
  erc8004AgentId: z.string().nullable(),
  rulesHash: Bytes32Schema.nullable(),
  /** The vault has registered this key (`agent()` is this address). */
  registered: z.boolean(),
  /** Paused by an owner's order (the vault's own state is read on chain). */
  pausedByOrder: z.boolean(),
  turn: z.number().int().min(0),
  turnSeconds: z.number().int(),
  lastTurnAt: IsoDateTimeSchema.nullable(),
  nextTurnAt: IsoDateTimeSchema.nullable(),
  /** Our words, no AI text. */
  lastError: z.string().max(200).nullable(),
});
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

export const HOST_ERROR_CODES = [
  "bad-request",
  "unknown-agent",
  "unknown-template",
  "slots-full",
  "name-taken",
  "rules-mismatch",
  "vault-not-ready",
  "orders-not-ready",
  "not-funded",
  "wrong-phase",
  "not-admitted",
  /** Too many launches in flight or this minute (503): try again shortly. */
  "busy",
  /** The launch is not signed by the owner account's key, for this host, now (401); or the owner is not on the host's allowlist (403). */
  "unauthorized",
  /** This owner already has the most live agents one owner may have on this host (409). */
  "owner-limit",
  "chain-error",
  "internal",
] as const;
export type HostErrorCode = (typeof HOST_ERROR_CODES)[number];

export const HostErrorBodySchema = z.object({
  v: V,
  error: z.object({ code: z.enum(HOST_ERROR_CODES), message: z.string().min(1).max(300) }),
});
export type HostErrorBody = z.infer<typeof HostErrorBodySchema>;

/** The inner request of the sealed envelope (COMMON.md). */
export const InnerRequestSchema = z.object({
  v: V,
  method: z.enum(["GET", "POST"]),
  path: z.string().min(1).max(200),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.unknown().optional(),
});
export type InnerRequest = z.infer<typeof InnerRequestSchema>;

/** The inner response; the fleet host is not paid, so `receipt` is null. */
export const InnerResponseSchema = z.object({
  v: V,
  status: z.number().int().min(100).max(599),
  headers: z.record(z.string(), z.string()),
  body: z.unknown(),
  receipt: z.null(),
});
export type InnerResponse = z.infer<typeof InnerResponseSchema>;

/** The AAD of the sealed envelope: the UTF-8 bytes of `POST /sealed/v1` (COMMON.md). */
export const SEALED_PATH = "/sealed/v1";
export const SEALED_AAD = new TextEncoder().encode(`POST ${SEALED_PATH}`);

/**
 * The host refuses an agent that is not activated within this time after its birth (review of PR #130,
 * 6/12: was 30 minutes, a slot held that long by an unfunded agent; the browser relaunches when it is near).
 */
export const ACTIVATE_WITHIN_SECONDS = 10 * 60;
