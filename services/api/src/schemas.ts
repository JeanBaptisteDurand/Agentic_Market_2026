/**
 * The response formats of the indexer's own routes (`/api/health`, `/api/machines`,
 * `/api/skills`, `/api/skills/<id>`, `/api/ledger`, `/api/revenue`, `/api/owners`), and its
 * error body. The fleet routes (`/api/fleet`, `/api/agents/<name>`, `/api/templates`) answer
 * exactly the `@am/sdk` schemas of docs/contracts/fleet-api.md and are not redefined here.
 *
 * This file imports zod and `@am/sdk` only, so the site can import it (`@am/api/schemas`)
 * without pulling the server.
 *
 * Conventions (docs/contracts/README.md): amounts are exact decimal strings in token units;
 * times are ISO 8601 UTC; links are HashScan testnet links without `@`; no key, ever.
 */
import { z } from "zod";
import {
  AddressSchema,
  BaseUnitsSchema,
  Bytes32Schema,
  EntityIdSchema,
  HashscanUrlSchema,
  HttpsUrlSchema,
  IsoDateTimeSchema,
  LedgerAssetSchema,
  LedgerLineKindSchema,
  LowercaseAddressSchema,
  MachineRoleSchema,
  PublicMachineUrlSchema,
  SemverSchema,
  ServiceChangeEventSchema,
  ServiceChangeReasonSchema,
  UsdcCostReasonSchema,
  ServicePathSchema,
  SkillIdSchema,
  SkillSplitSchema,
  SkillStatusSchema,
  TokenAmountSchema,
  TransactionIdSchema,
  VERIFY_FINDINGS,
} from "@am/sdk";

/** A signed decimal amount in token units (a net result can be negative): `"-0.015"`. */
export const SignedAmountSchema = z.string().regex(/^-?\d+(?:\.\d{1,18})?$/, "expected a signed decimal amount");

// ---------------------------------------------------------------- errors

/**
 * - `not-deployed`: `deployments/hedera-testnet.json` is absent, or the contract or topic a
 *   route needs is not in it yet (`missing` names them);
 * - `deployment-invalid`: the deployments file does not parse;
 * - `warming-up`: the first read of the mirror node is not finished;
 * - `unavailable`: the mirror node could not be read and nothing is cached yet;
 * - `bad-request`: a query parameter or a path part is not valid;
 * - `not-found`: no such skill or agent.
 */
export const API_ERROR_CODES = ["not-deployed", "deployment-invalid", "warming-up", "unavailable", "bad-request", "not-found"] as const;
export const ApiErrorCodeSchema = z.enum(API_ERROR_CODES);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorSchema = z.object({
  error: ApiErrorCodeSchema,
  /** English, our words; safe to show. */
  message: z.string().min(1).max(300),
  /** For `not-deployed`: what is missing (`deployments/hedera-testnet.json`, `EnclaveRegistry`, `topics.machines`…). */
  missing: z.array(z.string().max(80)).max(16).optional(),
  retryAfterSeconds: z.number().int().min(1).max(3600).optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

// ---------------------------------------------------------------- health

export const COMPONENT_STATES = ["ok", "not-deployed", "warming-up", "error"] as const;
export const ComponentStateSchema = z.enum(COMPONENT_STATES);
export type ComponentState = z.infer<typeof ComponentStateSchema>;

export const HealthSchema = z.object({
  /**
   * `ok`: deployed and read; `degraded`: serving the last good read, the newest one failed;
   * `warming-up`: the first read is running; `not-deployed`: no deployments file;
   * `deployment-invalid`: the file does not parse.
   */
  status: z.enum(["ok", "degraded", "warming-up", "not-deployed", "deployment-invalid"]),
  service: z.literal("indexer"),
  network: z.literal("hedera-testnet"),
  now: IsoDateTimeSchema,
  /** When the cached data was last built from a successful read; null before the first one. */
  updatedAt: IsoDateTimeSchema.nullable(),
  refreshMs: z.number().int().min(1000),
  lastRefresh: z
    .object({
      at: IsoDateTimeSchema,
      ok: z.boolean(),
      durationMs: z.number().int().min(0),
      /** Our words, never a URL with a key (there is none). */
      error: z.string().max(300).nullable(),
    })
    .nullable(),
  deployment: z.object({
    file: z.enum(["present", "absent", "invalid"]),
    updatedAt: IsoDateTimeSchema.nullable(),
    contracts: z.record(z.string().max(64), z.object({ address: AddressSchema, contractId: EntityIdSchema.nullable() })),
    topics: z.object({
      machines: EntityIdSchema.nullable(),
      skills: EntityIdSchema.nullable(),
      verify: EntityIdSchema.nullable(),
    }),
  }),
  components: z.object({
    machines: ComponentStateSchema,
    skills: ComponentStateSchema,
    ledger: ComponentStateSchema,
    fleet: ComponentStateSchema,
  }),
  /** The owner account of the demo fleet, opened by default on the agents page. */
  demoOwner: EntityIdSchema.nullable(),
  /** Whether the revenue classification has every account it needs (I12). */
  classificationComplete: z.boolean(),
  /** What the indexer skipped, in our words (an agent whose certificate does not verify…). */
  issues: z.array(z.string().max(300)).max(50),
});
export type Health = z.infer<typeof HealthSchema>;

// ---------------------------------------------------------------- machines and proofs

export const MACHINE_STATUSES = ["verified", "expired", "revoked", "image-withdrawn"] as const;
export const MachineStatusSchema = z.enum(MACHINE_STATUSES);
export type MachineStatus = z.infer<typeof MachineStatusSchema>;

export const MachineSchema = z.object({
  /** The machine key's EVM address: its Hedera account, its receipt signer. */
  address: LowercaseAddressSchema,
  role: MachineRoleSchema,
  account: EntityIdSchema.nullable(),
  status: MachineStatusSchema,
  /** `status === "verified"`: admitted now, not revoked, its image still allowed. */
  verified: z.boolean(),
  /** A: `EnclaveRegistry` verified Intel's quote on chain; C: our verifier did, the raw quote is on HCS. */
  route: z.enum(["A", "C"]),
  admittedAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
  /** The `EnclaveAdmitted` transaction (consensus timestamp form). */
  admissionLink: HashscanUrlSchema,
  /** How many admissions this key has had for this role (renewals included). */
  admissions: z.number().int().min(1),
  imageId: Bytes32Schema,
  /** From `ImageAllowed` of this image: sha256 of the docker compose measured in RTMR3. */
  composeHash: Bytes32Schema.nullable(),
  /** From `ImageAllowed`: the system image (`keccak256(MRTD ‖ RTMR1 ‖ RTMR2)`). */
  osId: Bytes32Schema.nullable(),
  /** As published with the proof on HCS (`dstack-0.6.6`); null when no proof message was found. */
  systemImage: z.string().max(40).nullable(),
  vmSize: z.string().max(40).nullable(),
  operator: LowercaseAddressSchema.nullable(),
  /** The raw Intel proof on the `machines` topic, when it was published there. */
  proof: z.object({ topic: EntityIdSchema, sequence: z.number().int().min(1), link: HashscanUrlSchema }).nullable(),
  /** The ERC-8004 `tee-attestation` verdict written by `EnclaveRegistry` (P1). */
  erc8004: z.object({ agentId: z.string().regex(/^\d{1,78}$/), tag: z.string().max(40), link: HashscanUrlSchema }).nullable(),
  /** Its `ledger-<agent>` topic (its first created topic), for a sealed agent. */
  ledgerTopic: EntityIdSchema.nullable(),
  hbarBalance: TokenAmountSchema.nullable(),
  /**
   * The machine's public URL (its `PUBLIC_URL`), as its newest proof message on the `machines`
   * topic gives it, validated (https, a host name, no user, query or fragment); null when that
   * message has none. Shown and used to build its routes (`<url>/v1/snapshot` for the data
   * seller); the indexer never fetches it. Optional for older readers.
   */
  publicUrl: PublicMachineUrlSchema.nullable().optional(),
});
export type Machine = z.infer<typeof MachineSchema>;

export const MachinesResponseSchema = z.object({
  updatedAt: IsoDateTimeSchema,
  source: z.literal("indexer"),
  registry: z.object({ address: AddressSchema, contractId: EntityIdSchema, link: HashscanUrlSchema }),
  machinesTopic: EntityIdSchema.nullable(),
  /** Machines verified now (the number shown as "Machines verified on Hedera: N"). */
  verifiedCount: z.number().int().min(0),
  routes: z.object({ A: z.number().int().min(0), C: z.number().int().min(0) }),
  machines: z.array(MachineSchema).max(500),
});
export type MachinesResponse = z.infer<typeof MachinesResponseSchema>;

// ---------------------------------------------------------------- ledgers and revenue

/**
 * The class of a payer (I12, spec S4 § 2):
 * - `ours`: the platform, the operator, the faucet, our machines and test agents, the 5 team accounts;
 * - `funded-by-us`: an address our faucet served (up to the USDC given), the demo button's account;
 * - `external`: anyone else;
 * - `mixed`: a payment partly beyond what our faucet gave that address;
 * - `unclassified`: a payment that would be `external` or `mixed`, while our list of our own
 *   accounts is incomplete (it could be a team member's): its external part is not published,
 *   unless the money's account is on the team's reviewed list of confirmed outside buyers
 *   (`confirmedExternal` in the accounts file).
 */
export const PAYER_CLASSES = ["external", "funded-by-us", "ours", "mixed", "unclassified"] as const;
export const PayerClassSchema = z.enum(PAYER_CLASSES);
export type PayerClass = z.infer<typeof PayerClassSchema>;

export const RevenueSplitSchema = z.object({
  /**
   * Null while the classification is incomplete (I12: no external figure before our accounts are all listed),
   * except that the payments of the buyers the team confirmed as outside are published meanwhile: then the figure
   * counts those buyers only (null when none of them paid here).
   */
  external: TokenAmountSchema.nullable(),
  fundedByUs: TokenAmountSchema,
  ours: TokenAmountSchema,
});
export type RevenueSplit = z.infer<typeof RevenueSplitSchema>;

export const LedgerRowSchema = z.object({
  /** The ledger topic of the sealed agent that wrote the line. */
  ledgerTopic: EntityIdSchema,
  sequence: z.number().int().min(1),
  kind: LedgerLineKindSchema,
  /** In units of `asset` (USDC, HBAR, or declared USD). */
  amount: TokenAmountSchema,
  asset: LedgerAssetSchema,
  counterparty: EntityIdSchema.nullable(),
  /** For a revenue line: the class of its payer, and how the amount splits between the classes. */
  payerClass: PayerClassSchema.nullable(),
  split: RevenueSplitSchema.nullable(),
  vendor: z.string().max(32).nullable(),
  txId: z.union([TransactionIdSchema, z.literal("offchain")]).nullable(),
  /** The transaction, or null for an off-chain cost or an aggregate of fees. */
  link: HashscanUrlSchema.nullable(),
  receiptHash: Bytes32Schema.nullable(),
  at: IsoDateTimeSchema,
  period: z.object({ from: IsoDateTimeSchema, to: IsoDateTimeSchema }).nullable(),
  /** The HCS message itself (its submit transaction, by consensus timestamp). */
  messageLink: HashscanUrlSchema,
  /**
   * A `service-change` line (no money moved): what changed on the paid route `service`. `amount`
   * is then the price after the change (never a sum), `previousAmount` the price before, `reason` a
   * short code written by the machine (`balance-under-floor`…: show it as text). Null for every
   * other kind.
   */
  change: z
    .object({
      event: ServiceChangeEventSchema,
      service: ServicePathSchema,
      previousAmount: TokenAmountSchema,
      reason: ServiceChangeReasonSchema,
    })
    .nullable(),
  /**
   * A `usdc-cost` line with a reason code (added 4/12): today `plan-reserve`, a skill machine's split
   * that kept its next AI plan's price. `amount` (the row's) is what was paid out; `kept.amount` is
   * what the machine kept: **never added to a sum**, shown as `text` (written by the indexer from the
   * fixed code, never by the machine). Null (or absent, from an older indexer) for every other line.
   */
  kept: z
    .object({
      reason: UsdcCostReasonSchema,
      amount: TokenAmountSchema,
      text: z.string().max(120),
    })
    .nullable()
    .optional(),
  /**
   * A revenue line's settlement, read on the mirror node (added 4/12, the settlement audit):
   * `verified` (its transaction succeeded and credited the machine with the price: counted),
   * `pending` (not shown yet: not counted yet), `refused` (shown and not crediting the price, failed,
   * or never shown: flagged, never counted; `payerClass` and `split` are then null). `reason` is
   * the indexer's own words. Null (or absent, from an older indexer) for every other line.
   */
  settlement: z
    .object({
      status: z.enum(["verified", "pending", "refused"]),
      reason: z.string().max(120).nullable(),
    })
    .nullable()
    .optional(),
});
export type LedgerRow = z.infer<typeof LedgerRowSchema>;

/**
 * What a sealed agent sells now, for an agent that sells one paid service at a price it sets
 * (the data seller): its price, from its newest `service-change` line (a sale never overrides a
 * change: a sale paid before a change can be signed after it), else from its newest sale; whether
 * its newest change stopped it; how many changes it made. Null for the other agents.
 */
export const ServiceStateSchema = z.object({
  /** USDC per call. */
  price: TokenAmountSchema,
  /** When its newest change set that price (with no change yet: its newest sale). */
  since: IsoDateTimeSchema,
  /** Its newest change is a stop (a sale signed after it does not resume it: only `resumed` does). */
  stopped: z.boolean(),
  /** Its `service-change` lines. */
  changes: z.number().int().min(0),
});
export type ServiceState = z.infer<typeof ServiceStateSchema>;

export const LedgerAgentSchema = z.object({
  ledgerTopic: EntityIdSchema,
  ledgerLink: HashscanUrlSchema,
  /** `gateway` for the inference role, the skill id for `skill:<id>`, else the role. */
  name: z.string().min(1).max(46),
  role: MachineRoleSchema,
  address: LowercaseAddressSchema,
  account: EntityIdSchema.nullable(),
  machineVerified: z.boolean(),
  revenue: RevenueSplitSchema.extend({ total: TokenAmountSchema }),
  costs: z.object({
    /** USDC paid on Hedera (x402 purchases, the split). */
    usdc: TokenAmountSchema,
    /** HBAR network fees. */
    hbar: TokenAmountSchema,
    /** Declared off-chain costs (the VM, the model), USD. */
    offchainUsd: TokenAmountSchema,
  }),
  /** Revenue minus USDC costs, in USDC (HBAR fees and off-chain costs are shown apart, never converted). */
  netUsdc: SignedAmountSchema,
  lines: z.number().int().min(0),
  /** Its `revenue` lines that count: one per paid call (a line the settlement audit refused, or has not read yet, is not one). */
  sales: z.number().int().min(0),
  /** The data seller's price and state (see `ServiceStateSchema`); null for the other agents. */
  service: ServiceStateSchema.nullable(),
  /** Messages on the topic that are not valid ledger lines (skipped). */
  invalidMessages: z.number().int().min(0),
});
export type LedgerAgent = z.infer<typeof LedgerAgentSchema>;

export const LedgerResponseSchema = z.object({
  updatedAt: IsoDateTimeSchema,
  source: z.literal("indexer"),
  agents: z.array(LedgerAgentSchema).max(200),
  /** Newest first, after the filters of the query. */
  lines: z.array(LedgerRowSchema).max(500),
  /** Lines matching the filters before the limit. */
  total: z.number().int().min(0),
});
export type LedgerResponse = z.infer<typeof LedgerResponseSchema>;

/**
 * A buyer the team confirmed, in writing, is none of its members' accounts (the accounts file's
 * `confirmedExternal`, reviewed by hand): its payments are published as external even while the
 * team's own list is incomplete. When, who confirmed it, and how (the source).
 */
export const ConfirmedExternalSchema = z.strictObject({
  account: EntityIdSchema,
  confirmedOn: z.string().regex(/^20\d\d-[01]\d-[0-3]\d$/),
  by: z.string().min(1).max(80),
  source: z.string().min(1).max(400),
});
export type ConfirmedExternal = z.infer<typeof ConfirmedExternalSchema>;

export const ClassificationSchema = z.object({
  /** True when every account set of the rule is configured (5 team accounts, platform, operator, faucet, demo button). */
  complete: z.boolean(),
  missing: z.array(z.string().max(80)).max(16),
  teamAccounts: z.number().int().min(0),
  ourAccounts: z.number().int().min(0),
  faucetAccounts: z.number().int().min(0),
  demoRunnerAccounts: z.number().int().min(0),
  /** The addresses our faucet served (read from its public USDC transfers). */
  faucetServed: z.number().int().min(0),
  /** The team's reviewed list of confirmed outside buyers, published so anyone can see whom it vouched for. */
  confirmedExternal: z.array(ConfirmedExternalSchema).max(50).optional(),
});
export type Classification = z.infer<typeof ClassificationSchema>;

export const RevenueResponseSchema = z.object({
  updatedAt: IsoDateTimeSchema,
  source: z.literal("indexer"),
  /** All revenue lines are Circle USDC. */
  tokenId: EntityIdSchema,
  totals: RevenueSplitSchema.extend({ total: TokenAmountSchema }),
  classification: ClassificationSchema,
  agents: z.array(
    z.object({
      ledgerTopic: EntityIdSchema,
      name: z.string().min(1).max(46),
      role: MachineRoleSchema,
      revenue: RevenueSplitSchema.extend({ total: TokenAmountSchema }),
    }),
  ),
  /** What our faucet gave each address it served, and how much of it was spent with our agents. */
  faucetGrants: z
    .array(
      z.object({
        account: EntityIdSchema,
        granted: TokenAmountSchema,
        spentWithUs: TokenAmountSchema,
        link: HashscanUrlSchema.nullable(),
      }),
    )
    .max(2000),
});
export type RevenueResponse = z.infer<typeof RevenueResponseSchema>;

// ---------------------------------------------------------------- skills

export const SkillMachineSchema = z.object({
  address: LowercaseAddressSchema,
  account: EntityIdSchema.nullable(),
  verified: z.boolean(),
  expiresAt: IsoDateTimeSchema,
  admissionLink: HashscanUrlSchema,
  /**
   * The machine's public https URL (its `publicUrl` in `/api/machines`), so that a CLI whose
   * configuration predates this machine reaches it (`skill_run` reads `machine.url`; it still checks
   * the key on Hedera, I1). Absent, never null, when the machine's proof gives none: an older CLI
   * drops a listing whose `url` is null.
   */
  url: PublicMachineUrlSchema.optional(),
});

export const SkillReportSchema = z.object({
  status: z.enum(["verified", "flagged", "rejected"]),
  findings: z.array(z.enum(VERIFY_FINDINGS)),
  reportHash: Bytes32Schema,
  reportUrl: HttpsUrlSchema.nullable(),
  /** The `verify` message. */
  link: HashscanUrlSchema,
  setStatusLink: HashscanUrlSchema.nullable(),
});

export const SkillVotesSchema = z.object({
  count: z.number().int().min(0),
  distinctPayers: z.number().int().min(0),
  /** The total weight: USDC paid by the voters. */
  totalWeight: TokenAmountSchema,
  /** The weighted average rating, `"4.50"`; null without votes. */
  averageRating: z.string().regex(/^\d+\.\d{2}$/).nullable(),
  /** What a creator loses per fake review of its own skill: the shares that are not its own. */
  costOfFakeReview: TokenAmountSchema,
  /**
   * The earlier `ReceiptVotes` deployments the current one replaced (`API_PREVIOUS_RECEIPT_VOTES`,
   * read this time) whose votes count too, each receipt once; 0 without a redeploy (absent from an
   * older indexer).
   */
  replacedDeployments: z.number().int().min(0).optional(),
});

export const SkillCreatorSchema = z.object({
  address: LowercaseAddressSchema,
  account: EntityIdSchema.nullable(),
  /** Not one of our accounts (null while its account is not resolved, or while our list of our accounts is incomplete). */
  external: z.boolean().nullable(),
});

export const SkillListItemSchema = z.object({
  id: SkillIdSchema,
  version: SemverSchema,
  status: SkillStatusSchema,
  /** The manifest's filtered summary (one line, 120 characters at most); null without the manifest bytes. */
  summary: z.string().max(120).nullable(),
  /** Circle USDC per call. */
  price: TokenAmountSchema,
  priceBaseUnits: BaseUnitsSchema,
  split: SkillSplitSchema,
  creator: SkillCreatorSchema,
  publishedAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  publishLink: HashscanUrlSchema,
  statusLink: HashscanUrlSchema.nullable(),
  machine: SkillMachineSchema.nullable(),
  report: SkillReportSchema.nullable(),
  /** Its receipts that count (their settlement verified, or not audited): a refused or pending line is in `recentReceipts`, never here. */
  receipts: z.object({ count: z.number().int().min(0), revenue: TokenAmountSchema }),
  /** USDC the skill's machine paid to its creator (the creator's share, from its ledger). */
  creatorEarnings: TokenAmountSchema,
  votes: SkillVotesSchema,
  /** True when we hold the exact manifest bytes whose keccak256 is on chain. */
  manifestAvailable: z.boolean(),
  /** This version is listed in our HCS-2 directory of skills (the `skills` topic), where other agents find it. */
  listedOnHcs2: z.boolean(),
});
export type SkillListItem = z.infer<typeof SkillListItemSchema>;

export const SkillsResponseSchema = z.object({
  updatedAt: IsoDateTimeSchema,
  source: z.literal("indexer"),
  registry: z.object({ address: AddressSchema, contractId: EntityIdSchema, link: HashscanUrlSchema }),
  skills: z.array(SkillListItemSchema).max(500),
});
export type SkillsResponse = z.infer<typeof SkillsResponseSchema>;

export const SkillDetailSchema = SkillListItemSchema.extend({
  updatedAt: IsoDateTimeSchema,
  source: z.literal("indexer"),
  /** keccak256 of the exact manifest bytes (I5). */
  manifestHash: Bytes32Schema,
  packageHash: Bytes32Schema,
  imageId: Bytes32Schema.nullable(),
  /** The image and package the verifier built from source (I13); null before its verdict. */
  measuredImageId: Bytes32Schema.nullable(),
  measuredPackageHash: Bytes32Schema.nullable(),
  reportHash: Bytes32Schema.nullable(),
  fingerprints: z.object({ imageMatches: z.boolean().nullable(), packageMatches: z.boolean().nullable() }),
  /** The manifest, parsed from the exact bytes (creator text: show it as text only). */
  manifest: z.record(z.string(), z.unknown()).nullable(),
  ledgerTopic: EntityIdSchema.nullable(),
  /** The newest revenue lines of its ledger: one per receipt, each with its `settlement` (a refused or pending one is shown, never counted). */
  recentReceipts: z.array(LedgerRowSchema).max(50),
  versions: z
    .array(
      z.object({
        version: SemverSchema,
        status: SkillStatusSchema,
        publishedAt: IsoDateTimeSchema,
        publishLink: HashscanUrlSchema,
      }),
    )
    .max(100),
  /**
   * The platform gave the id to another creator (`CreatorSet`, the newest): only that address can
   * publish its next version; versions already published keep their creator. Null if never.
   */
  idReassigned: z
    .object({
      /** The new holder of the id; null when the id was freed. */
      creator: LowercaseAddressSchema.nullable(),
      previous: LowercaseAddressSchema.nullable(),
      at: IsoDateTimeSchema,
      link: HashscanUrlSchema,
    })
    .nullable()
    .optional(),
});
export type SkillDetail = z.infer<typeof SkillDetailSchema>;

// ---------------------------------------------------------------- owners

export const OwnersResponseSchema = z.object({
  updatedAt: IsoDateTimeSchema,
  source: z.literal("indexer"),
  owners: z
    .array(
      z.object({
        owner: EntityIdSchema,
        agents: z.array(z.string().max(32)).max(64),
      }),
    )
    .max(1000),
});
export type OwnersResponse = z.infer<typeof OwnersResponseSchema>;
