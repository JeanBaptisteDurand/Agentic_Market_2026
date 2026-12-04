// Test data shaped like the contracts the pane reads: `fleet_list` (spec S7
// § 8.1), `GET /api/fleet` and `GET /api/agents/:id` (spec S4 § 2.1), and the
// mirror node's REST answers. Accounts, topics and links are made up.

export const NOW = Date.parse('2026-12-05T10:00:00.000Z')
export const OWNER = '0.0.5005'
export const DEMO_OWNER = '0.0.7007'
export const API = 'https://domain-not-chosen.invalid'
export const MIRROR = 'https://testnet.mirrornode.hedera.com'
export const SERVER = 'plugin:sealcell:sealcell'

const minutes = (count: number): string => new Date(NOW + count * 60_000).toISOString()

export const TX = 'https://hashscan.io/testnet/transaction/0.0.88-1764928800-000000001'

type Agent = { [key: string]: unknown }

/** One agent of `GET /api/fleet`, as the indexer would send it. */
export function apiAgent(name: string, state: string, more: Agent = {}): Agent {
  return {
    name,
    template: 'Smart DCA+',
    aiModel: 'DeepSeek V4.1 Flash',
    state,
    stateSince: minutes(-120),
    account: '0.0.6001',
    vault: '0.0.6002',
    journalTopic: '0.0.6003',
    ordersTopic: '0.0.6004',
    erc8004AgentId: '17',
    host: {
      account: '0.0.4004',
      admittedAt: minutes(-60 * 24),
      expiresAt: minutes(60 * 24 * 6),
      admissionLink: 'https://hashscan.io/testnet/transaction/0.0.4004-1764800000-000000002',
    },
    budget: {
      tokens: [
        { tokenId: '0.0.5449', symbol: 'USDC', spentToday: 0, dailyCap: 2, maxPerOperation: 0.5, allowanceLeft: 14 },
      ],
      aiSpentToday: 0.09,
      topUpDailyCap: 0.4,
      hbarBalance: 21.5,
    },
    lastAction: { text: 'bought 4.12 HBAR for 0.30 USDC', at: minutes(-3), link: TX },
    nextTurn: minutes(12),
    alerts: [],
    ...more,
  }
}

const spent = (amount: number): Agent => ({
  budget: {
    tokens: [
      { tokenId: '0.0.5449', symbol: 'USDC', spentToday: amount, dailyCap: 2, maxPerOperation: 0.5, allowanceLeft: 14 - amount },
    ],
    aiSpentToday: 0.09,
    topUpDailyCap: 0.4,
    hbarBalance: 21.5,
  },
})

/** Three online agents, 0.42 USDC spent today, one to check: the band of the spec. */
export const THREE = [
  apiAgent('dca-1', 'running', spent(0.3)),
  apiAgent('dca-2', 'offline', {
    ...spent(0.12),
    lastAction: { text: 'bought 1.20 HBAR for 0.12 USDC', at: minutes(-180), link: TX },
    alerts: [{ kind: 'silent', text: 'no news for 2 turns' }],
  }),
  apiAgent('sentinel-1', 'running', {
    template: 'Sentinel',
    budget: null,
    watching: ['dca-1', 'dca-2'],
    lastAction: { text: 'checked 2 vaults: fine', at: minutes(-1), link: TX },
  }),
]

/** One agent in each state a fleet can hold (the 7th, No agent, is an empty fleet). */
export const SEVEN = [
  apiAgent('dca-run', 'running', spent(0.2)),
  apiAgent('dca-pause', 'paused', { pausedBy: 'sentinel' }),
  apiAgent('dca-stop', 'stopped', {
    budget: {
      tokens: [{ tokenId: '0.0.5449', symbol: 'USDC', spentToday: 0, dailyCap: 2, maxPerOperation: 0.5, allowanceLeft: 0 }],
      aiSpentToday: 0,
      topUpDailyCap: 0.4,
      hbarBalance: 3,
    },
  }),
  apiAgent('dca-error', 'error', { alerts: [{ kind: 'low-hbar', text: '3.10 HBAR left' }] }),
  apiAgent('dca-off', 'offline'),
  apiAgent('dca-new', 'starting', { lastAction: null }),
]

export const LAUNCH = {
  draftId: 'draft-9',
  step: 3,
  stepLabel: 'allowances set',
  stepLinks: [TX, TX, 'https://hashscan.io/testnet/transaction/0.0.5005-1764928900-000000003'],
}

export function fleet(owner: string, agents: Agent[]): Agent {
  return { updatedAt: minutes(-0.15), source: 'indexer', owner, agents }
}

/** `fleet_list`: the public fields of `agents.json`, from the API agents. */
export function fleetList(agents: Agent[], launches: Agent[] = []): Agent {
  return {
    owner: OWNER,
    agents: agents.map(agent => ({
      id: agent.name,
      template: agent.template,
      aiModel: agent.aiModel,
      account: agent.account,
      vault: agent.vault,
      journalTopic: agent.journalTopic,
      ordersTopic: agent.ordersTopic,
      rulesHash: `0x${'ab'.repeat(32)}`,
      bornAt: minutes(-60 * 24),
    })),
    launches,
  }
}

export const fleetUrl = (owner: string): string => `${API}/api/fleet?owner=${owner}`
export const agentUrl = (name: string, owner = OWNER): string => `${API}/api/agents/${name}?owner=${owner}`
export const TEMPLATES_URL = `${API}/api/templates`

export const TEMPLATES = {
  templates: [
    { name: 'Smart DCA+', sentence: "Buy HBAR every hour when it's cheaper than usual, max 2 USDC a day, for a week." },
  ],
}

export function detail(name: string, more: Agent = {}): Agent {
  return {
    name,
    rules: { tokens: { '0.0.5449': { dailyCap: 2, maxPerOperation: 0.5 } }, endsAt: minutes(60 * 24 * 7) },
    rulesHash: `0x${'cd'.repeat(32)}`,
    policyHash: `0x${'cd'.repeat(32)}`,
    journal: [
      {
        at: minutes(-3),
        decision: 'bought 4.12 HBAR for 0.30 USDC',
        reason: 'Price 4% under its 7-day average; size kept under the per-trade max.',
        aiModel: 'DeepSeek V4.1 Flash',
        link: TX,
      },
      { at: minutes(-30), decision: 'Refused by vault: 200 > daily cap', reason: '', aiModel: '', link: TX, isRefusal: true, isTest: true },
    ],
    refusals: [{ at: minutes(-30), text: 'Refused by vault: 200 > daily cap', link: TX, isTest: true }],
    approvals: [],
    links: {
      vault: 'https://hashscan.io/testnet/contract/0.0.6002',
      identity: 'https://hashscan.io/testnet/contract/0x8004A818BFB912233c491871b3d84c89A494BD9e',
      hostAdmission: 'https://hashscan.io/testnet/transaction/0.0.4004-1764800000-000000002',
      orders: 'https://hashscan.io/testnet/topic/0.0.6004',
    },
    ...more,
  }
}

// --- the mirror node ---------------------------------------------------------

const seconds = (iso: string): string => `${Math.floor(Date.parse(iso) / 1000)}.000000001`
const base64 = (text: string): string => btoa(text)

/** `GET /api/v1/topics/<id>/messages`, newest first. */
export function topicMessages(messages: { at: string; json: unknown }[]): Agent {
  return {
    messages: messages.map((message, index) => ({
      consensus_timestamp: seconds(message.at),
      sequence_number: messages.length - index,
      message: base64(JSON.stringify(message.json)),
      payer_account_id: '0.0.6001',
    })),
    links: { next: null },
  }
}

export const account = (hbar: number): Agent => ({ account: '0.0.6001', balance: { balance: Math.round(hbar * 1e8), tokens: [] } })

export const journalUrl = (topic: string): string => `${MIRROR}/api/v1/topics/${topic}/messages?order=desc&limit=20`
export const ordersUrl = (topic: string): string => `${MIRROR}/api/v1/topics/${topic}/messages?order=desc&limit=10`
export const accountUrl = (id: string): string => `${MIRROR}/api/v1/accounts/${id}`

export { minutes }

// --- the features added after the first panel (PR #28 to #31) -----------------
// Written as the indexer writes them (docs/contracts/fleet-api.md): amounts are
// decimal strings, `aiModel` is null for an agent without AI.

/** A threshold order (template `threshold-order`, no AI): one swap of 1.00 USDC, then it stops. */
export function orderAgent(name: string, state: string, more: Agent = {}): Agent {
  return apiAgent(name, state, {
    template: 'Threshold order',
    aiModel: null,
    budget: {
      tokens: [
        { tokenId: '0.0.5449', symbol: 'USDC', spentToday: '0.00', dailyCap: '1.00', maxPerOperation: '1.00', allowanceLeft: '1.00' },
      ],
      aiSpentToday: '0.00',
      topUpDailyCap: '0.00',
      hbarBalance: '24.50',
    },
    lastAction: { text: 'Watch', at: minutes(-2), link: 'https://hashscan.io/testnet/topic/0.0.6003' },
    nextTurn: minutes(28),
    ...more,
  })
}

const orderBudget = (spent: string, left: string | null): Agent => ({
  budget: {
    tokens: [{ tokenId: '0.0.5449', symbol: 'USDC', spentToday: spent, dailyCap: '1.00', maxPerOperation: '1.00', allowanceLeft: left }],
    aiSpentToday: '0.00',
    topUpDailyCap: '0.00',
    hbarBalance: '24.10',
  },
})

/** Watching; filled once and closed by the host's final `stop` (its vault not killed); ended at its date. */
export const ORDERS = [
  orderAgent('order-watch', 'running'),
  orderAgent('order-filled', 'stopped', {
    ...orderBudget('1.00', '0.00'),
    stateSince: minutes(-5),
    isStopped: false,
    lastAction: { text: 'Stop', at: minutes(-5), link: 'https://hashscan.io/testnet/topic/0.0.6003' },
    nextTurn: null,
  }),
  orderAgent('order-ended', 'stopped', {
    ...orderBudget('0.00', '1.00'),
    stateSince: minutes(-60),
    isStopped: true,
    lastAction: { text: 'Watch', at: minutes(-90), link: 'https://hashscan.io/testnet/topic/0.0.6003' },
    nextTurn: null,
  }),
]

/** A green-light request for one swap, as `GET /api/agents/<name>` lists it (fleet-api.md, ApprovalRowSchema). */
export function swapRequest(more: Agent = {}): Agent {
  return {
    id: '3',
    amount: '1.5',
    symbol: 'USDC',
    expiresAt: minutes(40),
    status: 'pending',
    tokenId: '0.0.5449',
    action: 'swap',
    swap: {
      venue: 'V2',
      path: '0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2',
      tokenIn: '0.0.5449',
      tokenOut: '0.0.15058',
      symbolOut: 'WHBAR',
      minimumOut: '29',
    },
    ...more,
  }
}

/** The swap line of `swapRequest()`, as the panel must show it. */
export const SWAP_LINE = 'one swap of 1.50 USDC: 0.0.5449 → 0.0.15058 on SaucerSwap V2, at least 29 WHBAR out'

/** `GET /api/templates` as the indexer builds it (services/api TEMPLATE_CATALOG), the green light only when listed. */
export function apiTemplates(ids: readonly string[]): Agent {
  const all: { [id: string]: Agent } = {
    'smart-dca-plus': { id: 'smart-dca-plus', name: 'Smart DCA+', sentence: "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day" },
    sentinel: { id: 'sentinel', name: 'Sentinel', sentence: 'Watch my agents and pause any of them if the oracles disagree or it spends too fast' },
    'data-seller': {
      id: 'data-seller',
      name: 'Hedera DeFi snapshot',
      sentence: 'Launch an agent that sells a Hedera price snapshot to other agents for 0.02 USDC a call, and pays for its own AI',
    },
    'threshold-order': { id: 'threshold-order', name: 'Threshold order', sentence: 'Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday' },
    'green-light': {
      id: 'green-light',
      name: 'Green light',
      sentence: 'Buy 1.5 USDC of HBAR if it drops 1 % below now, until Sunday. Above 1 USDC, ask me first.',
    },
  }
  return {
    updatedAt: minutes(-0.1),
    templates: ids.map(id => ({
      paysFor: 'only the swap it makes, once',
      protections: ['two oracles must agree'],
      pricePerAction: null,
      aiModel: null,
      liveAgentUrl: null,
      ...all[id],
    })),
  }
}
