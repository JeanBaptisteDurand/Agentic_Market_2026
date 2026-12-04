/**
 * The online agents (spec S4 § 2.1, spec S7 § 5): `GET /api/fleet`, `GET /api/agents/<name>`
 * and `GET /api/templates`, in the exact formats of docs/contracts/fleet-api.md.
 *
 * Everything comes from public data on the mirror node:
 * - the vault's state from its own events (the constructor emits every rule: `TokenLimitSet`,
 *   `TopUpSet`, `EndsAtSet`, `GuardianSet`, `RulesHashSet`; then `PausedBy`, `Unpaused`,
 *   `Killed`, `AgentRegistered`, and each spend: `Paid`, `ToppedUp`, `Swapped`). The 24 h
 *   window is the contract's: 25 one-hour buckets, this hour and the 24 before it;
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
  templateLabel,
  type AgentDetail,
  type Alert,
  type AlertKind,
  type ApprovalRow,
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
import { argAddress, argBigint, argBytes32, argNumber, type ChainEvent } from "../events.ts";
import { HBAR_DECIMALS, fitText, fmtAmount, textAmount, tokenIdOfAddress, unixToIso } from "../format.ts";
import { decisionModel, journalLine, refusalText, shownReason, type TokenLookup } from "../journalText.ts";
import type { LedgerRow, Machine, OwnersResponse } from "../schemas.ts";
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

export type FleetInput = {
  now: number;
  updatedAt: string;
  agents: readonly AgentInput[];
  machines: readonly Machine[];
  tokens: TokenLookup;
  /** The ERC-8004 identity registry's `0.0.x` id (for its link); null if unknown. */
  identityRegistryId: string | null;
  siteUrl: string | null;
  /** The gateway's ledger rows (the price agents paid for their AI decisions). */
  gatewayRows: readonly LedgerRow[];
};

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
};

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
          s.pausedAt = e.timestamp;
          break;
        case "Unpaused":
          s.paused = false;
          s.pausedBy = null;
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

function rowLink(e: Entry): string {
  if ((e.msg.type === "action" || e.msg.type === "refusal") && e.msg.txId) return hashscanTransactionUrl(e.msg.txId);
  return hashscanTransactionUrl(e.m.consensusTimestamp);
}

function journalRow(e: Entry, tokens: TokenLookup): JournalRow {
  const msg = e.msg;
  const row: JournalRow = {
    at: tsIso(e.m.consensusTimestamp),
    decision: journalLine(msg, tokens),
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
  const rows: Array<{ owner: string; row: FleetAgent; detail: AgentDetail; templateId: string; ran: boolean }> = [];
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
    rows.push({ owner: vault.ownerAccount, row: built.row, detail: built.detail, templateId: born.template, ran: built.ran });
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

  // The host and its admission: shown only while it is verified (admitted, not revoked, not
  // expired, its image still allowed). Otherwise `host` is null and an alert says why.
  const hosts = input.machines.filter((m) => m.address === state.agent!.host && m.role === "fleet-host");
  hosts.sort((x, y) => Number(y.verified) - Number(x.verified) || y.expiresAt.localeCompare(x.expiresAt));
  const hostMachine = hosts[0];
  const hostVerified = hostMachine !== undefined && hostMachine.verified;
  const host =
    hostVerified && hostMachine.account
      ? { account: hostMachine.account, admittedAt: hostMachine.admittedAt, expiresAt: hostMachine.expiresAt, admissionLink: hostMachine.admissionLink }
      : null;
  const hostExpiresAt = hostVerified ? Math.floor(Date.parse(hostMachine.expiresAt) / 1000) : null;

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

  const alerts: Alert[] = derived.alerts.map((kind) => alertOf(kind, { a, hostMachine, now, unwanted, tokens, lastTurn }));
  if (!hostVerified) {
    alerts.unshift(
      hostMachine
        ? { kind: "other", text: `Its host's admission is ${HOST_STATUS_WORDS[hostMachine.status] ?? "not valid"}`, link: hostMachine.admissionLink }
        : { kind: "other", text: "Its host is not admitted on Hedera" },
    );
    // A running agent on a host that is not verified is an error to check, never "running".
    if (derived.state === "running") derived.state = "error";
  }

  const stateSince = (() => {
    switch (derived.state) {
      case "stopped":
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
        text: fitText(lastEntry.msg.type === "refusal" ? refusalText(lastEntry.msg, tokens) : journalLine(lastEntry.msg, tokens), 60),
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

  const pausedBy =
    derived.state === "paused" && state.pausedBy
      ? state.pausedBy === vault.owner
        ? ("owner" as const)
        : state.guardian && state.pausedBy === state.guardian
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
  const journal = [...entries].reverse().slice(0, 20).map((e) => journalRow(e, tokens));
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
  // The green light (I18): the vault decides. A request the owner can still approve is the latest of its
  // action (`pendingRequestOf`), from the current agent, at most `REQUEST_TTL` old (`AgentVault.approve`).
  const approvals: ApprovalRow[] = entries
    .flatMap((e) => (e.msg.type === "approval-request" ? [e.msg] : []))
    .reverse()
    .slice(0, 20)
    .map((r) => {
      const req = state.requests.get(r.id);
      const tokenId = (req ? tokenIdOfAddress(req.token) : null) ?? r.tokenId;
      const info = tokens(tokenId);
      const amount = req ? req.amount : BigInt(r.amount);
      const vaultSide = state.large.get(r.id);
      let status: NonNullable<ApprovalRow["status"]>;
      let expiresAt: number;
      if (vaultSide?.executed) {
        status = "executed";
        expiresAt = vaultSide.approvedUntil ?? r.expiresAt;
      } else if (vaultSide?.approvedUntil) {
        status = vaultSide.approvedUntil > now ? "approved" : "expired";
        expiresAt = vaultSide.approvedUntil;
      } else if (req) {
        expiresAt = req.requestedAt + REQUEST_TTL_SECONDS;
        const approvable = req.agent !== null && req.agent === state.agent?.address && state.pendingOf.get(req.action) === r.id && now <= expiresAt;
        status = approvable && !state.killed ? "pending" : "expired";
      } else {
        // Not (yet) seen on the vault: the journal alone cannot make it approvable.
        expiresAt = r.expiresAt;
        status = "expired";
      }
      return { id: r.id, amount: fmtAmount(amount, info.decimals), symbol: info.symbol, expiresAt: unixToIso(expiresAt), status, tokenId };
    });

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
  };

  const ran = entries.some((e) => e.msg.type === "action" && (e.msg.op === "swap" || e.msg.op === "pay" || e.msg.op === "top-up"));
  return { row, detail, ran };
}

const HOST_STATUS_WORDS: Record<string, string> = { revoked: "revoked", expired: "expired", "image-withdrawn": "withdrawn: its image is no longer allowed" };

/** The `born` message: the journal's first (checked by `buildFleet` before it builds the agent). */
function bornEntry(entries: Entry[]): Entry | undefined {
  return entries[0]?.msg.type === "born" ? entries[0] : undefined;
}

function alertOf(
  kind: AlertKind,
  ctx: { a: AgentInput; hostMachine: Machine | undefined; now: number; unwanted: Entry[]; tokens: TokenLookup; lastTurn: Entry | undefined },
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

function buildTemplates(
  input: FleetInput,
  rows: ReadonlyArray<{ owner: string; row: FleetAgent; templateId: string; ran: boolean }>,
): TemplatesResponse {
  const templates: Array<Template & { priceSource: "observed" | "list" | null }> = [];
  const ids = [...new Set(rows.filter((r) => r.ran).map((r) => r.templateId))];
  for (const id of ids) {
    const entry = TEMPLATE_CATALOG[id];
    if (!entry) continue;
    const mine = rows.filter((r) => r.templateId === id);
    const live = mine.find((r) => r.row.state === "running") ?? mine.find((r) => r.ran);
    // The price an agent of this template last paid the gateway for one AI decision.
    const accounts = new Set(mine.map((r) => r.row.account));
    const paid = input.gatewayRows.find((g) => g.kind === "revenue" && g.counterparty !== null && accounts.has(g.counterparty));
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
  return { updatedAt: input.updatedAt, templates: templates.slice(0, 16) };
}
