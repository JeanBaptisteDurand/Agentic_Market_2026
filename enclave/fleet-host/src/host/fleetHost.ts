/**
 * The fleet host (spec S6 § 1, flow F7): agent slots (5 at most), the birth of each agent (its key
 * drawn in memory, its birth certificate signed with the host's admitted key, citing a vault that
 * exists already), its activation (journal, ledger, ERC-8004 identity, `born`), the owner's orders
 * read on `orders-<agent>`, and the turns of each recipe.
 *
 * Nothing here holds the owner's money: a decision reaches the chain only through the executor,
 * which checks the recipe's allowed functions and the vault's state before every action, and the
 * vault and the HIP-336 allowances cap everything anyway.
 */
import {
  BRAND,
  buildBirthCertificate,
  hashscanTopicUrl,
  hashscanTransactionUrl,
  hbarFeeLine,
  formatUsdc,
  formatUnits,
  keccak256CanonicalJson,
  BornReferenceSchema,
  OrderMessageSchema,
  parseRulesJson,
  parseUnits,
  rulesHashOfText,
  SetRulesMessageSchema,
  swapRouteMinRate,
  signBirthCertificate,
  toLongZeroAddress,
  decodeHcsMessage,
  type OrderMessage,
  type SignedBirthCertificate,
  type VaultRules,
} from "@am/sdk";
import { encodeEventTopics, type Hex } from "viem";
import type { z } from "zod";
import { AGENT_VAULT_ABI, ENCLAVE_REGISTRY_ABI, VAULT_ACTION, VAULT_REQUEST_TTL_SECONDS } from "../abi.ts";
import {
  ACTIVATE_WITHIN_SECONDS,
  HOST_API_VERSION,
  LaunchRequestSchema,
  type ActivateResponse,
  type AgentPhase,
  type AgentStatus,
  type HostErrorCode,
  type LaunchResponse,
  type WatchEntry,
} from "../api.ts";
import { lower, readContract, ZERO_ADDRESS, type Address } from "../chain/evm.ts";
import { readChainlinkLatest, readSupra, type OraclePrice } from "../chain/oracles.ts";
import { createChainlinkHistory, type ChainlinkHistory } from "../chain/priceHistory.ts";
import { encodeV2Path, quoteV1, quoteV2, swapPath, VENUE_JOURNAL_NAME, WHBAR_ADDRESS, type Venue } from "../chain/saucerswap.ts";
import { readTokenWindow, readTopUpRoom, readVaultGate, readVaultState } from "../chain/vault.ts";
import { EvmOutcomeUnknownError, type AgentEvm, type AgentHcs, type HostKit, type HostReads } from "../kit.ts";
import { getRecipe, isAllowedVaultFunction, type Decision, type RecipeAction, type RecipeInfo, type SwapAction } from "../../recipes/index.ts";
import { finishBuy, planBuy, poolSample, SMART_DCA_PLUS_ID, type PoolSample, type RouteFloors, type SmartDcaPlusParams, type VenueQuotes } from "../../recipes/smartDcaPlus.ts";
import { decide as sentinelDecide, SENTINEL_ID, type SentinelParams, type WatchedVault } from "../../recipes/sentinel.ts";
import { checkOrder, finishOrder, THRESHOLD_ORDER_ID, type OrderHold, type OrderReference, type OrderStatus, type ThresholdOrderParams } from "../../recipes/thresholdOrder.ts";
import { createAgentKey, type AgentKey } from "./agentKey.ts";
import type { AiDecider, AiDecisionResult } from "./ai.ts";
import { agentIdFromLogs, agentUri, buildAgentCard, encodeRegister, REGISTER_GAS } from "./erc8004.ts";
import { executeAction, NotAllowedError, UNFILLABLE_MIN_OUT, type ExecutionResult } from "./executor.ts";
import { createAgentWriters, storedReason, storedText, type AgentWriters } from "./journal.ts";
import { ecdsaHighS, ecdsaKeyAddress, LAUNCH_AUTH_MAX_VALIDITY_SECONDS, launchAuthMessage, launchMessageId, ownerIsAccount, verifyOwnerEip191, verifyOwnerSignature, type OwnerAccountKey } from "./launchAuth.ts";
import { checkRelayedOrder } from "./orderAuth.ts";

export type FleetHostDeployments = {
  enclaveRegistry: Address;
  erc8004Identity: Address;
  chainlinkHbarUsd: Address;
  supraPush: Address;
  quoterV2: Address;
  routerV1: Address;
  saucerUsdc: { tokenId: string; address: Address };
  /** Circle USDC: the `topUp` token (the agent's AI purchases). */
  usdc: { tokenId: string; address: Address };
};

export type FleetHostOptions = {
  kit: HostKit;
  reads: HostReads;
  hcs: AgentHcs;
  evm: AgentEvm;
  deployments: FleetHostDeployments;
  /** The AI decision of Smart DCA+ (x402 + gateway); null: the rule decides alone (no "AI decision" line). */
  ai?: AiDecider | null;
  /** Agent slots (spec S6 § 1: 5 in the demo). */
  maxAgents?: number;
  /**
   * Each launch that passed the checks without reads (its owner's signature included) reads the
   * chain before it can refuse: at most `inFlight` at a time and `perMinute` a minute, beyond them
   * `busy` (503), so a flood of them cannot starve the running agents' reads on the relay (red team
   * goal 6, P5). `perOwnerPerMinute` (default: the owner's live-agent cap + 2): one owner account
   * takes at most that many of the minute's launches, so an account launching for itself, signed
   * and refused after the count, cannot keep every other owner `busy` (red team 2, goal 4, L1).
   */
  launchLimits?: { inFlight: number; perMinute: number; perOwnerPerMinute?: number };
  /**
   * Who may launch (red team goal 6). `required` (default true): a launch must carry the owner's
   * signature (`auth`, `host/launchAuth.ts`), checked against the key the mirror node shows for
   * `ownerAccount` before any chain read, and the vault (or the Sentinel's watched vaults) must be
   * that account's. `ownerAllowlist`: only these owner accounts may launch (the demo); null or
   * absent: any. `maxAgentsPerOwner` (default 3): live agents of one owner at once.
   * `keyLookupsPerMinute` (default 30): mirror-node reads of owner keys not in the one-minute cache.
   *
   * The open host (review of PR #130, 6/12: browser launches, no allowlist): `maxAgentsPerOpenOwner`
   * (null: off) caps the live agents and launches under way of an owner that is neither on the
   * allowlist nor in `teamOwners` (so one account cannot fill the slots, nor hold more than that
   * many of the in-flight places); `reservedTeamSlots` (default 0) are slots only `teamOwners`
   * may take, so the team can always launch for the demo.
   */
  launchAuth?: {
    required?: boolean;
    ownerAllowlist?: readonly string[] | null;
    maxAgentsPerOwner?: number;
    keyLookupsPerMinute?: number;
    teamOwners?: readonly string[] | null;
    maxAgentsPerOpenOwner?: number | null;
    reservedTeamSlots?: number;
  };
  /** Milliseconds since the epoch. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long `launch` waits for `set-rules` to reach the mirror node, and `activate` for the HBAR. */
  waitMs?: { orders?: number; funding?: number };
  /** The agent's account must hold at least this before activation (1 HBAR). */
  minFundingTinybars?: bigint;
  /** The agent's page on our site, `<base>/agents/<name>?owner=<0.0.x>`, for its ERC-8004 card. */
  agentPageBaseUrl?: string | null;
  /** Draws agent keys (tests give deterministic ones). */
  createKey?: () => AgentKey;
  /** Service log: event names, sizes, durations, codes; never a key, never the owner's rules. */
  log?: (event: string, fields?: Record<string, string | number | boolean | null>) => void;
};

export class HostError extends Error {
  override name = "HostError";
  readonly code: HostErrorCode;
  readonly status: number;
  constructor(code: HostErrorCode, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** A pending fake reading for the Sentinel (`test-sentinel`). */
type TestReading = { source: "chainlink" | "supra"; price: bigint; ageSeconds: number };

type AgentRecord = {
  name: string;
  templateId: string;
  recipe: RecipeInfo<unknown>;
  params: unknown;
  ownerAccount: string;
  ownerAddress: Address;
  vault: Address | null;
  vaultId: string | null;
  ordersTopic: string;
  /** The orders topic is our launch relay's: only orders signed by `ownerAddress` count (`host/orderAuth.ts`). */
  ordersSigned: boolean;
  /** The nonces of the owner-signed orders already applied (a relayed order posted twice counts once). */
  orderNonces: Set<string>;
  rulesJson: string | null;
  rules: VaultRules | null;
  rulesHash: Hex | null;
  aiModel: string | null;
  /** The period announced in `born` (the panel's "2 turns" rule uses it). */
  turnSeconds: number;
  /** How often the agent really looks (the Sentinel looks more often than it writes). */
  checkSeconds: number;
  watch: WatchEntry[];
  key: AgentKey;
  certificate: SignedBirthCertificate;
  phase: AgentPhase;
  bornAt: number;
  activateBefore: number;
  activation: ActivateResponse | null;
  /** The activation in flight: a second call waits for it instead of creating topics and an identity again. */
  activating: Promise<ActivateResponse> | null;
  writers: AgentWriters | null;
  /** While set, journal lines wait here (in order) instead of being written: the Sentinel pauses first, then writes. */
  journalHeld: Array<Parameters<AgentWriters["journal"]>[0]> | null;
  account: string | null;
  journalTopic: string | null;
  ledgerTopic: string | null;
  erc8004AgentId: string | null;
  registered: boolean;
  pausedByOrder: boolean;
  turn: number;
  lastTurnAt: number | null;
  nextTurnAt: number | null;
  lastJournalAt: number | null;
  lastError: string | null;
  orders: { afterTimestamp: string | undefined; lastSequence: number };
  poolHistory: PoolSample[];
  /** The Sentinel: what each watched vault had spent, and when (the last hour). */
  spendSamples: Map<Address, Array<{ spent: bigint; at: number }>>;
  pendingTest: TestReading | null;
  /** The Sentinel: it is the guardian of at least one watched vault (read on chain until true). */
  guarding: boolean;
  /** P2 (I18): a swap above the soft limit, waiting for the owner's `approve(id)`; made with exactly these terms. */
  pendingSwap: { id: bigint; action: SwapAction; requestedAt: number } | null;
  /** The threshold order (P2): its reference, where it stands, and the last status journaled; null for other templates. */
  order: ThresholdOrderState | null;
  /** A turn is queued for a lane or running: a pass never queues a second one. */
  busy: boolean;
  /** An orders read is in flight: a pass never starts a second one. */
  polling: boolean;
  /** The agent's orders and its turn run one after the other, never overlapping (each waits here). */
  exclusive: Promise<void>;
};

/**
 * The threshold order's life: `watching` until its threshold is crossed; `firing` while its one swap
 * (or its request, above the soft limit) is sent; `asked` while the owner's approval is pending;
 * `closed` once a swap was sent (made or refused), or at its end date. It never leaves `closed`.
 */
type ThresholdOrderState = {
  reference: OrderReference | null;
  /** Without a reference at launch: the order closes if none is set by then (its first registered check + 1 h). */
  referenceBy: number | null;
  state: "watching" | "firing" | "asked" | "closed";
  lastStatus: OrderStatus | null;
};

/** topic0 of the vault's `Swapped` event: a threshold order is launched only on a vault that never swapped. */
const SWAPPED_TOPIC0 = encodeEventTopics({ abi: AGENT_VAULT_ABI, eventName: "Swapped" })[0] as Hex;

/**
 * An active agent its owner never registered in the vault (or never made a guardian) stops after this
 * (review of PR #130, 6/12: was 2 hours, a slot held that long by an unregistered agent). The MCP and
 * the browser register it right after the activation.
 */
export const UNREGISTERED_GIVE_UP_SECONDS = 30 * 60;
const UNREGISTERED_GIVE_UP_TEXT = "30 minutes";
/**
 * A turn that finds the agent not yet registered in its vault is tried again this soon, not a whole cadence later:
 * `registerAgent` is the launch's last step and the relay reads the mirror node's state, seconds behind (B1, B20), so
 * the first turn right after activation often misses it. Measured on the local rehearsal (docs/rehearsal.md § 7.4):
 * an AI agent at "every 10 minutes" bought nothing for 10 minutes; at the default "every hour", an hour.
 */
export const UNREGISTERED_RETRY_SECONDS = 10;
/** A threshold order without a reference at launch must set one within this of its first registered check. */
const REFERENCE_WITHIN_SECONDS = 3600;
/** Pool samples kept per venue (a day of hourly turns, about 3 h of turns every minute); older ones are dropped. */
export const POOL_HISTORY_PER_VENUE = 192;

/** Each venue's rate this turn, HBAR per USDC for the per-operation maximum, for the decision line (`poolV2`, `poolV1`). */
function poolRateData(quotes: VenueQuotes): Record<string, string> {
  const rate = (out: bigint) => formatUnits((out * 1_000_000n) / quotes.amountIn, 8);
  return { ...(quotes.v2 !== null ? { poolV2: rate(quotes.v2) } : {}), ...(quotes.v1 !== null ? { poolV1: rate(quotes.v1) } : {}) };
}
/** How long an owner account's key read on the mirror node is kept (review of hardfleet: was 5 minutes). */
const OWNER_KEY_CACHE_MS = 60_000;
/** A signature that fails against a key older than this reads the key again once. */
const OWNER_KEY_RECHECK_MS = 30_000;

/** Agents' turns run at once; a Sentinel does not take one. */
export const TURN_LANES = 8;
/** Agents' orders read at once (a mirror node read each, and the order's work); a Sentinel does not take one. */
export const ORDER_LANES = 16;

/** Runs at most `max` tasks at once, in the order they came; a slot goes straight to the next waiter. */
function limited(max: number): (task: () => Promise<void>) => Promise<void> {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (task) => {
    if (running >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    try {
      await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

const ERROR_TEXT = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 160);

export function createFleetHost(options: FleetHostOptions) {
  const { kit, reads, hcs, evm, deployments } = options;
  const maxAgents = options.maxAgents ?? 5;
  const nowMs = options.now ?? (() => Date.now());
  const nowS = () => Math.floor(nowMs() / 1000);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const waitOrders = options.waitMs?.orders ?? 30_000;
  const waitFunding = options.waitMs?.funding ?? 60_000;
  const minFunding = options.minFundingTinybars ?? 100_000_000n;
  const createKey = options.createKey ?? createAgentKey;
  const log = options.log ?? (() => undefined);
  const hostAddress = lower(kit.identity.address);
  const agents = new Map<Address, AgentRecord>();
  const lanes = limited(TURN_LANES);
  const orderLanes = limited(ORDER_LANES);
  const launchLimits = options.launchLimits ?? { inFlight: 4, perMinute: 20 };
  let launchesInFlight = 0;
  let launchWindow = { minute: -1, count: 0, byOwner: new Map<string, number>() };
  const authRequired = options.launchAuth?.required ?? true;
  const ownerAllowlist = options.launchAuth?.ownerAllowlist ? new Set(options.launchAuth.ownerAllowlist) : null;
  const maxPerOwner = options.launchAuth?.maxAgentsPerOwner ?? 3;
  const keyLookupsPerMinute = options.launchAuth?.keyLookupsPerMinute ?? 30;
  const teamOwners = options.launchAuth?.teamOwners ? new Set(options.launchAuth.teamOwners) : null;
  const openCap = options.launchAuth?.maxAgentsPerOpenOwner ?? null;
  const reservedTeamSlots = Math.max(0, Math.min(maxAgents - 1, options.launchAuth?.reservedTeamSlots ?? 0));
  /** An owner the open policy applies to: no allowlist on this host, the policy on, and not in the team. */
  const isOpenOwner = (owner: string): boolean => ownerAllowlist === null && openCap !== null && !(teamOwners?.has(owner) ?? false);
  /** The live agents (and launches under way) one owner may have. */
  const capOf = (owner: string): number => (isOpenOwner(owner) ? Math.min(openCap!, maxPerOwner) : maxPerOwner);
  /** The slots an owner's launch may take: the open ones leave `reservedTeamSlots` to the team. */
  const slotsFor = (owner: string): number => (isOpenOwner(owner) ? maxAgents - reservedTeamSlots : maxAgents);
  const perOwnerPerMinuteOf = (owner: string): number => launchLimits.perOwnerPerMinute ?? capOf(owner) + 2;
  /**
   * Owner keys read on the mirror node (and accounts without one), for one minute; a signature that
   * fails against a key read more than 30 s ago reads it again once (review of hardfleet: a key the
   * owner just rotated, either way, is seen at once).
   */
  const ownerKeys = new Map<string, { key: OwnerAccountKey | null; at: number }>();
  let keyLookups = { minute: -1, count: 0 };
  /** Launch messages already accepted, until they expire: a second use is refused. */
  const usedLaunches = new Map<Hex, number>();
  /**
   * Launches counted and not yet born or refused (review of hardfleet): they hold their slot, their
   * place in the owner's cap and their name while they read the chain, so concurrent launches cannot
   * all pass the caps before the first one is stored.
   */
  const pendingLaunches = new Set<{ ownerAccount: string; name: string }>();
  let history: ChainlinkHistory | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const chainlinkHistory = (): ChainlinkHistory =>
    (history ??= createChainlinkHistory({ ethCall: reads.ethCall, aggregator: deployments.chainlinkHbarUsd }));

  const iso = (seconds: number | null): string | null => (seconds === null ? null : new Date(seconds * 1000).toISOString());

  async function isAdmittedNow(): Promise<boolean> {
    try {
      return await readContract(reads.ethCall, {
        address: deployments.enclaveRegistry,
        abi: ENCLAVE_REGISTRY_ABI,
        functionName: "isAdmitted",
        args: [hostAddress, "fleet-host"],
      });
    } catch {
      return false;
    }
  }

  function liveAgents(): AgentRecord[] {
    return [...agents.values()].filter((a) => a.phase === "born" || a.phase === "active");
  }

  function expire(): void {
    const now = nowS();
    for (const [address, a] of agents) {
      if (a.phase === "born" && now > a.activateBefore) {
        agents.delete(address);
        log("agent-expired", { phase: "born" });
      }
    }
  }

  /**
   * Waits until the orders topic's first message is `set-rules` with this hash. On an owner-signed
   * topic (`signedBy`: the vault's owner), the first order signed by the owner must be that
   * `set-rules`; anything unsigned before it is skipped.
   */
  async function waitForSetRules(topicId: string, rulesHash: Hex, signedBy: Address | null = null): Promise<boolean> {
    const deadline = nowMs() + waitOrders;
    for (;;) {
      try {
        const page = await reads.readTopic(topicId);
        if (signedBy === null) {
          const first = page.messages[0];
          if (first) {
            const decoded = decodeHcsMessage(SetRulesMessageSchema, first.bytes);
            return decoded.ok && decoded.message.rulesHash === rulesHash;
          }
        } else {
          for (const m of page.messages) {
            const checked = await checkRelayedOrder(m.bytes, { ordersTopic: topicId, owner: signedBy, consensusTimestamp: m.consensusTimestamp, seen: new Set() });
            if (!checked.ok) continue;
            return checked.order.type === "set-rules" && checked.order.rulesHash === rulesHash;
          }
        }
      } catch {
        // the mirror node may lag or fail: try again until the deadline
      }
      if (nowMs() >= deadline) return false;
      await sleep(2000);
    }
  }

  // ------------------------------------------------------------------ launch

  /**
   * A threshold order executes once (spec S6 § 2 quater): its vault must never have swapped, so an
   * owner who removes the agent and launches again on the same vault does not get a second
   * execution by accident. Read on-chain (the day's spend) and on the mirror node (`Swapped` logs);
   * a mirror node that cannot answer refuses the launch (nothing is signed).
   */
  async function checkFreshOrderVault(vault: Address, token: Address, amount: bigint): Promise<void> {
    if (amount <= 0n) throw new HostError("bad-request", "a threshold order needs a non-zero amount (the rules' per-operation maximum)", 400);
    let spent: bigint;
    let swapped: boolean;
    try {
      [spent, swapped] = await Promise.all([
        readContract(reads.ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "spentInWindow", args: [token] }),
        reads.hasLog(vault, SWAPPED_TOPIC0),
      ]);
    } catch (e) {
      throw new HostError("vault-not-ready", `cannot confirm that this vault never swapped: ${ERROR_TEXT(e)}`, 409);
    }
    if (spent > 0n || swapped) throw new HostError("vault-not-ready", "this vault has already swapped: a threshold order executes once; launch it with a new vault", 409);
  }

  /**
   * The allowlist, the slots and the owner's cap (and the name, when given): the refusal, or null.
   * Live agents and the other launches still under way count (never this launch's own place).
   */
  function capRefusal(ownerAccount: string, name: string | null, self: { ownerAccount: string; name: string } | null): HostError | null {
    if (ownerAllowlist !== null && !ownerAllowlist.has(ownerAccount)) {
      return new HostError("unauthorized", "this fleet host launches agents for its listed owner accounts only", 403);
    }
    expire();
    const taken = [...liveAgents(), ...[...pendingLaunches].filter((p) => p !== self)];
    const slots = slotsFor(ownerAccount);
    if (taken.length >= slots) {
      return new HostError("slots-full", slots === maxAgents ? `all ${maxAgents} agent slots are taken` : `all ${slots} agent slots open to any owner are taken (${maxAgents - slots} more are kept for the team)`, 409);
    }
    const cap = capOf(ownerAccount);
    if (taken.filter((a) => a.ownerAccount === ownerAccount).length >= cap) {
      return new HostError("owner-limit", `this owner already has ${cap === 1 ? "a live agent or a launch under way" : `${cap} live agents or launches under way`} on this host (the most one owner may have); stop one first`, 409);
    }
    if (name !== null && taken.some((a) => a.ownerAccount === ownerAccount && a.name === name)) {
      return new HostError("name-taken", `this owner already has a live agent named ${name}`, 409);
    }
    return null;
  }

  /**
   * Whether this owner may launch now (the allowlist, the slots, its cap), with the reason: public
   * (`GET /health?owner=0.0.x`), so the browser refuses before any wallet transaction (review of PR #130).
   */
  function room(ownerAccount: string): { canLaunch: boolean; code: HostErrorCode | null; reason: string | null } {
    const refused = capRefusal(ownerAccount, null, null);
    return refused === null ? { canLaunch: true, code: null, reason: null } : { canLaunch: false, code: refused.code, reason: refused.message };
  }

  /**
   * The refusals that need no read, run before a launch is counted (review of P5): junk launches
   * that fail here cost nothing and must not fill the in-flight or per-minute budget.
   */
  function checkBeforeReads(req: z.output<typeof LaunchRequestSchema>, self: { ownerAccount: string; name: string } | null = null) {
    const recipe = getRecipe(req.template);
    if (recipe === null) throw new HostError("unknown-template", `no recipe for template ${req.template}`, 400);
    // The model the owner chose is the one the agent pays for: this host buys decisions of one model only.
    const decider = options.ai ?? null;
    if (recipe.usesAi && req.aiModel !== null && decider !== null && req.aiModel !== decider.model) {
      throw new HostError("bad-request", `this host buys AI decisions from ${decider.model} only, not ${req.aiModel}`, 400);
    }
    const refused = capRefusal(req.ownerAccount, req.name, self);
    if (refused !== null) throw refused;
    const params = recipe.paramsSchema.safeParse(req.params);
    if (!params.success) throw new HostError("bad-request", `invalid params: ${params.error.issues[0]?.message ?? "invalid"}`, 400);
    if (recipe.id === SENTINEL_ID) {
      if (req.vault !== null || req.rulesJson !== null) throw new HostError("bad-request", "the Sentinel has no vault and no rules of its own", 400);
      if ((req.watch ?? []).length === 0) throw new HostError("bad-request", "the Sentinel needs at least one vault to watch", 400);
    } else if (req.vault === null || req.rulesJson === null) {
      throw new HostError("bad-request", "this template needs its vault and its rules", 400);
    }
    return { recipe, params: params.data };
  }

  async function launch(raw: unknown): Promise<LaunchResponse> {
    const parsed = LaunchRequestSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HostError("bad-request", `invalid launch request: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 200)}`, 400);
    }
    checkBeforeReads(parsed.data);
    // The owner's signature, before any chain read (at most one mirror-node read of the owner's key).
    const signed = await authenticate(raw as Record<string, unknown>, parsed.data);
    checkBeforeReads(parsed.data);
    // From here to the count, nothing awaits: concurrent launches see each other's count and use of
    // a signed message; only launches that will read the chain are counted.
    const minute = Math.floor(nowMs() / 60_000);
    if (launchWindow.minute !== minute) launchWindow = { minute, count: 0, byOwner: new Map() };
    if (launchesInFlight >= launchLimits.inFlight || launchWindow.count >= launchLimits.perMinute) {
      throw new HostError("busy", "too many launches right now; try again in a minute", 503);
    }
    // One owner's share of the window (L1): its own signed launches, refused after they count, must
    // not use up the minute for everyone. Counted after the signature, so no one spends another's.
    const ownerCount = launchWindow.byOwner.get(parsed.data.ownerAccount) ?? 0;
    const perOwnerPerMinute = perOwnerPerMinuteOf(parsed.data.ownerAccount);
    if (ownerCount >= perOwnerPerMinute) {
      throw new HostError("busy", `this owner made ${perOwnerPerMinute} launches this minute (the most one owner may); try again in a minute`, 503);
    }
    if (signed !== null) {
      if (usedLaunches.has(signed.id)) throw new HostError("unauthorized", "this signed launch was already used: launch again", 401);
      usedLaunches.set(signed.id, signed.expiresAt);
    }
    const ownerKey = signed?.key ?? null;
    // A browser wallet cannot write an HCS topic: its orders are relayed, so only signed ones count.
    const ordersSigned = parsed.data.ordersSigned === true || signed?.scheme === "eip191";
    // The place is held before the first await (released when the launch ends, born or refused).
    const place = { ownerAccount: parsed.data.ownerAccount, name: parsed.data.name };
    pendingLaunches.add(place);
    launchWindow.count += 1;
    launchWindow.byOwner.set(parsed.data.ownerAccount, ownerCount + 1);
    launchesInFlight += 1;
    try {
      return await launchOnce(parsed.data, ownerKey, place, ordersSigned);
    } finally {
      launchesInFlight -= 1;
      pendingLaunches.delete(place);
    }
  }

  /** The owner key of an account: from the cache (younger than `maxAgeMs`), or one mirror-node read (bounded per minute). */
  async function ownerKeyOf(accountId: string, maxAgeMs = OWNER_KEY_CACHE_MS): Promise<{ key: OwnerAccountKey | null; at: number }> {
    const now = nowMs();
    const cached = ownerKeys.get(accountId);
    if (cached !== undefined && now - cached.at < maxAgeMs) return cached;
    const minute = Math.floor(now / 60_000);
    if (keyLookups.minute !== minute) keyLookups = { minute, count: 0 };
    if (keyLookups.count >= keyLookupsPerMinute) throw new HostError("busy", "too many launches from new owners right now; try again in a minute", 503);
    keyLookups.count += 1;
    let key: OwnerAccountKey | null;
    try {
      key = await reads.ownerKey(accountId);
    } catch (e) {
      throw new HostError("chain-error", `the owner account's key cannot be read on the mirror node: ${ERROR_TEXT(e)}`, 502);
    }
    ownerKeys.delete(accountId);
    if (ownerKeys.size >= 256) ownerKeys.delete(ownerKeys.keys().next().value!);
    const entry = { key, at: now };
    ownerKeys.set(accountId, entry);
    return entry;
  }

  /**
   * The owner's signature of the launch (red team goal 6): for this host, not expired, not used
   * before, by the key the mirror node shows for `ownerAccount`. Null when launches need no
   * signature here (tests) and none was sent. The caller marks the message used, with no await
   * between that and its own checks.
   */
  async function authenticate(raw: Record<string, unknown>, req: z.output<typeof LaunchRequestSchema>): Promise<{ key: OwnerAccountKey; id: Hex; expiresAt: number; scheme: "hedera" | "eip191" } | null> {
    const auth = req.auth;
    if (auth === undefined) {
      if (authRequired) throw new HostError("unauthorized", "a launch must be signed by the owner account's key (auth): update the MCP, and import the owner key", 401);
      return null;
    }
    const now = nowS();
    if (lower(auth.host) !== hostAddress) throw new HostError("unauthorized", "this launch is signed for another fleet host", 401);
    if (auth.expiresAt <= now) throw new HostError("unauthorized", "this launch's signature has expired: launch again", 401);
    if (auth.expiresAt > now + LAUNCH_AUTH_MAX_VALIDITY_SECONDS) throw new HostError("unauthorized", "this launch's signature is valid for too long (10 minutes at most)", 401);
    const { auth: _auth, ...body } = raw;
    let message: Uint8Array;
    let id: Hex;
    try {
      message = launchAuthMessage(body, hostAddress, auth.expiresAt);
      id = launchMessageId(body, hostAddress, auth.expiresAt);
    } catch {
      throw new HostError("bad-request", "the launch body cannot be written as canonical JSON", 400);
    }
    for (const [used, until] of usedLaunches) if (until <= now) usedLaunches.delete(used);
    if (usedLaunches.has(id)) throw new HostError("unauthorized", "this signed launch was already used: launch again", 401);
    if (usedLaunches.size >= 4096) throw new HostError("busy", "too many launches right now; try again in a minute", 503);
    const scheme = auth.scheme ?? "hedera";
    const refusal = async (key: OwnerAccountKey | null): Promise<HostError | null> => {
      if (key === null) return new HostError("unauthorized", `the owner account ${req.ownerAccount} does not exist on Hedera`, 401);
      if (scheme === "eip191") {
        // A browser wallet: EIP-191 by the account's current ECDSA key (its EVM address, recovered).
        if (key.keyType !== "ecdsa") return new HostError("unauthorized", `the owner account ${req.ownerAccount} has no single ECDSA key: a browser wallet's signature cannot be its own`, 401);
        if (!(await verifyOwnerEip191(key, message, auth.signature as Hex))) {
          return new HostError("unauthorized", `this launch is not signed by the wallet of ${req.ownerAccount} (the EVM address of its key, as the mirror node shows it)`, 401);
        }
        return null;
      }
      if (key.keyType === "other") return new HostError("unauthorized", `the owner account ${req.ownerAccount} has a key list or a threshold key: launches are signed by a single ECDSA or ED25519 key`, 401);
      if (key.keyType === "ecdsa" && ecdsaHighS(auth.signature as Hex)) {
        return new HostError("unauthorized", "this launch's ECDSA signature has a high s (a malleable form): it is refused; sign again with an up-to-date client (it signs with a low s)", 401);
      }
      if (!verifyOwnerSignature(key, message, auth.signature as Hex)) {
        return new HostError("unauthorized", `this launch is not signed by the key of ${req.ownerAccount} (as the mirror node shows it)`, 401);
      }
      return null;
    };
    let entry = await ownerKeyOf(req.ownerAccount);
    let refused = await refusal(entry.key);
    // The owner may have rotated the key since it was read: read it once more (bounded per minute).
    if (refused !== null && nowMs() - entry.at > OWNER_KEY_RECHECK_MS) {
      entry = await ownerKeyOf(req.ownerAccount, OWNER_KEY_RECHECK_MS);
      refused = await refusal(entry.key);
    }
    if (refused !== null) throw refused;
    return { key: entry.key!, id, expiresAt: auth.expiresAt, scheme };
  }

  /** The vault's owner must be the account that signed the launch (when it was signed). */
  function checkSigner(owner: Address, req: z.output<typeof LaunchRequestSchema>, key: OwnerAccountKey | null, what: string): void {
    if (key !== null && !ownerIsAccount(owner, req.ownerAccount, key)) {
      throw new HostError("unauthorized", `${what} is not owned by ${req.ownerAccount}, the account that signed the launch`, 401);
    }
  }

  async function launchOnce(req: z.output<typeof LaunchRequestSchema>, ownerKey: OwnerAccountKey | null, place: { ownerAccount: string; name: string }, ordersSigned = false): Promise<LaunchResponse> {
    if (!(await isAdmittedNow())) throw new HostError("not-admitted", "this fleet host is not admitted on EnclaveRegistry now", 503);
    // Again after the await: an agent may have been stored meanwhile (its own place excepted).
    const { recipe, params } = checkBeforeReads(req, place);

    let owner: Address;
    let vault: Address | null = null;
    let rules: VaultRules | null = null;
    let rulesHash: Hex;
    if (recipe.id === SENTINEL_ID) {
      const watch = req.watch ?? [];
      // One vault after the other, stopping at the first owner that differs (P5: no fan-out of reads).
      let first: Address | null = null;
      for (const w of watch) {
        const o = (await readVaultState(reads.ethCall, lower(w.vault))).owner;
        if (first === null) checkSigner(o, req, ownerKey, "the watched vault");
        first ??= o;
        if (o !== first) throw new HostError("bad-request", "every watched vault must have the same owner", 400);
      }
      owner = first!;
      rulesHash = keccak256CanonicalJson({ template: recipe.id, watch: watch.map((w) => lower(w.vault)).sort(), params: params as Record<string, number> });
    } else {
      vault = lower(req.vault!);
      const rulesJson = req.rulesJson!;
      // The vault was created a few seconds ago: the relay's eth_call reads the mirror node's state,
      // which may not have the contract yet ("0x"). Read again until the orders' deadline (local
      // rehearsal 2, B20: fleet_launch failed at step 5 once in four runs).
      let state;
      const vaultDeadline = nowMs() + waitOrders;
      for (;;) {
        try {
          state = await readVaultState(reads.ethCall, vault);
          break;
        } catch (e) {
          if (nowMs() >= vaultDeadline) throw new HostError("vault-not-ready", `the vault cannot be read: ${ERROR_TEXT(e)}`, 409);
          await sleep(2000);
        }
      }
      checkSigner(state.owner, req, ownerKey, "this vault");
      // Relayed orders recover to an EIP-191 signer, never to a long-zero address (review of PR #130, PR130-6):
      // such a launch could only wait for set-rules in vain, so it is refused now, before any wait.
      if (ordersSigned && ownerKey !== null && lower(state.owner) !== ecdsaKeyAddress(ownerKey)) {
        throw new HostError("bad-request", "relayed orders need a vault owned by your wallet's EVM address (the address of the account's single ECDSA key), not by the account's long-zero address: create the vault from that wallet", 400);
      }
      if (state.agent !== ZERO_ADDRESS) throw new HostError("vault-not-ready", "this vault already has an agent", 409);
      if (state.killed || state.isStopped) throw new HostError("vault-not-ready", "this vault is stopped", 409);
      rulesHash = state.policy;
      if (rulesHashOfText(rulesJson) !== rulesHash) {
        throw new HostError("rules-mismatch", "keccak256 of rulesJson is not the vault's policyOf()", 409);
      }
      try {
        rules = parseRulesJson(rulesJson);
      } catch {
        throw new HostError("bad-request", "rulesJson is not in the vault rules format", 400);
      }
      if ((recipe.id === SMART_DCA_PLUS_ID || recipe.id === THRESHOLD_ORDER_ID) && lower(rules.tokens[0]!.token) !== lower(deployments.saucerUsdc.address)) {
        throw new HostError("bad-request", `${recipe.name} trades SaucerSwap USDC: it must be the rules' first token`, 400);
      }
      if (recipe.id === THRESHOLD_ORDER_ID) await checkFreshOrderVault(vault, lower(rules.tokens[0]!.token), BigInt(rules.tokens[0]!.maxPerOp));
      if (!(await waitForSetRules(req.ordersTopic, rulesHash, ordersSigned ? state.owner : null))) {
        throw new HostError("orders-not-ready", "the orders topic does not start with set-rules for these rules (yet)", 409);
      }
      owner = state.owner;
    }

    const key = createKey();
    const bornAt = nowS();
    const certificate = await signBirthCertificate(
      buildBirthCertificate({ agent: key.address, owner, templateId: recipe.id, rulesHash, vault: vault ?? ZERO_ADDRESS, bornAt }),
      kit.identity,
    );
    const record: AgentRecord = {
      name: req.name,
      templateId: recipe.id,
      recipe,
      params: params,
      ownerAccount: req.ownerAccount,
      ownerAddress: owner,
      vault,
      vaultId: req.vaultId ?? null,
      ordersTopic: req.ordersTopic,
      ordersSigned,
      orderNonces: new Set(),
      rulesJson: req.rulesJson,
      rules,
      rulesHash: vault !== null ? rulesHash : null,
      aiModel: recipe.usesAi ? req.aiModel : null,
      turnSeconds: req.turnSeconds,
      checkSeconds:
        recipe.checkSeconds !== undefined
          ? Math.min(req.turnSeconds, recipe.checkSeconds)
          : recipe.id === SENTINEL_ID
            ? Math.min(req.turnSeconds, recipe.defaultTurnSeconds)
            : req.turnSeconds,
      watch: req.watch ?? [],
      key,
      certificate,
      phase: "born",
      bornAt,
      activateBefore: bornAt + ACTIVATE_WITHIN_SECONDS,
      activation: null,
      activating: null,
      writers: null,
      journalHeld: null,
      account: null,
      journalTopic: null,
      ledgerTopic: null,
      erc8004AgentId: null,
      registered: false,
      pausedByOrder: false,
      turn: 0,
      lastTurnAt: null,
      nextTurnAt: null,
      lastJournalAt: null,
      lastError: null,
      orders: { afterTimestamp: undefined, lastSequence: 0 },
      poolHistory: [],
      spendSamples: new Map(),
      pendingTest: null,
      guarding: false,
      pendingSwap: null,
      order: recipe.id === THRESHOLD_ORDER_ID ? { reference: null, referenceBy: null, state: "watching", lastStatus: null } : null,
      busy: false,
      polling: false,
      exclusive: Promise.resolve(),
    };
    pendingLaunches.delete(place);
    agents.set(key.address, record);
    log("agent-born", { template: recipe.id, slots: liveAgents().length });
    return {
      v: HOST_API_VERSION,
      agent: { name: record.name, address: key.address, phase: "born", certificate, activateBefore: iso(record.activateBefore)! },
    };
  }

  // ------------------------------------------------------------------ activation

  function find(address: string): AgentRecord {
    const record = /^0x[0-9a-fA-F]{40}$/.test(address) ? agents.get(lower(address)) : undefined;
    if (!record) throw new HostError("unknown-agent", "no agent with this address on this host", 404);
    return record;
  }

  async function activate(address: string): Promise<ActivateResponse> {
    const record = find(address);
    if (record.activation !== null) return record.activation;
    // Set before the first await: a concurrent call (any client can seal a fresh request) joins it.
    if (record.activating !== null) return record.activating;
    if (record.phase !== "born") throw new HostError("wrong-phase", `the agent is ${record.phase}`, 409);
    if (nowS() > record.activateBefore) {
      agents.delete(record.key.address);
      throw new HostError("wrong-phase", "the agent was not activated in time; launch it again", 409);
    }
    record.activating = activateOnce(record).finally(() => {
      record.activating = null;
    });
    return record.activating;
  }

  async function activateOnce(record: AgentRecord): Promise<ActivateResponse> {
    // 1. The owner's HBAR created the agent's (hollow) account.
    const deadline = nowMs() + waitFunding;
    let account: string | null = null;
    for (;;) {
      const found = await reads.account(record.key.address).catch(() => null);
      if (found !== null && found.balanceTinybars >= minFunding) {
        account = found.accountId;
        break;
      }
      if (nowMs() >= deadline) break;
      await sleep(2000);
    }
    if (account === null) throw new HostError("not-funded", "the agent's account has not received its HBAR yet", 409);

    // 2. Its journal: the agent's first transaction, which completes its account. Then its ledger.
    let journal;
    let ledger;
    try {
      journal = await hcs.createTopic(record.key, account, `${BRAND.name} journal ${record.name}`);
      ledger = await hcs.createTopic(record.key, account, `${BRAND.name} ledger ${record.name}`);
    } catch (e) {
      throw new HostError("chain-error", `creating the agent's topics failed: ${ERROR_TEXT(e)}`, 502);
    }
    record.account = account;
    record.journalTopic = journal.topicId;
    record.ledgerTopic = ledger.topicId;
    const writers = createAgentWriters({ hcs, key: record.key, account, journalTopic: journal.topicId, ledgerTopic: ledger.topicId });
    record.writers = writers;

    // 3. Its ERC-8004 identity, registered by its own key (so its agentWallet is its address).
    let identityLink: string | null = null;
    try {
      const card = buildAgentCard({
        name: record.name,
        templateId: record.templateId,
        journalTopic: journal.topicId,
        ledgerTopic: ledger.topicId,
        ordersTopic: record.ordersTopic,
        vault: record.vault === null ? null : { id: record.vaultId, address: record.vault },
        hostAddress,
        pageUrl: options.agentPageBaseUrl ? `${options.agentPageBaseUrl.replace(/\/+$/, "")}/agents/${record.name}?owner=${record.ownerAccount}` : null,
      });
      const outcome = await evm.send(record.key, { to: deployments.erc8004Identity, data: encodeRegister(agentUri(card)), gas: REGISTER_GAS });
      identityLink = hashscanTransactionUrl(outcome.txId);
      if (outcome.status === "success") {
        const id = agentIdFromLogs(outcome.logs, deployments.erc8004Identity, record.key.address);
        record.erc8004AgentId = id === null ? null : id.toString();
      }
      await writers.ledger(hbarFeeLine({ tinybars: outcome.feeTinybars, txId: outcome.txId, at: nowS() })).catch(() => undefined);
    } catch (e) {
      log("erc8004-failed", { reason: ERROR_TEXT(e).slice(0, 80) });
    }

    // The threshold order's reference: the price at launch, when both oracles are fresh and agree
    // now (the same guards as every check); it goes in `born` and in the decision line after it.
    const reference = record.order !== null ? await launchReference(record) : null;
    const refPrice = reference?.decision.data.refPrice;
    const triggerPrice = reference?.decision.data.triggerPrice;
    // Typed too (sdk `born.reference`), so readers need not parse the text.
    const bornReference = BornReferenceSchema.safeParse({ price: refPrice, triggerPrice }).data ?? null;
    const bornText =
      bornReference !== null
        ? `Born; reference ${bornReference.price} USD, buys at ${bornReference.triggerPrice} USD or under.`
        : `Born in the fleet host${record.erc8004AgentId === null ? "" : `, ERC-8004 identity ${record.erc8004AgentId}`}.`;

    // 4. `born`, always the first journal message.
    await writers.journal({
      v: 1,
      type: "born",
      name: record.name,
      template: record.templateId,
      aiModel: record.aiModel,
      turnSeconds: record.turnSeconds,
      certificate: record.certificate,
      erc8004AgentId: record.erc8004AgentId,
      ordersTopic: record.ordersTopic,
      ...(bornReference !== null ? { reference: bornReference } : {}),
      text: storedText(bornText),
    });
    record.lastJournalAt = nowS();
    if (reference !== null && record.order !== null) {
      record.order.reference = reference.reference;
      await writeDecision(record, reference.decision, { model: null, receiptHash: null });
      record.order.lastStatus = "watching";
    }
    record.phase = "active";
    record.nextTurnAt = nowS();
    record.activation = {
      v: HOST_API_VERSION,
      agent: {
        name: record.name,
        address: record.key.address,
        account,
        journalTopic: journal.topicId,
        ledgerTopic: ledger.topicId,
        erc8004AgentId: record.erc8004AgentId,
        links: { journal: hashscanTopicUrl(journal.topicId), ledger: hashscanTopicUrl(ledger.topicId), identity: identityLink },
        journalTxId: journal.txId,
      },
    };
    log("agent-active", { template: record.templateId, identity: record.erc8004AgentId !== null });
    return record.activation;
  }

  /** The threshold order's reference at launch (both oracles fresh and agreeing now), or null. */
  async function launchReference(record: AgentRecord): Promise<OrderHold | null> {
    const rules = record.rules;
    if (rules === null) return null;
    const [chainlink, supra] = await Promise.all([
      readOracle<OraclePrice>(() => readChainlinkLatest(reads.ethCall, deployments.chainlinkHbarUsd)),
      readOracle<OraclePrice>(() => readSupra(reads.ethCall, deployments.supraPush)),
    ]);
    const amount = BigInt(rules.tokens[0]!.maxPerOp);
    const trading = { token: lower(rules.tokens[0]!.token), tokenId: deployments.saucerUsdc.tokenId, tokenOut: WHBAR_ADDRESS, amount, remaining: amount };
    const check = checkOrder({ now: nowS(), endsAt: rules.endsAt, chainlink, supra, reference: null, trading }, record.params as ThresholdOrderParams);
    return check.kind === "hold" && check.status === "reference-set" && check.reference !== null ? check : null;
  }

  // ------------------------------------------------------------------ status

  function statusOf(record: AgentRecord): AgentStatus {
    return {
      v: HOST_API_VERSION,
      name: record.name,
      template: record.templateId,
      address: record.key.address,
      phase: record.phase,
      ownerAccount: record.ownerAccount,
      account: record.account,
      vault: record.vault,
      ordersTopic: record.ordersTopic,
      journalTopic: record.journalTopic,
      ledgerTopic: record.ledgerTopic,
      erc8004AgentId: record.erc8004AgentId,
      rulesHash: record.rulesHash,
      registered: record.registered,
      pausedByOrder: record.pausedByOrder,
      turn: record.turn,
      turnSeconds: record.turnSeconds,
      lastTurnAt: iso(record.lastTurnAt),
      nextTurnAt: iso(record.nextTurnAt),
      lastError: record.lastError,
    };
  }

  function status(address: string): AgentStatus {
    return statusOf(find(address));
  }

  // ------------------------------------------------------------------ journal helpers

  async function journal(record: AgentRecord, message: Parameters<AgentWriters["journal"]>[0]): Promise<string | null> {
    if (record.writers === null) return null;
    if (record.journalHeld !== null) {
      record.journalHeld.push(message);
      return null;
    }
    try {
      const { txId } = await record.writers.journal(message);
      record.lastJournalAt = nowS();
      return txId;
    } catch (e) {
      record.lastError = `journal write failed: ${ERROR_TEXT(e)}`.slice(0, 200);
      log("journal-failed", { type: String(message.type) });
      return null;
    }
  }

  const OP = { swap: "swap", topUp: "top-up", pause: "pause" } as const;
  const tokenIdOf = (address: Address): string | null => {
    if (lower(address) === lower(deployments.saucerUsdc.address)) return deployments.saucerUsdc.tokenId;
    if (lower(address) === WHBAR_ADDRESS) return "0.0.15058";
    return /^0x0{24}/.test(address) ? `0.0.${BigInt(`0x${address.slice(26)}`)}` : null;
  };

  /** `Refused by vault: 200 > daily cap` (docs/contracts/fleet-api.md). */
  function refusalLine(refusedBy: string, amount: bigint | null, reason: string): string {
    const cause = reason.replace(/^refused by \w+:\s*/, "");
    if (amount !== null && cause.startsWith("over ")) return `Refused by ${refusedBy}: ${formatUsdc(amount)} > ${cause.slice(5)}`;
    return `Refused by ${refusedBy}: ${cause}`;
  }

  /**
   * Runs one action and writes its result: `action`, `approval-request` (a swap above the soft
   * limit, P2), or `refusal` (by the vault, the allowance or the host).
   */
  async function runAction(record: AgentRecord, action: RecipeAction, flags: { test: boolean; skipRuleCheck?: boolean; approved?: boolean }): Promise<ExecutionResult | null> {
    let result: ExecutionResult;
    const amount = action.fn === "swap" ? action.amountIn : action.fn === "topUp" ? action.amount : null;
    const tokenId = action.fn === "swap" ? tokenIdOf(action.tokenIn) : action.fn === "topUp" ? deployments.usdc.tokenId : null;
    try {
      result = await executeAction({ key: record.key, vault: record.vault, recipe: record.recipe, reads, evm }, action, {
        skipRuleCheck: flags.skipRuleCheck === true,
        approved: flags.approved === true,
      });
    } catch (e) {
      if (e instanceof NotAllowedError) {
        await journal(record, {
          v: 1,
          type: "refusal",
          op: action.fn === "pause" ? "pause" : action.fn === "topUp" ? "top-up" : "swap",
          txId: null,
          refusedBy: "host",
          reason: storedReason(`refused by host: the ${record.templateId} recipe may not call ${action.fn}`),
          test: flags.test,
          amount: amount === null ? null : amount.toString(),
          tokenId,
          text: storedText(`Refused by host: ${action.fn} is not allowed for this recipe`),
        });
        return null;
      }
      if (e instanceof EvmOutcomeUnknownError) {
        // sent: it may have executed. Said as such (never "could not be sent"), never sent again for this action;
        // the next turn decides on what the chain then shows (the vault's own caps hold either way)
        record.lastError = `action outcome unknown: ${ERROR_TEXT(e)}`.slice(0, 200);
        log("action-outcome-unknown", { fn: action.fn, hash: e.hash });
        await journal(record, { v: 1, type: "error", turn: record.turn > 0 ? record.turn : null, reason: storedReason(`The ${action.fn} was sent, but its outcome could not be read yet (the chain's read side is behind or down): it may have gone through. It is not sent again.`) });
        return null;
      }
      record.lastError = `action failed: ${ERROR_TEXT(e)}`.slice(0, 200);
      await journal(record, { v: 1, type: "error", turn: record.turn > 0 ? record.turn : null, reason: storedReason(`The ${action.fn} could not be sent: ${ERROR_TEXT(e)}`) });
      return null;
    }
    if (result.status === "blocked") {
      await journal(record, {
        v: 1,
        type: "refusal",
        op: OP[action.fn],
        txId: null,
        refusedBy: "host",
        reason: storedReason(`refused by host: ${result.reason}`),
        test: flags.test,
        amount: amount === null ? null : amount.toString(),
        tokenId,
        text: storedText(refusalLine("host", amount, `refused by host: ${result.reason}`)),
      });
      return result;
    }
    const at = nowS();
    if (record.writers !== null) {
      await record.writers.ledger(hbarFeeLine({ tinybars: result.outcome.feeTinybars, txId: result.outcome.txId, at })).catch(() => undefined);
    }
    if (result.status === "refused") {
      await journal(record, {
        v: 1,
        type: "refusal",
        op: OP[action.fn],
        txId: result.outcome.txId,
        refusedBy: result.refusedBy,
        reason: storedReason(result.reason),
        test: flags.test,
        amount: amount === null ? null : amount.toString(),
        tokenId,
        text: storedText(refusalLine(result.refusedBy, amount, result.reason)),
      });
      return result;
    }
    if (result.status === "requested") {
      const requestId = action.fn !== "swap" ? null : (result.requestId ?? (await recoverRequestId(record, action)));
      if (action.fn !== "swap" || requestId === null) {
        await journal(record, { v: 1, type: "error", turn: record.turn > 0 ? record.turn : null, reason: storedReason("The vault recorded a request whose id could not be read; nothing more done.") });
        return result;
      }
      record.pendingSwap = { id: requestId, action, requestedAt: at };
      await journal(record, {
        v: 1,
        type: "approval-request",
        id: requestId.toString(),
        amount: action.amountIn.toString(),
        tokenId: tokenId ?? deployments.saucerUsdc.tokenId,
        expiresAt: at + VAULT_REQUEST_TTL_SECONDS,
        text: storedText(`Asks the owner to approve a swap of ${formatUsdc(action.amountIn, { minFractionDigits: 2 })} USDC on ${action.venue.toUpperCase()} (request ${requestId})`),
      });
      return result;
    }
    let text: string | undefined;
    if (action.fn === "swap") {
      const out = result.amountOut === null ? "?" : formatUnits(result.amountOut, 8, { minFractionDigits: 2 });
      text = `${flags.test ? "UNEXPECTED test spend went through: " : ""}Bought ${out} HBAR for ${formatUsdc(action.amountIn, { minFractionDigits: 2 })} USDC on ${action.venue.toUpperCase()}`;
    } else if (action.fn === "pause") {
      text = `Paused the vault of ${action.target ?? "a watched agent"} (${action.cause})`;
    } else {
      text = `Topped up ${formatUsdc(action.amount, { minFractionDigits: 2 })} USDC for AI decisions`;
    }
    await journal(record, {
      v: 1,
      type: "action",
      op: OP[action.fn],
      txId: result.outcome.txId,
      amountIn: amount === null ? null : amount.toString(),
      tokenIn: tokenId,
      amountOut: result.amountOut === null ? null : result.amountOut.toString(),
      tokenOut: action.fn === "swap" ? tokenIdOf(action.tokenOut) : null,
      venue: action.fn === "swap" ? VENUE_JOURNAL_NAME[action.venue] : null,
      target: action.fn === "pause" ? action.target : null,
      text: storedText(text),
    });
    return result;
  }

  /**
   * A request the vault accepted but whose `LargeSwapRequested` log was not in the receipt: its id is
   * the vault's pending swap request, if that one is this agent's, unused and for this amount (the
   * vault binds the rest of the terms: a different request would refuse this swap). Null otherwise.
   */
  async function recoverRequestId(record: AgentRecord, action: SwapAction): Promise<bigint | null> {
    if (record.vault === null) return null;
    try {
      const id = await readContract(reads.ethCall, { address: record.vault, abi: AGENT_VAULT_ABI, functionName: "pendingRequestOf", args: [VAULT_ACTION.swap] });
      if (id === 0n) return null;
      const request = await readContract(reads.ethCall, { address: record.vault, abi: AGENT_VAULT_ABI, functionName: "requestOf", args: [id] });
      const ours = lower(request.agent) === record.key.address && !request.executed && request.approvedUntil === 0n && request.amount === action.amountIn;
      return ours ? id : null;
    } catch {
      return null;
    }
  }

  async function writeDecision(record: AgentRecord, decision: Decision, ai: { model: string | null; receiptHash: Hex | null }): Promise<void> {
    await journal(record, {
      v: 1,
      type: "decision",
      turn: Math.max(1, record.turn),
      decision: decision.verb,
      amount: decision.amount === null ? null : decision.amount.toString(),
      tokenId: decision.tokenId,
      venue: decision.venue === null ? null : VENUE_JOURNAL_NAME[decision.venue],
      reason: storedReason(decision.reason),
      aiModel: ai.model,
      aiReceiptHash: ai.receiptHash,
      data: decision.data,
      text: storedText(decisionLine(decision, record.templateId)),
    });
  }

  function decisionLine(d: Decision, templateId: string): string {
    if (d.verb === "buy" && d.amount !== null && d.venue !== null) return `Buy ${formatUsdc(d.amount, { minFractionDigits: 2 })} USDC of HBAR on ${d.venue.toUpperCase()}`;
    if (d.verb === "pause") return `Pause ${d.actions.length} vault${d.actions.length === 1 ? "" : "s"}`;
    if (d.verb === "watch" && templateId === THRESHOLD_ORDER_ID) {
      const amount = typeof d.data.amountIn === "string" ? `${d.data.amountIn} USDC of HBAR` : "HBAR";
      return typeof d.data.triggerPrice === "string" ? `Watching: buys ${amount} at ${d.data.triggerPrice} USD or under` : "Watching the price";
    }
    if (d.verb === "watch") return "All watched vaults look normal";
    if (d.verb === "stop") return "Stopped: the rules have ended";
    return d.verb === "wait" ? "Wait for a cheaper hour" : "Skip this turn";
  }

  // ------------------------------------------------------------------ stopping

  async function stopAgent(record: AgentRecord, reason: string | null): Promise<void> {
    if (record.phase === "stopped") return;
    record.phase = "stopped";
    record.nextTurnAt = null;
    if (reason !== null) {
      await journal(record, {
        v: 1,
        type: "decision",
        turn: Math.max(1, record.turn),
        decision: "stop",
        amount: null,
        tokenId: null,
        venue: null,
        reason: storedReason(reason),
        aiModel: null,
        aiReceiptHash: null,
        data: {},
        text: storedText("Stopped"),
      });
    }
    log("agent-stopped", { template: record.templateId });
  }

  // ------------------------------------------------------------------ orders

  async function ack(record: AgentRecord, orderType: OrderMessage["type"], sequence: number): Promise<void> {
    await journal(record, { v: 1, type: "order-ack", orderType, orderSequence: sequence, text: storedText(`Order ${orderType} read`) });
  }

  async function handleOrder(record: AgentRecord, order: OrderMessage, sequence: number): Promise<void> {
    switch (order.type) {
      case "set-rules": {
        if (record.vault === null) return ack(record, "set-rules", sequence);
        const state = await readVaultState(reads.ethCall, record.vault);
        if (order.rulesHash !== state.policy) {
          await journal(record, { v: 1, type: "error", turn: null, reason: storedReason("New rules on the orders topic do not match the vault's policy; keeping the vault's rules.") });
          return;
        }
        record.rulesJson = order.rulesJson;
        record.rules = parseRulesJson(order.rulesJson);
        record.rulesHash = state.policy;
        return ack(record, "set-rules", sequence);
      }
      case "pause":
        record.pausedByOrder = true;
        return ack(record, "pause", sequence);
      case "resume":
        record.pausedByOrder = false;
        return ack(record, "resume", sequence);
      case "stop":
        await ack(record, "stop", sequence);
        return stopAgent(record, null);
      case "test-vault": {
        await ack(record, "test-vault", sequence);
        // The demo of the vault's refusal: a swap beyond the rules, signed by the agent key,
        // WITHOUT our own rule check ("we skip our own check to show the vault's").
        const tokenIn = lower(toLongZeroAddress(order.tokenId));
        const action: SwapAction = {
          fn: "swap",
          venue: "v2",
          tokenIn,
          tokenOut: WHBAR_ADDRESS,
          amountIn: BigInt(order.amount),
          expectedOut: 0n,
          // The executor sends it with a minimum no pool can pay (UNFILLABLE_MIN_OUT): never a real swap.
          minOut: UNFILLABLE_MIN_OUT,
          path: encodeV2Path(tokenIn, WHBAR_ADDRESS),
        };
        await runAction(record, action, { test: true, skipRuleCheck: true });
        return;
      }
      case "test-sentinel": {
        await ack(record, "test-sentinel", sequence);
        if (record.templateId !== SENTINEL_ID) {
          await journal(record, { v: 1, type: "error", turn: null, reason: storedReason("A test-sentinel order reached an agent that is not a Sentinel; ignored.") });
          return;
        }
        record.pendingTest = { source: order.reading.source, price: parseUnits(order.reading.price, 18), ageSeconds: order.reading.ageSeconds };
        await sentinelTurn(record);
        return;
      }
    }
  }

  async function pollOrders(record: AgentRecord): Promise<void> {
    if (record.phase !== "active") return;
    const page = await reads.readTopic(record.ordersTopic, record.orders.afterTimestamp);
    for (const message of page.messages) {
      if (message.sequenceNumber <= record.orders.lastSequence) continue;
      record.orders.lastSequence = message.sequenceNumber;
      let order: OrderMessage;
      if (record.ordersSigned) {
        // Our relay's topic: only the vault owner's signed orders, each nonce once (host/orderAuth.ts).
        const checked = await checkRelayedOrder(message.bytes, { ordersTopic: record.ordersTopic, owner: record.ownerAddress, consensusTimestamp: message.consensusTimestamp, seen: record.orderNonces });
        if (!checked.ok) {
          log("order-ignored", { sequence: message.sequenceNumber, reason: checked.reason });
          continue;
        }
        if (record.orderNonces.size >= 4096) record.orderNonces.delete(record.orderNonces.values().next().value!);
        record.orderNonces.add(checked.nonce);
        order = checked.order;
      } else {
        const decoded = decodeHcsMessage(OrderMessageSchema, message.bytes);
        if (!decoded.ok) {
          log("order-unreadable", { sequence: message.sequenceNumber });
          continue;
        }
        order = decoded.message;
      }
      await handleOrder(record, order, message.sequenceNumber);
      if (record.phase !== "active") break;
    }
    if (page.resumeAfter !== null) record.orders.afterTimestamp = page.resumeAfter;
  }

  // ------------------------------------------------------------------ turns

  async function readOracle<T>(read: () => Promise<T>): Promise<T | null> {
    try {
      return await read();
    } catch {
      return null;
    }
  }

  /** True when the owner's rules allow this exact swap (`swapRoutes`); the vault refuses any other. */
  function routeAllowed(rules: VaultRules, venue: Venue, tokenIn: Address): boolean {
    const path = swapPath(venue, tokenIn, WHBAR_ADDRESS);
    const name = venue === "v2" ? "V2" : "V1";
    return rules.swapRoutes.some((r) => r.venue === name && r.path.toLowerCase() === path);
  }

  /** The vault's price floor of each allowed route (`minRate`), from the owner's rules (kept in step with `set-rules`). */
  function routeFloors(rules: VaultRules, tokenIn: Address): RouteFloors {
    const floors: RouteFloors = {};
    for (const venue of ["v2", "v1"] as const) {
      const path = swapPath(venue, tokenIn, WHBAR_ADDRESS);
      const route = rules.swapRoutes.find((r) => r.venue === (venue === "v2" ? "V2" : "V1") && r.path.toLowerCase() === path);
      if (route !== undefined) floors[venue] = swapRouteMinRate(route);
    }
    return floors;
  }

  /** The quotes of the venues whose route the rules allow; a venue the rules do not allow is not quoted (null). */
  async function readQuotes(amountIn: bigint, at: number, record: AgentRecord): Promise<VenueQuotes> {
    const tokenIn = lower(deployments.saucerUsdc.address);
    const rules = record.rules!;
    const [v2, v1] = await Promise.all([
      routeAllowed(rules, "v2", tokenIn) ? quoteV2(reads.ethCall, deployments.quoterV2, tokenIn, WHBAR_ADDRESS, amountIn) : Promise.resolve(null),
      routeAllowed(rules, "v1", tokenIn) ? quoteV1(reads.ethCall, deployments.routerV1, tokenIn, WHBAR_ADDRESS, amountIn) : Promise.resolve(null),
    ]);
    if (v2 !== null) record.poolHistory.push(poolSample("v2", amountIn, v2, at));
    if (v1 !== null) record.poolHistory.push(poolSample("v1", amountIn, v1, at));
    // Bounded: the last 24 h, and at most POOL_HISTORY_PER_VENUE samples of each venue.
    const recent = record.poolHistory.filter((s) => s.at >= at - 86_400);
    record.poolHistory = [...recent.filter((s) => s.venue === "v2").slice(-POOL_HISTORY_PER_VENUE), ...recent.filter((s) => s.venue === "v1").slice(-POOL_HISTORY_PER_VENUE)].sort((a, b) => a.at - b.at);
    return { amountIn, v2, v1 };
  }

  async function dcaTurn(record: AgentRecord): Promise<void> {
    const vault = record.vault!;
    const rules = record.rules!;
    const params = record.params as SmartDcaPlusParams;
    const gate = await readVaultGate(reads.ethCall, vault);
    if (gate.killed || gate.isStopped) return stopAgent(record, "The vault is stopped: the agent stops.");
    record.registered = gate.agent === record.key.address;
    if (!record.registered) {
      if (nowS() - record.bornAt > UNREGISTERED_GIVE_UP_SECONDS) {
        await journal(record, { v: 1, type: "error", turn: null, reason: storedReason(`The owner did not register this agent in its vault within ${UNREGISTERED_GIVE_UP_TEXT}; stopping.`) });
        await stopAgent(record, null);
        return;
      }
      record.nextTurnAt = nowS() + Math.min(UNREGISTERED_RETRY_SECONDS, record.checkSeconds);
      return;
    }
    if (gate.paused || record.pausedByOrder) return;
    // P2 (I18): a large swap waiting for the owner comes first; no new decision while it waits.
    if (record.pendingSwap !== null) {
      const settled = await settlePendingSwap(record, vault);
      if (settled.kind !== "cleared" && settled.kind !== "used") return;
    }
    record.turn += 1;
    const now = nowS();
    const trading = rules.tokens[0]!;
    // A quote of the per-operation maximum at every turn, not only on buy turns (red team goal 6):
    // a fresh agent has a pool reference sooner, and a pool moved and held shows in each turn's line.
    const [refresh, supra, window, turnQuotes] = await Promise.all([
      readOracle(() => chainlinkHistory().refresh(now)),
      readOracle(() => readSupra(reads.ethCall, deployments.supraPush)),
      readTokenWindow(reads.ethCall, vault, lower(trading.token)),
      readQuotes(BigInt(trading.maxPerOp), now, record).catch(() => null),
    ]);
    const floors = routeFloors(rules, lower(trading.token));
    const tradingToken = { token: lower(trading.token), tokenId: deployments.saucerUsdc.tokenId, tokenOut: WHBAR_ADDRESS, maxPerOp: window.maxPerOp, remaining: window.remaining };
    const plan = planBuy(
      { now, endsAt: rules.endsAt, chainlink: refresh?.latest ?? null, supra, history: refresh?.samples ?? [], trading: tradingToken },
      params,
    );
    let decision: Decision;
    let aiInfo: { model: string | null; receiptHash: Hex | null } = { model: null, receiptHash: null };
    if (plan.kind === "skip") {
      decision = plan.decision;
    } else {
      decision = finishBuy(plan, await readQuotes(plan.amount, now, record), params, tradingToken, record.poolHistory, now, floors);
      const ai = options.ai ?? null;
      // No AI for an agent launched without one: it decides by its rule alone, and pays nothing.
      if (decision.verb === "buy" && ai !== null && record.aiModel !== null) {
        const result = await ai
          .decide(
            { templateId: record.templateId, proposal: decision.reason, facts: decision.data, bounds: { maxAmount: plan.amount, minAmount: BigInt(params.minAmount) } },
            { key: record.key, account: record.account!, topUp: (amount, minimum) => topUpForAi(record, amount, minimum ?? 1n), dailyCap: BigInt(rules.topUpDailyCap) },
          )
          .catch((e: unknown): AiDecisionResult => ({ ok: false, reason: ERROR_TEXT(e) }));
        // What was paid is written to the ledger even when the decision is refused afterwards.
        const purchase = result.ok ? result.purchase : (result.purchase ?? null);
        if (purchase !== null && record.writers !== null) {
          await record.writers
            .ledger({ kind: "usdc-cost", amount: purchase.amount.toString(), asset: "USDC", counterparty: purchase.payee, txId: purchase.txId, receiptHash: result.ok ? result.receiptHash : null, at: now })
            .catch(() => undefined);
        }
        // A signed payment whose settlement is not known has no transaction for a ledger line: the
        // journal names it, so the money can be traced on the mirror node.
        const unconfirmed = result.unconfirmed ?? null;
        if (unconfirmed !== null) {
          log("ai-payment-unconfirmed", { amount: unconfirmed.amount.toString() });
          await journal(record, {
            v: 1,
            type: "error",
            turn: record.turn,
            reason: storedReason(`A payment of ${formatUsdc(unconfirmed.amount)} USDC to ${unconfirmed.payTo} for the AI decision was signed and sent; its settlement is not known.`),
          });
        }
        if (!result.ok) {
          decision = { ...decision, verb: "skip", reason: `No AI decision this turn (${result.reason}); nothing done in doubt.`, actions: [], amount: null, tokenId: null, venue: null };
        } else {
          aiInfo = { model: result.model, receiptHash: result.receiptHash };
          if (!result.answer.buy) {
            decision = { ...decision, verb: "wait", reason: result.answer.reason, actions: [], amount: null, tokenId: null, venue: null };
          } else if (result.answer.amount < plan.amount) {
            const smaller = { ...plan, amount: result.answer.amount };
            decision = finishBuy(smaller, await readQuotes(smaller.amount, now, record), params, tradingToken, record.poolHistory, now, floors);
            if (decision.verb === "buy") decision = { ...decision, reason: result.answer.reason };
          } else {
            decision = { ...decision, reason: result.answer.reason };
          }
        }
      }
    }
    // This turn's pool rates on a line without quotes of its own (the sdk keeps 16 data fields at most).
    if (turnQuotes !== null && decision.data.quoteV2 === undefined && decision.data.quoteV1 === undefined) {
      const extra = poolRateData(turnQuotes);
      if (Object.keys(decision.data).length + Object.keys(extra).length <= 16) decision = { ...decision, data: { ...decision.data, ...extra } };
    }
    await writeDecision(record, decision, aiInfo);
    for (const action of decision.actions) {
      // Read the vault again before each action (the owner or the Sentinel may have paused it).
      if (record.pausedByOrder || record.phase !== "active") break;
      await runAction(record, action, { test: false });
    }
    if (decision.verb === "stop") await stopAgent(record, null);
  }

  /**
   * The large swap the agent asked for (P2, I18): made with exactly the requested terms once the
   * owner approved it (within its 30 minutes); dropped when it was used, replaced by a newer
   * request, or not approved within `REQUEST_TTL` (1 hour), and the agent decides again on fresh
   * quotes. "waiting": the owner has not answered yet.
   */
  async function settlePendingSwap(record: AgentRecord, vault: Address): Promise<{ kind: "waiting" | "cleared" | "used" } | { kind: "done"; result: ExecutionResult | null }> {
    const pending = record.pendingSwap!;
    const now = nowS();
    let request: { approvedUntil: bigint; executed: boolean; agent: string };
    let latest: bigint;
    try {
      [request, latest] = await Promise.all([
        readContract(reads.ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "requestOf", args: [pending.id] }),
        readContract(reads.ethCall, { address: vault, abi: AGENT_VAULT_ABI, functionName: "pendingRequestOf", args: [VAULT_ACTION.swap] }),
      ]);
    } catch {
      return { kind: "waiting" };
    }
    const approved = request.approvedUntil !== 0n;
    const usable = approved && !request.executed && BigInt(now) <= request.approvedUntil && lower(request.agent) === record.key.address;
    if (usable) {
      record.pendingSwap = null;
      record.turn += 1;
      const result = await runAction(record, pending.action, { test: false, approved: true });
      // Paused between the gate and the send: nothing was sent, and the pause wins. The approval
      // stays the vault's to judge (30 minutes): kept, used after a resume, or dropped once lapsed.
      if (result !== null && result.status === "blocked" && result.reason === "the vault is paused") {
        record.pendingSwap = pending;
        return { kind: "waiting" };
      }
      return { kind: "done", result };
    }
    const expired = request.executed || latest !== pending.id || (approved ? BigInt(now) > request.approvedUntil : now > pending.requestedAt + VAULT_REQUEST_TTL_SECONDS);
    if (!expired) return { kind: "waiting" };
    // Not an error: the owner said nothing (the site shows the request as expired from the vault).
    record.pendingSwap = null;
    log("large-request-dropped", { executed: request.executed });
    return { kind: request.executed ? "used" : "cleared" };
  }

  /** `topUp` for the agent's own x402 purchases, through the executor (Smart DCA+ may call it). */
  async function topUpForAi(record: AgentRecord, amount: bigint, minimum: bigint): Promise<boolean> {
    if (!isAllowedVaultFunction(record.recipe, "topUp") || record.vault === null) return false;
    // Cut to what the vault allows now, so a top-up is never sent only to be refused.
    const room = await readTopUpRoom(reads.ethCall, record.vault).catch(() => 0n);
    const send = amount < room ? amount : room;
    if (send <= 0n || send < minimum) return false;
    const result = await runAction(record, { fn: "topUp", amount: send }, { test: false });
    return result !== null && result.status === "done";
  }

  /** Writes a threshold order's check when its status changed, or as the heartbeat the panel needs. */
  async function journalHold(record: AgentRecord, hold: OrderHold): Promise<void> {
    const order = record.order!;
    const heartbeatDue = record.lastJournalAt === null || nowS() - record.lastJournalAt >= record.turnSeconds;
    if (hold.status !== order.lastStatus || heartbeatDue) await writeDecision(record, hold.decision, { model: null, receiptHash: null });
    // Right after the reference line, "watching" is no news.
    order.lastStatus = hold.status === "reference-set" ? "watching" : hold.status;
  }

  /** Closes the threshold order for good, and stops the agent with the reason. */
  async function closeOrder(record: AgentRecord, reason: string): Promise<void> {
    record.order!.state = "closed";
    await stopAgent(record, reason);
  }

  /**
   * The threshold order (spec S6 § 2 quater). One execution only: the state moves to `firing`
   * before the first await of the firing path (turns of one agent never overlap: `busy`), and any
   * swap the agent sent (made, or refused by the vault, or of unknown fate) closes the order. A
   * request above the soft limit (P2, I18) waits for the owner; once approved, the host makes
   * exactly that swap and the order closes; dropped unapproved, the order watches again.
   */
  async function thresholdTurn(record: AgentRecord): Promise<void> {
    const order = record.order!;
    if (order.state === "closed" || order.state === "firing") return;
    const vault = record.vault!;
    const params = record.params as ThresholdOrderParams;
    const gate = await readVaultGate(reads.ethCall, vault);
    if (gate.killed) return closeOrder(record, "The vault is stopped: the order closes.");
    if (gate.isStopped) return closeOrder(record, "The order reached its end date without its threshold being crossed; nothing bought.");
    record.registered = gate.agent === record.key.address;
    if (!record.registered) {
      if (nowS() - record.bornAt > UNREGISTERED_GIVE_UP_SECONDS) {
        await journal(record, { v: 1, type: "error", turn: null, reason: storedReason(`The owner did not register this agent in its vault within ${UNREGISTERED_GIVE_UP_TEXT}; stopping.`) });
        await closeOrder(record, "Not registered in time: the order closes.");
        return;
      }
      record.nextTurnAt = nowS() + Math.min(UNREGISTERED_RETRY_SECONDS, record.checkSeconds);
      return;
    }
    // The Sentinel's pause (or the owner's) wins: nothing is read or sent while paused.
    if (gate.paused || record.pausedByOrder) return;
    if (record.pendingSwap !== null) {
      const settled = await settlePendingSwap(record, vault);
      if (settled.kind === "waiting") return;
      if (settled.kind === "used") return closeOrder(record, "The approved swap was already used: the order closes.");
      if (settled.kind === "done") return closeOrder(record, closingReason(settled.result, true));
      order.state = "watching"; // dropped unapproved: nothing was swapped, the order watches again
    }

    record.turn += 1;
    const now = nowS();
    const tradingToken = lower(record.rules!.tokens[0]!.token);
    const [chainlink, supra, window] = await Promise.all([
      readOracle<OraclePrice>(() => readChainlinkLatest(reads.ethCall, deployments.chainlinkHbarUsd)),
      readOracle<OraclePrice>(() => readSupra(reads.ethCall, deployments.supraPush)),
      readTokenWindow(reads.ethCall, vault, tradingToken),
    ]);
    const trading = { token: tradingToken, tokenId: deployments.saucerUsdc.tokenId, tokenOut: WHBAR_ADDRESS, amount: window.maxPerOp, remaining: window.remaining };
    const input = { now, endsAt: record.rules!.endsAt, chainlink, supra, reference: order.reference, trading };
    const check = checkOrder(input, params);
    if (check.kind === "hold") {
      order.reference = check.reference;
      if (check.status === "ended") return closeOrder(record, check.decision.reason);
      // "Below now" must stay near the price at launch: no reference within the bound, no order.
      if (order.reference === null) {
        order.referenceBy ??= now + REFERENCE_WITHIN_SECONDS;
        if (now >= order.referenceBy) {
          return closeOrder(record, "No price both oracles agreed on within 1 h of the start: the order closes without buying; launch it again.");
        }
      }
      // The pool's own reference for the firing check: its quotes of the order's amount at each
      // check while it watches (red team goal 6, P2). Quotes that fail are simply not recorded.
      if (check.status === "watching" && order.reference !== null) await readQuotes(trading.amount, now, record).catch(() => null);
      return journalHold(record, check);
    }
    const finished = finishOrder(check, await readQuotes(trading.amount, now, record), params, trading, { history: record.poolHistory, now }, routeFloors(record.rules!, tradingToken));
    if (finished.kind === "hold") return journalHold(record, finished);

    // Fire: from here on, the order is never evaluated again until this swap's fate is known.
    order.state = "firing";
    order.lastStatus = null;
    await writeDecision(record, finished.decision, { model: null, receiptHash: null });
    const action = finished.decision.actions[0]!;
    let result: ExecutionResult | null = null;
    try {
      result = await runAction(record, action, { test: false });
    } finally {
      if (result !== null && result.status === "requested" && record.pendingSwap !== null) {
        order.state = "asked";
      } else if (result !== null && result.status === "blocked" && result.reason === "the vault is paused") {
        order.state = "watching"; // nothing was sent: paused between the gate and the send
      } else {
        order.state = "closed";
      }
    }
    if (order.state === "closed") await stopAgent(record, closingReason(result, false));
  }

  /** Why the order closed after its one swap was sent (or could not be). */
  function closingReason(result: ExecutionResult | null, approved: boolean): string {
    if (result === null) return "The order's swap could not be confirmed: closed, never sent again.";
    if (result.status === "done") return approved ? "Order filled once, as the owner approved: closed." : "Order filled once: closed.";
    if (result.status === "refused") return "The vault refused the order's swap: closed, never sent again.";
    if (result.status === "requested") return "The order's request to the owner could not be tracked: closed, never asked again.";
    return "The host could not send the order's swap: closed.";
  }

  /**
   * True once the Sentinel is the guardian of one of the vaults it watches (the owner's
   * `setGuardian`, its acceptance on chain). Until then it is checked at each turn; a Sentinel the
   * owner never names guardian stops after 2 hours and frees its slot, as an agent its vault never
   * registers (red team goal 6, P4: anyone could launch one on any vault, fund it with 1 HBAR and
   * hold a slot for ever). Once a guardian, it stays (the owner stops it with `stop`).
   */
  async function sentinelGuards(record: AgentRecord): Promise<boolean> {
    if (record.guarding) return true;
    const guardians = await Promise.all(
      record.watch.map((w) => readContract(reads.ethCall, { address: lower(w.vault), abi: AGENT_VAULT_ABI, functionName: "guardian" }).catch(() => null)),
    );
    record.guarding = guardians.some((g) => g !== null && lower(g) === record.key.address);
    return record.guarding;
  }

  async function sentinelTurn(record: AgentRecord): Promise<void> {
    const params = record.params as SentinelParams;
    const now = nowS();
    if (!(await sentinelGuards(record)) && now - record.bornAt > UNREGISTERED_GIVE_UP_SECONDS) {
      await journal(record, { v: 1, type: "error", turn: null, reason: storedReason(`The owner did not make this Sentinel the guardian of a watched vault within ${UNREGISTERED_GIVE_UP_TEXT}; stopping.`) });
      return stopAgent(record, null);
    }
    const test = record.pendingTest;
    record.pendingTest = null;
    record.turn += 1;
    let [chainlink, supra] = await Promise.all([
      readOracle<OraclePrice>(() => readChainlinkLatest(reads.ethCall, deployments.chainlinkHbarUsd)),
      readOracle<OraclePrice>(() => readSupra(reads.ethCall, deployments.supraPush)),
    ]);
    if (test !== null) {
      const reading = { price: test.price, updatedAt: now - test.ageSeconds };
      if (test.source === "chainlink") chainlink = reading;
      else supra = reading;
    }
    const watched: WatchedVault[] = await Promise.all(
      record.watch.map(async (w): Promise<WatchedVault> => {
        const vault = lower(w.vault);
        const [gate, window, account] = await Promise.all([
          readVaultGate(reads.ethCall, vault),
          readTokenWindow(reads.ethCall, vault, lower(deployments.saucerUsdc.address)).catch(() => null),
          w.account === null ? Promise.resolve(null) : reads.account(w.account).catch(() => null),
        ]);
        const samples = (record.spendSamples.get(vault) ?? []).filter((s) => s.at >= now - params.fastSpendWindowSeconds);
        const spent = window?.spent ?? 0n;
        const previous = samples[0] ?? null;
        samples.push({ spent, at: now });
        record.spendSamples.set(vault, samples);
        return {
          name: w.name,
          account: w.account,
          vault,
          paused: gate.paused,
          killed: gate.killed || gate.isStopped,
          dailyCap: window?.dailyCap ?? 0n,
          spent,
          previous,
          hbarTinybars: account?.balanceTinybars ?? null,
        };
      }),
    );
    const decision = sentinelDecide({ now, chainlink, supra, test: test !== null, watched }, params);
    const heartbeatDue = record.lastJournalAt === null || now - record.lastJournalAt >= record.turnSeconds;
    // Pause first, then write it (spec F10, step 4): the decision, the alerts and each action's line
    // are held while the pauses are sent, then written in that same order. A journal line takes
    // seconds on Hedera: written first, 16 alerts delayed the first pause by as many writes.
    const pausing = decision.actions.length > 0;
    if (pausing) record.journalHeld = [];
    try {
      if (pausing || test !== null || heartbeatDue) await writeDecision(record, decision, { model: null, receiptHash: null });
      for (const alert of decision.alerts) {
        await journal(record, { v: 1, type: "alert", cause: alert.cause, target: alert.target, reason: storedReason(alert.reason), test: alert.test, text: storedText(`${alert.test ? "TEST " : ""}${alert.cause} alert`) });
      }
      for (const action of decision.actions) await runAction(record, action, { test: test !== null });
    } finally {
      if (pausing) {
        const held = record.journalHeld ?? [];
        record.journalHeld = null;
        for (const message of held) await journal(record, message);
      }
    }
  }

  async function runTurn(record: AgentRecord): Promise<void> {
    if (record.phase !== "active") return;
    const now = nowS();
    record.lastTurnAt = now;
    record.nextTurnAt = now + record.checkSeconds;
    try {
      if (record.templateId === SMART_DCA_PLUS_ID) await dcaTurn(record);
      else if (record.templateId === SENTINEL_ID) await sentinelTurn(record);
      else if (record.templateId === THRESHOLD_ORDER_ID) await thresholdTurn(record);
      record.lastError = null;
    } catch (e) {
      record.lastError = `turn failed: ${ERROR_TEXT(e)}`.slice(0, 200);
      await journal(record, { v: 1, type: "error", turn: record.turn > 0 ? record.turn : null, reason: storedReason(`The turn failed: ${ERROR_TEXT(e)}`) });
    }
  }

  /** Runs `task` once the agent's previous orders read or turn is over (never two at once for one agent). */
  function exclusively(record: AgentRecord, task: () => Promise<void>): Promise<void> {
    const run = record.exclusive.then(task);
    record.exclusive = run.catch(() => undefined);
    return run;
  }

  /**
   * One pass: expire stale births, read every agent's orders, run the turns that are due. Each
   * agent's orders are read on every pass (at most `ORDER_LANES` at once), even while its turn
   * waits for one of the `TURN_LANES`: a stop or a pause is acknowledged in seconds, not after the
   * other agents' turns (docs/load.md § 4: 51 s with 49 turns due at once). One agent's orders and
   * turn never overlap (`exclusive`), its orders read first; a turn is queued once (`busy`), so
   * none is run twice. A Sentinel waits for no lane: the guardian's check and pause do not queue
   * behind the other agents (with 49 agents due at once, one after the other, the pause came after 65 s).
   */
  async function tick(): Promise<void> {
    expire();
    const now = nowS();
    const steps: Array<Promise<void>> = [];
    for (const record of liveAgents()) {
      if (record.phase !== "active") continue;
      const sentinel = record.templateId === SENTINEL_ID;
      // each flag is claimed before any await: a pass that starts meanwhile skips that step
      if (!record.polling) {
        record.polling = true;
        const read = async (): Promise<void> => {
          await pollOrders(record).catch((e: unknown) => {
            record.lastError = `orders read failed: ${ERROR_TEXT(e)}`.slice(0, 200);
          });
        };
        steps.push(exclusively(record, () => (sentinel ? read() : orderLanes(read))).finally(() => {
          record.polling = false;
        }));
      }
      if (!record.busy && record.nextTurnAt !== null && record.nextTurnAt <= now) {
        record.busy = true;
        const turn = (): Promise<void> =>
          exclusively(record, async () => {
            if (record.phase === "active" && record.nextTurnAt !== null && record.nextTurnAt <= now) await runTurn(record);
          }).finally(() => {
            record.busy = false;
          });
        steps.push(sentinel ? turn() : lanes(turn));
      }
    }
    await Promise.all(steps);
  }

  return {
    hostAddress,
    launch,
    activate,
    status,
    list: (): AgentStatus[] => [...agents.values()].map(statusOf),
    /** The slots: used and max, free for any owner, and for an owner of the open policy its slots, what is free and its cap (null: policy off). */
    slots: () => {
      expire();
      const taken = liveAgents().length + pendingLaunches.size;
      const openSlots = maxAgents - reservedTeamSlots;
      return {
        used: liveAgents().length,
        max: maxAgents,
        free: Math.max(0, maxAgents - taken),
        open: ownerAllowlist === null && openCap !== null ? { slots: openSlots, free: Math.max(0, openSlots - taken), perOwner: Math.min(openCap, maxPerOwner) } : null,
      };
    },
    room,
    /** The model this host buys AI decisions from (`AI_MODEL`), or null without a gateway (rule alone). Public. */
    aiModel: (): string | null => options.ai?.model ?? null,
    /** One AI decision's price at most (base units of Circle USDC), or null without a gateway or when the decider does not say. Public. */
    aiPricePerDecision: (): bigint | null => options.ai?.pricePerDecision ?? null,
    tick,
    /** Polls orders every `pollMs` (5 s) and runs due turns. */
    start(pollMs = 5000): void {
      if (timer !== null) return;
      timer = setInterval(() => void tick().catch(() => undefined), pollMs);
      timer.unref?.();
    },
    stop(): void {
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
  };
}

export type FleetHost = ReturnType<typeof createFleetHost>;
