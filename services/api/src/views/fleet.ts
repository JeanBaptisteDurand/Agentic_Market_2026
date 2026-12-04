/**
 * The online agents (spec S4 § 2.1, spec S7 § 5): `GET /api/fleet`, `GET /api/agents/<name>`
 * and `GET /api/templates`, in the exact formats of docs/contracts/fleet-api.md.
 *
 * Everything comes from public data on the mirror node:
 * - the vault's state from its own events (the constructor emits every rule: `TokenLimitSet`,
 *   `TopUpSet`, `SwapRouteSet`, `EndsAtSet`, `GuardianSet`, `RulesHashSet`; then `PausedBy`,
 *   `Unpaused`, `Killed`, `AgentRegistered`, each spend: `Paid`, `ToppedUp`, `Swapped`, and the
 *   green light: `LargeRequested`, `LargeSwapRequested`, `LargeApproved`, `LargeExecuted`). The
 *   24 h window is the contract's: 25 one-hour buckets, this hour and the 24 before it;
 * - the agent's journal (`journal-<agent>`, the topic its first transaction created) and its
 *   owner's orders (`orders-<agent>`, first message `set-rules`);
 * - the owner's HIP-336 allowances to the vault, the agent's HBAR, the host's admission.
 */
import {
  ALERT_TEXTS,
  JournalMessageSchema,
  OrderMessageSchema,
  aiModelLabel,
  deriveAgentState,
  hashscanContractUrl,
  hashscanTopicUrl,
  hashscanTransactionUrl,
  parseRulesJson,
  rulesHashOfText,
  swapPathTokenIn,
  swapPathTokenOut,
  templateLabel,
  UsdPriceSchema,
  type AgentDetail,
  type AgentReference,
  type Alert,
  type AlertKind,
  type ApprovalRow,
  type SwapVenue,
  type FleetAgent,
  type FleetResponse,
  type JournalMessage,
  type JournalRow,
  type RefusalRow,
  type Template,
  type TemplatesResponse,
  type VaultRules,
} from "@am/sdk";
import { tsIso, tsSeconds, type TopicMessage } from "../chain.ts";
import { argAddress, argBigint, argBool, argBytes, argBytes32, argNumber, type ChainEvent } from "../events.ts";
import { HBAR_DECIMALS, fitText, fmtAmount, textAmount, tokenIdOfAddress, unixToIso } from "../format.ts";
import { agentLine, decisionModel, journalLine, refusalText, shownReason, type TokenLookup } from "../journalText.ts";
import type { LedgerAgent, LedgerRow, Machine, OwnersResponse } from "../schemas.ts";
import { TEMPLATE_CATALOG } from "../templates.ts";

// ---------------------------------------------------------------- inputs

export type VaultInput = {
  address: `0x${string}`;
  /** Its `0.0.x` id; null while the mirror node does not know it. */
  contractId: string | null;
  owner: `0x${string}`;
  ownerAccount: string | null;
  /** The factory's `VaultCreated`. */
  created: ChainEvent;
  /** The vault's own events, in chain order. */
  events: readonly ChainEvent[];
  /** What remains of the owner's allowances to the vault, by token id; null when not read. */
  allowances: ReadonlyMap<string, bigint> | null;
};

export type AgentInput = {
  vault: VaultInput;
  account: string | null;
  journalTopic: string | null;
  journal: readonly TopicMessage[];
  ordersTopic: string | null;
  orders: readonly TopicMessage[];
  hbarTinybars: bigint | null;
  /** The birth certificate verified (signature by the registered host, this vault, this agent); null if not checked. */
  certificateOk: boolean | null;
};

/**
 * A Sentinel (P1): an agent without a vault, found as the `guardian` of the vaults it watches
 * (`setGuardian`, docs/ai/journal/2026-12-03-fleet.md). Its birth certificate names the zero
 * address as vault, its owner, and is signed by its fleet host.
 */
export type SentinelInput = {
  /** Its key's address: the guardian of the watched vaults. */
  address: `0x${string}`;
  account: string | null;
  journalTopic: string | null;
  journal: readonly TopicMessage[];
  ordersTopic: string | null;
  hbarTinybars: bigint | null;
  /** The certificate verified (signed by the host it names, vault = zero address); null if not checked. */
  certificateOk: boolean | null;
  /** The vaults whose current guardian it is. */
  watched: readonly VaultInput[];
};

export type FleetInput = {
  now: number;
  updatedAt: string;
  agents: readonly AgentInput[];
  /** The Sentinels (guardians of the vaults read); none when absent. */
  sentinels?: readonly SentinelInput[];
  machines: readonly Machine[];
  tokens: TokenLookup;
  /** The ERC-8004 identity registry's `0.0.x` id (for its link); null if unknown. */
  identityRegistryId: string | null;
  siteUrl: string | null;
  /** The gateway's ledger rows (the price agents paid for their AI decisions). */
  gatewayRows: readonly LedgerRow[];
  /** The data seller, once it has sold (`dataSellerTemplate`); null or absent before. */
  dataSeller?: DataSellerTemplateInput | null;
};

/** The data seller as a template: its price now (null if unknown), and whether it sells now. */
export type DataSellerTemplateInput = { price: string | null; live: boolean };

/** The site's page of the data seller (its books, its price history). */
export const DATA_SELLER_PAGE = "/data-seller";

export type FleetBuild = {
  fleets: Map<string, FleetResponse>;
  details: Map<string, AgentDetail>;
  owners: OwnersResponse;
  templates: TemplatesResponse;
  /** Agent account → owner account (a payment by an agent is its owner's, I12). */
  agentOwners: Map<string, string>;
  issues: string[];
};

// ---------------------------------------------------------------- the vault from its events

export type VaultState = {
  tokens: Array<{ token: `0x${string}`; dailyCap: bigint; maxPerOp: bigint }>;
  topUp: { token: `0x${string}`; dailyCap: bigint } | null;
  endsAt: number | null;
  guardian: `0x${string}` | null;
  rulesHash: `0x${string}` | null;
  paused: boolean;
  pausedBy: `0x${string}` | null;
  /** The pause was made by the vault's guardian (the Sentinel) of that moment. */
  pausedByGuardian: boolean;
  pausedAt: string | null;
  unpausedAt: string | null;
  killed: boolean;
  killedAt: string | null;
  agent: { address: `0x${string}`; host: `0x${string}`; rulesHash: `0x${string}`; bornAt: number; registeredAt: string } | null;
  spends: Array<{ token: `0x${string}`; amount: bigint; at: string }>;
  topUps: Array<{ amount: bigint; at: string }>;
  large: Map<string, { approvedUntil: number | null; executed: boolean }>;
  /** The vault's large-spend requests (`LargeRequested`), by id: who asked (the agent then registered) and when. */
  requests: Map<string, { action: number; token: `0x${string}`; amount: bigint; requestedAt: number; agent: `0x${string}` | null }>;
  /** `pendingRequestOf(action)`: the latest request of each action, the only one the owner can approve. */
  pendingOf: Map<number, string>;
  /** The swap each swap request is for (`LargeSwapRequested`): the exact venue, path and minimum output. */
  swapRequests: Map<string, { venue: SwapVenue; path: `0x${string}`; amountOutMin: bigint }>;
  /** The routes the vault allows now (`SwapRouteSet`), by route key. */
  routes: Map<string, { venue: SwapVenue; path: `0x${string}`; minRate: bigint }>;
};

/** `AgentVault.Venue`, in the contract's order. */
const VENUES_BY_INDEX: readonly SwapVenue[] = ["V2", "V1"];
/** `AgentVault.Action`, in the contract's order. */
const ACTIONS_BY_INDEX = ["pay", "top-up", "swap"] as const;

function venueOf(index: number): SwapVenue {
  const v = VENUES_BY_INDEX[index];
  if (!v) throw new Error(`unknown venue ${index}`);
  return v;
}

/** `AgentVault.REQUEST_TTL`: how long a request can wait for the owner's approval. */
export const REQUEST_TTL_SECONDS = 3600;

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export function vaultState(vault: VaultInput): VaultState {
  const s: VaultState = {
    tokens: [],
    topUp: null,
    endsAt: null,
    guardian: null,
    rulesHash: null,
    paused: false,
    pausedBy: null,
    pausedByGuardian: false,
    pausedAt: null,
    unpausedAt: null,
    killed: false,
    killedAt: null,
    agent: null,
    spends: [],
    topUps: [],
    large: new Map(),
    requests: new Map(),
    pendingOf: new Map(),
    swapRequests: new Map(),
    routes: new Map(),
  };
  try {
    s.rulesHash = argBytes32(vault.created, "rulesHash");
  } catch {
    // keep null
  }
  for (const e of vault.events) {
    try {
      switch (e.name) {
        case "TokenLimitSet": {
          const token = argAddress(e, "token");
          const entry = { token, dailyCap: argBigint(e, "dailyCap"), maxPerOp: argBigint(e, "maxPerOp") };
          const i = s.tokens.findIndex((t) => t.token === token);
          if (i >= 0) s.tokens[i] = entry;
          else s.tokens.push(entry);
          break;
        }
        case "TopUpSet":
          s.topUp = { token: argAddress(e, "token"), dailyCap: argBigint(e, "dailyCap") };
          break;
        case "EndsAtSet":
          s.endsAt = argNumber(e, "endsAt");
          break;
        case "GuardianSet": {
          const g = argAddress(e, "guardian");
          s.guardian = g === ZERO_ADDRESS ? null : g;
          break;
        }
        case "RulesHashSet":
          s.rulesHash = argBytes32(e, "rulesHash");
          break;
        case "PausedBy":
          s.paused = true;
          s.pausedBy = argAddress(e, "by");
          s.pausedByGuardian = s.guardian !== null && s.pausedBy === s.guardian;
          s.pausedAt = e.timestamp;
          break;
        case "Unpaused":
          s.paused = false;
          s.pausedBy = null;
          s.pausedByGuardian = false;
          s.unpausedAt = e.timestamp;
          break;
        case "Killed":
          s.killed = true;
          s.killedAt = e.timestamp;
          break;
        case "AgentRegistered":
          s.agent = {
            address: argAddress(e, "agent"),
            host: argAddress(e, "host"),
            rulesHash: argBytes32(e, "rulesHash"),
            bornAt: argNumber(e, "bornAt"),
            registeredAt: e.timestamp,
          };
          break;
        case "AgentRemoved":
          s.agent = null;
          break;
        case "Paid":
          s.spends.push({ token: argAddress(e, "token"), amount: argBigint(e, "amount"), at: e.timestamp });
          break;
        case "ToppedUp": {
          const amount = argBigint(e, "amount");
          s.spends.push({ token: argAddress(e, "token"), amount, at: e.timestamp });
          s.topUps.push({ amount, at: e.timestamp });
          break;
        }
        case "Swapped":
          s.spends.push({ token: argAddress(e, "tokenIn"), amount: argBigint(e, "amountIn"), at: e.timestamp });
          break;
        case "LargeRequested": {
          const id = argBigint(e, "id").toString();
          const action = argNumber(e, "action");
          s.requests.set(id, {
            action,
            token: argAddress(e, "token"),
            amount: argBigint(e, "amount"),
            requestedAt: tsSeconds(e.timestamp),
            agent: s.agent?.address ?? null,
          });
          s.pendingOf.set(action, id);
          break;
        }
        case "LargeSwapRequested": {
          const id = argBigint(e, "id").toString();
          const path = argBytes(e, "path");
          s.swapRequests.set(id, { venue: venueOf(argNumber(e, "venue")), path, amountOutMin: argBigint(e, "amountOutMin") });
          break;
        }
        case "SwapRouteSet": {
          const key = argBytes32(e, "routeKey");
          if (argBool(e, "allowed")) s.routes.set(key, { venue: venueOf(argNumber(e, "venue")), path: argBytes(e, "path"), minRate: argBigint(e, "minRate") });
          else s.routes.delete(key);
          break;
        }
        case "LargeApproved": {
          const id = argBigint(e, "id").toString();
          s.large.set(id, { approvedUntil: argNumber(e, "validUntil"), executed: s.large.get(id)?.executed ?? false });
          break;
        }
        case "LargeExecuted": {
          const id = argBigint(e, "id").toString();
          s.large.set(id, { approvedUntil: s.large.get(id)?.approvedUntil ?? null, executed: true });
          break;
        }
        default:
          break;
      }
    } catch {
      // an event with an unexpected shape is skipped
    }
  }
  return s;
}

/** The vault's 24 h window: 25 one-hour buckets, this hour and the 24 before it (`AgentVault._windowTotal`). */
export function inWindow(timestamp: string, now: number): boolean {
  const hour = Math.floor(tsSeconds(timestamp) / 3600);
  return hour + 25 > Math.floor(now / 3600);
}

function windowSum(items: ReadonlyArray<{ amount: bigint; at: string }>, now: number): bigint {
  return items.filter((i) => inWindow(i.at, now)).reduce((n, i) => n + i.amount, 0n);
}

// ---------------------------------------------------------------- journal

type Entry = { m: TopicMessage; msg: JournalMessage };

function parseJournal(messages: readonly TopicMessage[]): { entries: Entry[]; invalid: number } {
  const entries: Entry[] = [];
  let invalid = 0;
  for (const m of messages) {
    const p = JournalMessageSchema.safeParse(m.json);
    if (p.success) entries.push({ m, msg: p.data });
    else invalid++;
  }
  return { entries, invalid };
}

/**
 * A threshold order's reference (recipes2 journal; the sdk's `born.reference`): the one the host
 * wrote in `born` at activation, else the first `watch` decision that set it (`data.refPrice`,
 * `data.triggerPrice`: the reference never changes once set), with that message's time and link;
 * null while none is set. Only plain decimal prices are kept.
 */
export function orderReference(entries: readonly Entry[]): AgentReference | null {
  const born = entries[0];
  if (born?.msg.type === "born" && born.msg.reference) {
    return { ...born.msg.reference, source: "born", at: tsIso(born.m.consensusTimestamp), link: rowLink(born) };
  }
  for (const e of entries) {
    if (e.msg.type !== "decision") continue;
    const price = UsdPriceSchema.safeParse(e.msg.data.refPrice);
    const triggerPrice = UsdPriceSchema.safeParse(e.msg.data.triggerPrice);
    if (price.success && triggerPrice.success) {
      return { price: price.data, triggerPrice: triggerPrice.data, source: "watch", at: tsIso(e.m.consensusTimestamp), link: rowLink(e) };
    }
  }
  return null;
}

function rowLink(e: Entry): string {
  if ((e.msg.type === "action" || e.msg.type === "refusal") && e.msg.txId) return hashscanTransactionUrl(e.msg.txId);
  return hashscanTransactionUrl(e.m.consensusTimestamp);
}

/** One row of the agent's journal; `templateId` lets a threshold order show its host's own words. */
function journalRow(e: Entry, tokens: TokenLookup, templateId = ""): JournalRow {
  const msg = e.msg;
  const row: JournalRow = {
    at: tsIso(e.m.consensusTimestamp),
    decision: agentLine(msg, templateId, tokens),
    reason: shownReason(msg),
    aiModel: decisionModel(msg),
    link: rowLink(e),
    type: msg.type,
    sequence: e.m.sequenceNumber,
  };
  if (msg.type === "refusal") {
    row.isRefusal = true;
    if (msg.test) row.isTest = true;
  }
  if (msg.type === "alert" && msg.test) row.isTest = true;
  return row;
}

// ---------------------------------------------------------------- the fleet

const LAST_ACTION_TYPES = new Set(["action", "refusal", "decision", "error"]);

export function buildFleet(input: FleetInput): FleetBuild {
  const issues: string[] = [];
  const rows: Array<{ owner: string; row: FleetAgent; detail: AgentDetail; templateId: string; ran: boolean; vaultAddress: string | null }> = [];
  const agentOwners = new Map<string, string>();

  for (const a of input.agents) {
    const vault = a.vault;
    const label = `the agent of vault ${vault.contractId ?? vault.address}`;
    if (!vault.ownerAccount) {
      issues.push(`${label}: its owner's account is not known yet`);
      continue;
    }
    const state = vaultState(vault);
    if (!state.agent) continue;
    if (!a.account || !a.journalTopic) {
      issues.push(`${label}: its account or its journal topic is not found yet`);
      continue;
    }
    agentOwners.set(a.account, vault.ownerAccount);
    const { entries, invalid } = parseJournal(a.journal);
    // `born` is always the journal's first message (hcs-messages.md); a born found later is not trusted.
    const first = a.journal[0];
    const bornEntry = first && entries[0]?.m === first ? entries[0] : undefined;
    if (!bornEntry || bornEntry.msg.type !== "born") {
      issues.push(`${label}: its journal ${a.journalTopic} does not start with a valid born message`);
      continue;
    }
    const born = bornEntry.msg;
    const cert = born.certificate.certificate;
    if (cert.agent !== state.agent.address || cert.vault !== vault.address || cert.owner !== vault.owner) {
      issues.push(`${label}: its birth certificate names another agent, vault or owner`);
      continue;
    }
    if (a.certificateOk !== true) {
      issues.push(
        a.certificateOk === false
          ? `${label}: its birth certificate is not signed by its registered host`
          : `${label}: its birth certificate is not verified yet`,
      );
      continue;
    }
    if (!a.ordersTopic) {
      issues.push(`${label}: its orders topic is not found yet`);
      continue;
    }
    if (invalid > 0) issues.push(`${label}: ${invalid} journal message(s) not in the journal format were skipped`);

    const built = buildAgent(input, a, state, entries, born, vault.ownerAccount);
    rows.push({ owner: vault.ownerAccount, row: built.row, detail: built.detail, templateId: born.template, ran: built.ran, vaultAddress: vault.address });
  }

  // The Sentinels, after the agents they watch (their rows name them).
  const watchedName = new Map(rows.map((r) => [`${r.owner}|${r.vaultAddress}`, r.row.name]));
  for (const sentinel of input.sentinels ?? []) {
    const built = buildSentinel(input, sentinel, watchedName, issues);
    if (!built) continue;
    if (sentinel.account && !agentOwners.has(sentinel.account)) agentOwners.set(sentinel.account, built.owner);
    rows.push({ owner: built.owner, row: built.row, detail: built.detail, templateId: "sentinel", ran: built.ran, vaultAddress: null });
  }

  // Names are unique per owner: keep the newest agent of a name.
  const fleets = new Map<string, FleetResponse>();
  const details = new Map<string, AgentDetail>();
  for (const { owner, row, detail } of rows) {
    const fleet = fleets.get(owner) ?? { updatedAt: input.updatedAt, source: "indexer" as const, owner, agents: [] };
    const existing = fleet.agents.findIndex((x) => x.name === row.name);
    if (existing >= 0) {
      issues.push(`owner ${owner}: two agents named ${row.name}; the newest is shown`);
      fleet.agents[existing] = row;
    } else {
      fleet.agents.push(row);
    }
    fleets.set(owner, fleet);
    details.set(`${owner}/${row.name}`, detail);
  }
  for (const fleet of fleets.values()) fleet.agents = fleet.agents.slice(-64);

  const owners: OwnersResponse = {
    updatedAt: input.updatedAt,
    source: "indexer",
    owners: [...fleets.values()].map((f) => ({ owner: f.owner, agents: f.agents.map((x) => x.name) })).sort((x, y) => x.owner.localeCompare(y.owner)),
  };

  return { fleets, details, owners, templates: buildTemplates(input, rows), agentOwners, issues };
}

function buildAgent(
  input: FleetInput,
  a: AgentInput,
  state: VaultState,
  entries: Entry[],
  born: Extract<JournalMessage, { type: "born" }>,
  owner: string,
): { row: FleetAgent; detail: AgentDetail; ran: boolean } {
  const { now, tokens } = input;
  const vault = a.vault;
  const turnSeconds = born.turnSeconds;
  const newest = entries[entries.length - 1]!;
  const lastJournalAt = tsSeconds(newest.m.consensusTimestamp);
  const turnEntries = entries.filter((e) => e.msg.type === "decision" || e.msg.type === "action" || e.msg.type === "error");
  const lastTurn = turnEntries[turnEntries.length - 1];
  const lastTurnFailed = lastTurn?.msg.type === "error";
  const refusals = entries.filter((e) => e.msg.type === "refusal");
  const unwanted = refusals.filter((e) => e.msg.type === "refusal" && !e.msg.test && now - tsSeconds(e.m.consensusTimestamp) < 86_400);

  const { hostMachine, hostVerified, host, hostExpiresAt } = hostOf(input.machines, state.agent!.host);

  // The budget.
  const topUpToken = state.topUp ? tokenIdOfAddress(state.topUp.token) : null;
  const topUpInfo = topUpToken ? tokens(topUpToken) : null;
  const aiSpent = state.topUp ? windowSum(state.topUps, now) : null;
  const budgetTokens = state.tokens.flatMap((t) => {
    const tokenId = tokenIdOfAddress(t.token);
    if (!tokenId) return [];
    const info = tokens(tokenId);
    const spent = windowSum(state.spends.filter((s) => s.token === t.token), now);
    return [
      {
        tokenId,
        symbol: info.symbol,
        spentToday: fmtAmount(spent, info.decimals),
        dailyCap: fmtAmount(t.dailyCap, info.decimals),
        maxPerOperation: fmtAmount(t.maxPerOp, info.decimals),
        allowanceLeft: vault.allowances ? fmtAmount(vault.allowances.get(tokenId) ?? 0n, info.decimals) : null,
      },
    ];
  });
  const budget =
    a.hbarTinybars === null
      ? null
      : {
          tokens: budgetTokens.slice(0, 8),
          aiSpentToday: aiSpent !== null && topUpInfo ? fmtAmount(aiSpent, topUpInfo.decimals) : null,
          topUpDailyCap: state.topUp && topUpInfo ? fmtAmount(state.topUp.dailyCap, topUpInfo.decimals) : null,
          hbarBalance: fmtAmount(a.hbarTinybars, HBAR_DECIMALS),
        };

  // The state (spec S7 § 5), with the sdk's rule shared with the panel.
  const derived = deriveAgentState({
    now,
    vault: { paused: state.paused, killed: state.killed, endsAt: state.endsAt },
    lastJournalAt,
    turnSeconds,
    lastTurnFailed,
    hbarBalanceTinybars: a.hbarTinybars,
    aiSpentToday: aiSpent,
    aiDailyCap: state.topUp?.dailyCap ?? null,
    hostExpiresAt,
    unexpectedRefusal: unwanted.length > 0,
  });

  // The host's final `stop` decision (a threshold order filled or closed, rules ended): the host
  // stopped the agent for good (fleet-host-api.md); it writes nothing more, so it is Stopped, not offline.
  const finalStop = derived.state === "stopped" ? undefined : entries.find((e) => e.msg.type === "decision" && e.msg.decision === "stop");
  if (finalStop) {
    derived.state = "stopped";
    // as for a stopped vault: the other alerts stay, but its silence is expected now
    derived.alerts = derived.alerts.filter((kind) => kind !== "silent");
  }
  const alerts: Alert[] = derived.alerts.map((kind) => alertOf(kind, { a, hostMachine, now, unwanted, tokens, lastTurn }));
  if (!hostVerified) {
    alerts.unshift(hostAlert(hostMachine));
    // A running agent on a host that is not verified is an error to check, never "running".
    if (derived.state === "running") derived.state = "error";
  }

  const stateSince = (() => {
    switch (derived.state) {
      case "stopped":
        if (finalStop) return tsIso(finalStop.m.consensusTimestamp);
        return state.killedAt ? tsIso(state.killedAt) : unixToIso(state.endsAt ?? now);
      case "paused":
        return state.pausedAt ? tsIso(state.pausedAt) : tsIso(newest.m.consensusTimestamp);
      case "offline":
        return unixToIso(Math.min(now, lastJournalAt + 2 * turnSeconds));
      case "error":
        return tsIso((lastTurnFailed && lastTurn ? lastTurn : newest).m.consensusTimestamp);
      default: {
        const since = [bornEntry(entries)?.m.consensusTimestamp, state.unpausedAt].filter((x): x is string => typeof x === "string");
        since.sort();
        return tsIso(since[since.length - 1] ?? newest.m.consensusTimestamp);
      }
    }
  })();

  const lastEntry = [...entries].reverse().find((e) => LAST_ACTION_TYPES.has(e.msg.type));
  const lastAction = lastEntry
    ? {
        text: fitText(lastEntry.msg.type === "refusal" ? refusalText(lastEntry.msg, tokens) : agentLine(lastEntry.msg, born.template, tokens), 60),
        at: tsIso(lastEntry.m.consensusTimestamp),
        link: rowLink(lastEntry),
        ...(lastEntry.msg.type === "refusal" ? { isRefusal: true, ...(lastEntry.msg.test ? { isTest: true } : {}) } : {}),
      }
    : null;

  const nextTurn =
    (derived.state === "running" || derived.state === "error") && lastTurn
      ? unixToIso(tsSeconds(lastTurn.m.consensusTimestamp) + turnSeconds)
      : derived.state === "running" || derived.state === "error"
        ? unixToIso(lastJournalAt + turnSeconds)
        : null;

  // Who paused it: the owner, or the guardian (the Sentinel) the vault had at that moment.
  const pausedBy =
    derived.state === "paused" && state.pausedBy
      ? state.pausedBy === vault.owner
        ? ("owner" as const)
        : state.pausedByGuardian
          ? ("sentinel" as const)
          : null
      : null;

  const row: FleetAgent = {
    name: born.name,
    template: fitText(templateLabel(born.template), 40),
    aiModel: born.aiModel ? fitText(aiModelLabel(born.aiModel), 40) : null,
    state: derived.state,
    stateSince,
    account: a.account!,
    vault: vault.contractId ?? vault.address,
    journalTopic: a.journalTopic!,
    ordersTopic: a.ordersTopic!,
    erc8004AgentId: born.erc8004AgentId,
    host,
    budget,
    policyHash: state.rulesHash,
    isStopped: state.killed || (state.endsAt !== null && now >= state.endsAt),
    lastAction,
    nextTurn,
    alerts: alerts.slice(0, 16),
    ...(pausedBy ? { pausedBy } : {}),
  };

  // The detail.
  const rules = rulesOf(a.orders, state.rulesHash);
  const journal = [...entries].reverse().slice(0, 20).map((e) => journalRow(e, tokens, born.template));
  const refusalRows: RefusalRow[] = [...refusals]
    .reverse()
    .slice(0, 50)
    .flatMap((e) =>
      e.msg.type === "refusal"
        ? [
            {
              at: tsIso(e.m.consensusTimestamp),
              text: refusalText(e.msg, tokens),
              link: rowLink(e),
              ...(e.msg.test ? { isTest: true } : {}),
              refusedBy: e.msg.refusedBy,
            },
          ]
        : [],
    );
  // The green light (I18): the vault decides.
  const approvals = approvalRows(state, entries, tokens, now);

  // The vault's routes are what it enforces: say so if they differ from the published rules.
  if (rules?.rules && rules.hash === state.rulesHash && !sameRoutes(rules.rules, state.routes)) {
    alerts.push({ kind: "other", text: "Its vault's swap routes differ from its published rules", ...(vault.contractId ? { link: hashscanContractUrl(vault.contractId) } : {}) });
    row.alerts = alerts.slice(0, 16);
  }

  const detail: AgentDetail = {
    ...row,
    updatedAt: input.updatedAt,
    source: "indexer",
    owner,
    rules: rules?.rules ?? null,
    rulesHash: rules?.hash ?? null,
    journal,
    refusals: refusalRows,
    approvals,
    links: {
      vault: vault.contractId ? hashscanContractUrl(vault.contractId) : null,
      identity: input.identityRegistryId && born.erc8004AgentId !== null ? hashscanContractUrl(input.identityRegistryId) : null,
      hostAdmission: host?.admissionLink ?? null,
      orders: hashscanTopicUrl(a.ordersTopic!),
      journal: hashscanTopicUrl(a.journalTopic!),
    },
    // A threshold order's reference and trigger (typed, no longer only in the born text).
    ...(born.template === "threshold-order" ? { reference: orderReference(entries) } : {}),
  };

  const ran = entries.some((e) => e.msg.type === "action" && (e.msg.op === "swap" || e.msg.op === "pay" || e.msg.op === "top-up"));
  return { row, detail, ran };
}

/**
 * The green light's rows (I18): every request the vault recorded (`LargeRequested`) or the journal
 * announced, newest first, 20 at most. The vault decides: a request the owner can still approve
 * is the latest of its action (`pendingRequestOf`), made under the current agent, at most
 * `REQUEST_TTL` old (`AgentVault.approve`); the vault's amount and token win over the journal's,
 * and a swap shows the exact route and minimum output the vault recorded (`LargeSwapRequested`).
 */
export function approvalRows(state: VaultState, entries: readonly Entry[], tokens: TokenLookup, now: number): ApprovalRow[] {
  const announced = new Map<string, Extract<JournalMessage, { type: "approval-request" }>>();
  for (const e of entries) if (e.msg.type === "approval-request") announced.set(e.msg.id, e.msg);
  const ids = [...new Set([...state.requests.keys(), ...announced.keys()])];
  const madeAt = (id: string): number => state.requests.get(id)?.requestedAt ?? (announced.get(id)?.expiresAt ?? 0) - REQUEST_TTL_SECONDS;
  ids.sort((x, y) => madeAt(y) - madeAt(x) || (BigInt(y) > BigInt(x) ? 1 : BigInt(y) < BigInt(x) ? -1 : 0));
  return ids.slice(0, 20).flatMap((id): ApprovalRow[] => {
    const req = state.requests.get(id);
    const said = announced.get(id);
    const tokenId = (req ? tokenIdOfAddress(req.token) : null) ?? said?.tokenId ?? null;
    if (!tokenId) return [];
    const info = tokens(tokenId);
    const amount = req ? req.amount : BigInt(said!.amount);
    const vaultSide = state.large.get(id);
    let status: NonNullable<ApprovalRow["status"]>;
    let expiresAt: number;
    if (vaultSide?.executed) {
      status = "executed";
      expiresAt = vaultSide.approvedUntil ?? (req ? req.requestedAt + REQUEST_TTL_SECONDS : said!.expiresAt);
    } else if (vaultSide?.approvedUntil) {
      status = vaultSide.approvedUntil > now ? "approved" : "expired";
      expiresAt = vaultSide.approvedUntil;
    } else if (req) {
      expiresAt = req.requestedAt + REQUEST_TTL_SECONDS;
      const approvable = req.agent !== null && req.agent === state.agent?.address && state.pendingOf.get(req.action) === id && now <= expiresAt;
      status = approvable && !state.killed ? "pending" : "expired";
    } else {
      // Not (yet) seen on the vault: the journal alone cannot make it approvable.
      expiresAt = said!.expiresAt;
      status = "expired";
    }
    const row: ApprovalRow = { id, amount: fmtAmount(amount, info.decimals), symbol: info.symbol, expiresAt: unixToIso(expiresAt), status, tokenId };
    const action = req ? ACTIONS_BY_INDEX[req.action] : undefined;
    if (action) row.action = action;
    const swap = action === "swap" ? state.swapRequests.get(id) : undefined;
    if (swap) {
      const tokenIn = tokenIdOfAddress(swapPathTokenIn(swap.path));
      const tokenOut = tokenIdOfAddress(swapPathTokenOut(swap.path));
      if (tokenIn && tokenOut) {
        const out = tokens(tokenOut);
        row.swap = { venue: swap.venue, path: swap.path, tokenIn, tokenOut, symbolOut: out.symbol.slice(0, 24), minimumOut: fmtAmount(swap.amountOutMin, out.decimals) };
      }
    }
    return [row];
  });
}

/** The published rules' routes are exactly the ones the vault allows now (venue, path and floor). */
export function sameRoutes(rules: VaultRules, routes: VaultState["routes"]): boolean {
  const have = new Map([...routes.values()].map((r) => [`${r.venue}|${r.path}`, r.minRate]));
  if (have.size !== rules.swapRoutes.length) return false;
  return rules.swapRoutes.every((r) => {
    const floor = have.get(`${r.venue}|${r.path.toLowerCase()}`);
    return floor !== undefined && floor === BigInt(String(r.minRate ?? 0));
  });
}

/**
 * The host and its admission: shown only while it is verified (admitted, not revoked, not
 * expired, its image still allowed). Otherwise `host` is null and the caller says why.
 */
/** The key is an admitted fleet host's, verified now. */
export function isVerifiedFleetHost(machines: readonly Machine[], address: string): boolean {
  return machines.some((m) => m.address === address && m.role === "fleet-host" && m.verified);
}

function hostOf(machines: readonly Machine[], address: string) {
  const hosts = machines.filter((m) => m.address === address && m.role === "fleet-host");
  hosts.sort((x, y) => Number(y.verified) - Number(x.verified) || y.expiresAt.localeCompare(x.expiresAt));
  const hostMachine: Machine | undefined = hosts[0];
  const hostVerified = hostMachine !== undefined && hostMachine.verified;
  const host =
    hostVerified && hostMachine.account
      ? { account: hostMachine.account, admittedAt: hostMachine.admittedAt, expiresAt: hostMachine.expiresAt, admissionLink: hostMachine.admissionLink }
      : null;
  const hostExpiresAt = hostVerified ? Math.floor(Date.parse(hostMachine.expiresAt) / 1000) : null;
  return { hostMachine, hostVerified, host, hostExpiresAt };
}

function hostAlert(hostMachine: Machine | undefined): Alert {
  return hostMachine
    ? { kind: "other", text: `Its host's admission is ${HOST_STATUS_WORDS[hostMachine.status] ?? "not valid"}`, link: hostMachine.admissionLink }
    : { kind: "other", text: "Its host is not admitted on Hedera" };
}

// ---------------------------------------------------------------- the Sentinel

/**
 * A Sentinel's row (fleet-api.md: `vault: null`, `watching`): served only when its journal starts
 * with a valid `born` of the `sentinel` template whose certificate names this key, the zero
 * address as vault, the watched vaults' owner, and is signed by the host it names (checked by the
 * indexer: `certificateOk`). It never spends: no budget but its HBAR, no rules, no approvals.
 * Its state follows its journal (silent for 2 turns: offline) and the owner's orders it obeyed
 * (`order-ack` of `pause`, `resume`, `stop`).
 */
export function acceptSentinel(sen: SentinelInput, issues: string[]) {
  const label = `the Sentinel ${sen.account ?? sen.address}`;
  if (!sen.account || !sen.journalTopic) {
    issues.push(`${label}: its account or its journal topic is not found yet`);
    return null;
  }
  const { entries, invalid } = parseJournal(sen.journal);
  const first = sen.journal[0];
  const bornEntry = first && entries[0]?.m === first ? entries[0] : undefined;
  if (!bornEntry || bornEntry.msg.type !== "born") {
    issues.push(`${label}: its journal ${sen.journalTopic} does not start with a valid born message`);
    return null;
  }
  const born = bornEntry.msg;
  const cert = born.certificate.certificate;
  if (born.template !== "sentinel" || cert.agent !== sen.address || cert.vault !== ZERO_ADDRESS) {
    issues.push(`${label}: its birth certificate is not a Sentinel's for this key`);
    return null;
  }
  if (sen.certificateOk !== true) {
    issues.push(sen.certificateOk === false ? `${label}: its birth certificate is not signed by the host it names` : `${label}: its birth certificate is not verified yet`);
    return null;
  }
  // Only the vaults of the certificate's owner (a Sentinel watches one owner's agents).
  const watched = sen.watched.filter((v) => v.owner === cert.owner && v.ownerAccount !== null);
  const owner = watched[0]?.ownerAccount ?? null;
  if (!owner) {
    issues.push(`${label}: it guards no vault of the owner its certificate names`);
    return null;
  }
  if (!sen.ordersTopic) {
    issues.push(`${label}: its orders topic is not found yet`);
    return null;
  }
  return { label, account: sen.account, journalTopic: sen.journalTopic, entries, invalid, bornEntry, born, cert, watched, owner, ordersTopic: sen.ordersTopic };
}

/**
 * The owner account of a Sentinel `buildSentinel` serves, or null: its payments are the owner's
 * (I12). Only an accepted Sentinel (journal, certificate checked, a guarded vault of the owner it
 * names, its orders topic found) is mapped.
 */
export function sentinelOwner(sen: SentinelInput): { account: string; owner: string } | null {
  const accepted = acceptSentinel(sen, []);
  return accepted ? { account: accepted.account, owner: accepted.owner } : null;
}

function buildSentinel(
  input: FleetInput,
  sen: SentinelInput,
  watchedName: ReadonlyMap<string, string>,
  issues: string[],
): { owner: string; row: FleetAgent; detail: AgentDetail; ran: boolean } | null {
  const { now, tokens } = input;
  const accepted = acceptSentinel(sen, issues);
  if (!accepted) return null;
  const { label, account, journalTopic, ordersTopic, entries, invalid, bornEntry, born, cert, watched, owner } = accepted;
  if (invalid > 0) issues.push(`${label}: ${invalid} journal message(s) not in the journal format were skipped`);

  const turnSeconds = born.turnSeconds;
  const newest = entries[entries.length - 1]!;
  const lastJournalAt = tsSeconds(newest.m.consensusTimestamp);
  const turnEntries = entries.filter((e) => e.msg.type === "decision" || e.msg.type === "action" || e.msg.type === "error");
  const lastTurn = turnEntries[turnEntries.length - 1];
  const lastTurnFailed = lastTurn?.msg.type === "error";
  const { hostMachine, hostVerified, host, hostExpiresAt } = hostOf(input.machines, born.certificate.host);

  const derived = deriveAgentState({
    now,
    vault: null,
    lastJournalAt,
    turnSeconds,
    lastTurnFailed,
    hbarBalanceTinybars: sen.hbarTinybars,
    hostExpiresAt,
    unexpectedRefusal: false,
  });
  // The owner's last order it obeyed: `stop` ends it, `pause` holds it until `resume`.
  const acks = entries.filter((e) => e.msg.type === "order-ack" && (e.msg.orderType === "stop" || e.msg.orderType === "pause" || e.msg.orderType === "resume"));
  const stoppedAt = acks.find((e) => e.msg.type === "order-ack" && e.msg.orderType === "stop");
  const lastHold = acks.filter((e) => e.msg.type === "order-ack" && e.msg.orderType !== "stop").pop();
  const pausedAck = lastHold?.msg.type === "order-ack" && lastHold.msg.orderType === "pause" ? lastHold : undefined;
  let state = derived.state;
  if (stoppedAt) state = "stopped";
  else if (pausedAck) state = "paused";

  const alerts: Alert[] = derived.alerts.map((kind) => alertOf(kind, { a: { hbarTinybars: sen.hbarTinybars }, hostMachine, now, unwanted: [], tokens, lastTurn }));
  if (!hostVerified) {
    alerts.unshift(hostAlert(hostMachine));
    if (state === "running") state = "error";
  }

  const stateSince = (() => {
    switch (state) {
      case "stopped":
        return tsIso(stoppedAt!.m.consensusTimestamp);
      case "paused":
        return tsIso(pausedAck!.m.consensusTimestamp);
      case "offline":
        return unixToIso(Math.min(now, lastJournalAt + 2 * turnSeconds));
      case "error":
        return tsIso((lastTurnFailed && lastTurn ? lastTurn : newest).m.consensusTimestamp);
      default:
        return tsIso((lastHold ?? bornEntry).m.consensusTimestamp);
    }
  })();

  const lastEntry = [...entries].reverse().find((e) => LAST_ACTION_TYPES.has(e.msg.type) || e.msg.type === "alert");
  const lastAction = lastEntry
    ? {
        text: fitText(journalLine(lastEntry.msg, tokens), 60),
        at: tsIso(lastEntry.m.consensusTimestamp),
        link: rowLink(lastEntry),
        ...(lastEntry.msg.type === "alert" && lastEntry.msg.test ? { isTest: true } : {}),
      }
    : null;

  const names = [...new Set(watched.flatMap((v) => watchedName.get(`${owner}|${v.address}`) ?? []))].sort().slice(0, 16);
  const row: FleetAgent = {
    name: born.name,
    template: fitText(templateLabel(born.template), 40),
    aiModel: null,
    state,
    stateSince,
    account: account,
    vault: null,
    journalTopic: journalTopic,
    ordersTopic: ordersTopic,
    erc8004AgentId: born.erc8004AgentId,
    host,
    budget:
      sen.hbarTinybars === null ? null : { tokens: [], aiSpentToday: null, topUpDailyCap: null, hbarBalance: fmtAmount(sen.hbarTinybars, HBAR_DECIMALS) },
    lastAction,
    nextTurn: state === "running" || state === "error" ? unixToIso(lastJournalAt + turnSeconds) : null,
    alerts: alerts.slice(0, 16),
    ...(state === "paused" ? { pausedBy: "owner" as const } : {}),
    watching: names,
  };
  const refusals: RefusalRow[] = entries.flatMap((e) =>
    e.msg.type === "refusal"
      ? [{ at: tsIso(e.m.consensusTimestamp), text: refusalText(e.msg, tokens), link: rowLink(e), ...(e.msg.test ? { isTest: true } : {}), refusedBy: e.msg.refusedBy }]
      : [],
  );
  const detail: AgentDetail = {
    ...row,
    updatedAt: input.updatedAt,
    source: "indexer",
    owner,
    rules: null,
    rulesHash: null,
    journal: [...entries].reverse().slice(0, 20).map((e) => journalRow(e, tokens)),
    refusals: refusals.reverse().slice(0, 50),
    approvals: [],
    links: {
      vault: null,
      identity: input.identityRegistryId && born.erc8004AgentId !== null ? hashscanContractUrl(input.identityRegistryId) : null,
      hostAdmission: host?.admissionLink ?? null,
      orders: hashscanTopicUrl(ordersTopic),
      journal: hashscanTopicUrl(journalTopic),
    },
  };
  // It "ran" once it paused a vault for real (not a TEST reading's).
  const ran = entries.some((e) => e.msg.type === "action" && e.msg.op === "pause");
  return { owner, row, detail, ran };
}

const HOST_STATUS_WORDS: Record<string, string> = { revoked: "revoked", expired: "expired", "image-withdrawn": "withdrawn: its image is no longer allowed" };

/** The `born` message: the journal's first (checked by `buildFleet` before it builds the agent). */
function bornEntry(entries: Entry[]): Entry | undefined {
  return entries[0]?.msg.type === "born" ? entries[0] : undefined;
}

function alertOf(
  kind: AlertKind,
  ctx: { a: Pick<AgentInput, "hbarTinybars">; hostMachine: Machine | undefined; now: number; unwanted: Entry[]; tokens: TokenLookup; lastTurn: Entry | undefined },
): Alert {
  switch (kind) {
    case "low-hbar":
      return { kind, text: ctx.a.hbarTinybars !== null ? `${textAmount(ctx.a.hbarTinybars, HBAR_DECIMALS)} HBAR left` : ALERT_TEXTS[kind] };
    case "host-expiring": {
      if (!ctx.hostMachine) return { kind, text: ALERT_TEXTS[kind] };
      const hours = Math.max(0, Math.round((Date.parse(ctx.hostMachine.expiresAt) / 1000 - ctx.now) / 3600));
      return { kind, text: `The host's admission ends in ${hours} h`, at: ctx.hostMachine.expiresAt, link: ctx.hostMachine.admissionLink };
    }
    case "refusal": {
      const last = ctx.unwanted[ctx.unwanted.length - 1];
      if (!last || last.msg.type !== "refusal") return { kind, text: ALERT_TEXTS[kind] };
      return { kind, text: refusalText(last.msg, ctx.tokens), at: tsIso(last.m.consensusTimestamp), link: rowLink(last) };
    }
    case "other": {
      const t = ctx.lastTurn;
      if (!t) return { kind, text: ALERT_TEXTS[kind] };
      return { kind, text: ALERT_TEXTS[kind], at: tsIso(t.m.consensusTimestamp), link: rowLink(t) };
    }
    default:
      return { kind, text: ALERT_TEXTS[kind] };
  }
}

/** The published rules: the newest `set-rules` whose hash is the vault's current one (else the newest), parsed. */
function rulesOf(orders: readonly TopicMessage[], vaultHash: string | null): { rules: VaultRules | null; hash: string } | null {
  const sets: Array<{ rulesJson: string; rulesHash: string }> = [];
  for (const m of orders) {
    const p = OrderMessageSchema.safeParse(m.json);
    if (p.success && p.data.type === "set-rules") sets.push({ rulesJson: p.data.rulesJson, rulesHash: p.data.rulesHash });
  }
  const chosen = [...sets].reverse().find((s) => s.rulesHash === vaultHash) ?? sets[sets.length - 1];
  if (!chosen) return null;
  let rules: VaultRules | null = null;
  try {
    rules = parseRulesJson(chosen.rulesJson);
  } catch {
    rules = null;
  }
  return { rules, hash: rulesHashOfText(chosen.rulesJson) };
}

// ---------------------------------------------------------------- templates

/** The green light (I18) is no agent's template: a soft limit in a Smart DCA+ agent's or a threshold order's rules. */
const GREEN_LIGHT = "green-light";

function hasSoftLimit(detail: AgentDetail): boolean {
  return detail.rules?.tokens.some((t) => (t.softLimit ?? 0) > 0) ?? false;
}

/**
 * The data seller in `/api/templates` (dataseller journal, request 7; panel2 journal, request 1):
 * it is a machine of its own, not a fleet agent, so it is listed from its books, once one of its
 * machines has sold once (a `revenue` line), never before. Its price is what it asks now (its
 * newest change or sale); it is live while one of its machines is verified and not stopped.
 */
export function dataSellerTemplate(agents: readonly LedgerAgent[]): DataSellerTemplateInput | null {
  const sold = agents.filter((a) => a.role === "data-seller" && a.sales > 0);
  if (sold.length === 0) return null;
  const live = sold.filter((a) => a.machineVerified && a.service !== null && !a.service.stopped);
  const shown = live[0] ?? sold[0]!;
  return { price: shown.service?.price ?? null, live: live.length > 0 };
}

export function buildTemplates(
  input: Pick<FleetInput, "gatewayRows" | "siteUrl" | "updatedAt" | "dataSeller">,
  rows: ReadonlyArray<{ owner: string; row: FleetAgent; detail: AgentDetail; templateId: string; ran: boolean }>,
): TemplatesResponse {
  const templates: Array<Template & { priceSource: "observed" | "list" | null }> = [];
  const ids = [...new Set(rows.filter((r) => r.ran).map((r) => r.templateId))].filter((id) => id !== GREEN_LIGHT);
  const groups = ids.map((id) => ({ id, mine: rows.filter((r) => r.templateId === id) }));
  // Listed when a threshold order with a soft limit ran end to end (its example is one: only what
  // really ran, spec S4 § 1); its live agent is that order. A soft-limited Smart DCA+ does not count.
  const softLimited = rows.filter((r) => r.ran && r.templateId === "threshold-order" && hasSoftLimit(r.detail));
  if (softLimited.length > 0) groups.push({ id: GREEN_LIGHT, mine: softLimited });
  for (const { id, mine } of groups) {
    const entry = TEMPLATE_CATALOG[id];
    if (!entry) continue;
    const live = mine.find((r) => r.row.state === "running") ?? mine.find((r) => r.ran);
    // The price an agent of this template last paid the gateway for one AI decision (the green
    // light pays for nothing of its own: its agents' AI decisions are their template's).
    const accounts = new Set(mine.map((r) => r.row.account));
    // Only a counted line sets it: a refused or pending settlement is no price paid.
    const paid =
      id === GREEN_LIGHT
        ? undefined
        : input.gatewayRows.find((g) => g.kind === "revenue" && g.counterparty !== null && accounts.has(g.counterparty) && (g.settlement?.status ?? "verified") === "verified");
    const pricePerAction = paid ? paid.amount : entry.listPrice;
    templates.push({
      id,
      name: fitText(templateLabel(id), 40),
      sentence: entry.sentence,
      paysFor: entry.paysFor,
      protections: entry.protections,
      pricePerAction,
      aiModel: mine.find((r) => r.row.aiModel)?.row.aiModel ?? null,
      liveAgentUrl:
        input.siteUrl && live ? `${input.siteUrl}/agents/${encodeURIComponent(live.row.name)}?owner=${encodeURIComponent(live.owner)}` : null,
      priceSource: paid ? "observed" : entry.listPrice ? "list" : null,
    });
  }
  // The data seller: its sale price, observed on its books (else the catalog's), and its page on the site.
  const seller = input.dataSeller;
  const sellerEntry = TEMPLATE_CATALOG["data-seller"];
  if (seller && sellerEntry && !templates.some((t) => t.id === "data-seller")) {
    templates.push({
      id: "data-seller",
      name: fitText(templateLabel("data-seller"), 40),
      sentence: sellerEntry.sentence,
      paysFor: sellerEntry.paysFor,
      protections: sellerEntry.protections,
      pricePerAction: seller.price ?? sellerEntry.listPrice,
      aiModel: null,
      liveAgentUrl: input.siteUrl && seller.live ? `${input.siteUrl}${DATA_SELLER_PAGE}` : null,
      priceSource: seller.price ? "observed" : sellerEntry.listPrice ? "list" : null,
    });
  }
  return { updatedAt: input.updatedAt, templates: templates.slice(0, 16) };
}
