// The state contract of the `sealcell` module: the data the "Online agents"
// pane draws from, and the values it keeps in `$.state`.
//
// Self-contained on purpose (no import): `claude plugin validate` refuses a
// contract that reaches outside its file.
//
// Field names mirror the specs exactly where they are given:
// - `GET /api/fleet` and `GET /api/agents/:id`: spec S4 § 2.1;
// - `fleet_list`: spec S7 § 8.1;
// - the 7 states: spec S7 § 5.
// Sub-fields the specs describe only in words are proposals of this lane
// (listed in docs/ai/journal/2026-12-03-panel.md, "Decisions to check").

/** One agent's state: the 7 states of spec S7 § 5, less "No agent", which is the fleet's. */
export type AgentState = 'starting' | 'running' | 'paused' | 'stopped' | 'error' | 'offline'

/** `budget`, per token (S4 § 2.1): the day's spend, the day's cap, the per-operation max, the allowance left. */
export type FleetTokenBudget = {
  /** The HTS token, `0.0.x` (SaucerSwap USDC `0.0.5449`, Circle USDC `0.0.429274`). */
  tokenId: string
  /** As the API gave it (may be empty): drawn through `tokenUnit` with `tokenId`. */
  symbol: string
  spentToday: number
  dailyCap: number
  maxPerOperation: number
  /** What is left of the HIP-336 allowance the owner gave the vault; null when the indexer could not read it. */
  allowanceLeft: number | null
}

/** `budget` (S4 § 2.1). Amounts are token units (0.5 is half a USDC), not base units. */
export type FleetBudget = {
  /** The trading token first. */
  tokens: FleetTokenBudget[]
  /** Circle USDC the agent spent on its own AI decisions today (`topUp`). */
  aiSpentToday: number
  /** The `topUp` sub-cap per 24 h. */
  topUpDailyCap: number
  /** HBAR on the agent's account. */
  hbarBalance: number
}

/** `host` (S4 § 2.1): the host's account, its admission, its expiry, the admission's HashScan link. */
export type FleetHost = {
  account: string
  admittedAt: string
  expiresAt: string
  admissionLink: string
}

/** `lastAction` (S4 § 2.1): the text (60 characters at most), the time, the HashScan link. */
export type FleetLastAction = {
  text: string
  at: string
  link: string
  /** Proposed: the action was a refusal by the vault. */
  isRefusal?: boolean
  /** Proposed: the demo refusal (`fleet_test_vault`), marked "test". */
  isTest?: boolean
}

/**
 * `alerts[]` (S4 § 2.1): under 5 HBAR, AI budget spent, host admission expiring in
 * under 24 h, no news for 2 turns, an unwanted refusal; `other` for a kind this
 * version does not know.
 */
export type FleetAlertKind = 'low-hbar' | 'ai-budget-spent' | 'host-expiring' | 'silent' | 'refusal' | 'other'

export type FleetAlert = {
  kind: FleetAlertKind
  text: string
  at?: string
  link?: string
  /** A refusal the owner asked for (the demo): it is not "to check". */
  isTest?: boolean
}

/** One agent of `GET /api/fleet` (S4 § 2.1). */
export type FleetAgent = {
  name: string
  template: string
  aiModel: string
  state: AgentState
  stateSince: string
  account: string
  vault: string
  journalTopic: string
  ordersTopic: string
  erc8004AgentId: string
  host: FleetHost | null
  budget: FleetBudget | null
  policyHash?: string
  isStopped?: boolean
  lastAction: FleetLastAction | null
  nextTurn: string | null
  alerts: FleetAlert[]
  /** Proposed: who paused it (S7 § 5: the owner, or the Sentinel). */
  pausedBy?: 'owner' | 'sentinel'
  /** Proposed: the agents a Sentinel watches ("Sentinel · watching dca-1"). */
  watching?: string[]
}

/** `GET /api/fleet?owner=<0.0.x>` (S4 § 2.1). */
export type FleetResponse = {
  updatedAt: string
  source: string
  owner: string
  agents: FleetAgent[]
}

/** One agent of `fleet_list` (S7 § 8.1): the public fields of `agents.json`. */
export type FleetListAgent = {
  id: string
  template: string
  aiModel: string
  account: string
  vault: string
  journalTopic: string
  ordersTopic: string
  rulesHash: string
  bornAt: string
}

/** A launch in progress (S7 § 8.1). */
export type FleetLaunch = {
  draftId: string
  /** 1 to 7 (spec S6 § 4). */
  step: number
  stepLabel: string
  /** Proposed name: the HashScan link of each step done, in order. */
  stepLinks: string[]
}

/** What `fleet_list` returns (S7 § 8.1): public data only, never a key. */
export type FleetList = {
  owner: string
  agents: FleetListAgent[]
  launches: FleetLaunch[]
}

/** The draft `fleet_plan` returns (S7 § 7). Proposed fields; only `draftId` is required. */
export type FleetDraft = {
  draftId: string
  /** One line ready to show; when absent, the pane builds it from the fields below. */
  summary: string
  template: string
  maxPerOperation: number | null
  dailyCap: number | null
  days: number | null
  /** Total budget: SaucerSwap USDC, Circle USDC for the AI, HBAR for the agent's fees. */
  budgetUsdc: number | null
  budgetAiUsdc: number | null
  budgetHbar: number | null
  /** The AI model the agent will buy its decisions from (the host's), null for an agent without AI, absent when not said. */
  aiModel?: string | null
}

/** One line of the HCS journal in `GET /api/agents/:id` (S4 § 2.1). */
export type AgentJournalLine = {
  at: string
  decision: string
  /** Filtered by the host, 200 characters at most (S1 § 5). */
  reason: string
  /** The AI model that decided, for "AI decision (DeepSeek V4.1 Flash)". */
  aiModel: string
  link: string
  isRefusal?: boolean
  isTest?: boolean
}

export type AgentRefusal = {
  at: string
  text: string
  link: string
  isTest?: boolean
}

/** The one swap a green-light request is for, as the vault recorded it (`LargeSwapRequested`). */
export type AgentApprovalSwap = {
  venue: 'V2' | 'V1'
  /** `0.0.x` of the token in and of the token out. */
  tokenIn: string
  tokenOut: string
  /** The output token's symbol (`WHBAR`). */
  symbolOut: string
  /** The least output the swap accepts (`amountOutMin`), a decimal in `tokenOut` units, as served. */
  minimumOut: string
}

/** Where a green-light request stands, as the indexer read it on the vault (fleet-api.md). */
export type AgentApprovalStatus = 'pending' | 'approved' | 'executed' | 'expired'

/** A green-light request (P2, S6 § 2 quinquies). */
export type AgentApproval = {
  id: string
  amount: number
  /** As the API gave it (may be empty): drawn through `tokenUnit` with `tokenId`. */
  symbol: string
  /** The HTS token of the amount (optional in the API: older rows lack it). */
  tokenId?: string
  expiresAt: string
  /** Absent in older rows: read as pending until `expiresAt`. */
  status?: AgentApprovalStatus
  /** What the request is for (optional in the API: older rows lack it). */
  action?: 'pay' | 'top-up' | 'swap'
  /** For a swap: the exact route and minimum output the approval binds. */
  swap?: AgentApprovalSwap
}

export type AgentLinks = {
  vault: string
  identity: string
  hostAdmission: string
  orders: string
}

/** `GET /api/agents/:id` (S4 § 2.1). */
export type AgentDetail = {
  name: string
  /** The rules JSON published as `set-rules` on `orders-<agent>`. */
  rules: { [key: string]: unknown } | null
  rulesHash: string
  policyHash?: string
  journal: AgentJournalLine[]
  refusals: AgentRefusal[]
  approvals: AgentApproval[]
  links: AgentLinks
  /** A threshold order's reference (`GET /api/agents/:id`, `reference`): USD prices as decimal text, and its HashScan link. */
  reference?: AgentReference
}

/** The price at a threshold order's start and the price at or under which it buys. */
export type AgentReference = {
  price: string
  triggerPrice: string
  /** Where the host wrote it: in `born` at activation, or in its first `watch` line. */
  source: 'born' | 'watch'
  link: string
}

/** One agent template that really runs (`GET /api/templates`). */
export type AgentTemplate = {
  name: string
  /** The sentence to type in the chat. */
  sentence: string
  /** The template id (`smart-dca-plus`, `data-seller`), when the API gave a plain one. */
  id?: string
}

/** Where the pane's numbers come from (S7 § 1, rule 5). */
export type DataSource = 'indexer' | 'mirror node'

/** One fleet as the mod read it. */
export type FleetView = {
  owner: string
  source: DataSource
  updatedAt: string
  agents: FleetAgent[]
}

/** Everything the pane draws, refreshed by the mod (every 15 s while the pane is visible). */
export type FleetSnapshot = {
  /** `$.clock.now()` when it was read. */
  fetchedAt: number
  /** Whether `fleet_list` answered through the module's MCP server. */
  hasMcp: boolean
  /** The owner's own fleet; null while no owner account is known. */
  own: FleetView | null
  launches: FleetLaunch[]
  /** Spectator mode (S7 § 4.6): the demo fleet, read-only, when the owner has no agent. */
  demo: FleetView | null
  templates: AgentTemplate[]
  /** What went wrong on the last read, in one line. */
  error: string | null
}

/** The pane's own state: what is selected and open. */
export type PaneUi = {
  view: 'list' | 'detail'
  /** The selected agent's name: its buttons show under its row. */
  selected: string | null
  /** The Stopped group is folded until opened. */
  isStoppedOpen: boolean
  /** The stop question under a row (S7 § 6): its checkbox, unchecked by default. */
  confirmStop: { agent: string; zeroAllowances: boolean } | null
  /** The last order's progress or result, one line ("Pausing…", "HCS ✓ · vault ✓"). */
  notice: { text: string; links: string[]; isError: boolean } | null
}

/** The detail of one agent (S7 § 4.3), read when it opens and every 15 s while open. */
export type DetailView = {
  agent: string
  fetchedAt: number
  source: DataSource
  detail: AgentDetail | null
  error: string | null
}

declare module 'claude-code' {
  interface PluginState {
    sealcell: {
      fleet: Shaped<FleetSnapshot | null>
      ui: Shaped<PaneUi>
      draft: Shaped<FleetDraft | null>
      detail: Shaped<DetailView | null>
    }
  }
}
