/**
 * Realistic examples shared by the tests. The same objects appear in docs/contracts/
 * (test/docsExamples.test.ts checks that every JSON example of the docs parses).
 */

export const OWNER = "0.0.7019100";

export const ruleset = {
  version: 1,
  tokens: {
    "0.0.429274": { dailyCap: "400000", maxPerOp: "400000" },
    "0.0.5449": { dailyCap: "2000000", maxPerOp: "500000" },
  },
  topUpDailyCap: "400000",
  recipients: ["0x0000000000000000000000000000000000004b40", "0x0000000000000000000000000000000000159398"],
  guardian: null,
  endsAt: 1796947200,
};
export const RULES_HASH = "0x4de051f63ebb1a75e6e22233cf3dc59861be8d5ecf5d4d9fff59dbd78ba0192a";

export const fleetAgent = {
  name: "dca-1",
  template: "smart-dca-plus",
  aiModel: "deepseek/deepseek-v4.1-flash-1017",
  state: "running",
  stateSince: "2026-12-04T23:10:00Z",
  pausedBy: null,
  account: "0.0.7019501",
  vault: { address: "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4", contractId: "0.0.7019502" },
  journalTopic: "0.0.7019503",
  ordersTopic: "0.0.7019504",
  erc8004AgentId: "212",
  host: {
    account: "0.0.7019400",
    admitted: true,
    expiresAt: "2026-12-12T09:00:00Z",
    admissionUrl: "https://hashscan.io/testnet/transaction/0.0.7019001-1796374800-000000001",
  },
  budget: {
    tokens: [
      {
        tokenId: "0.0.5449",
        symbol: "USDC (SaucerSwap)",
        decimals: 6,
        spentToday: "500000",
        dailyCap: "2000000",
        maxPerOp: "500000",
        allowanceLeft: "13500000",
      },
      {
        tokenId: "0.0.429274",
        symbol: "USDC",
        decimals: 6,
        spentToday: "90000",
        dailyCap: "400000",
        maxPerOp: "400000",
        allowanceLeft: "2710000",
      },
    ],
    aiSpentToday: "90000",
    topUpDailyCap: "400000",
    hbarBalance: "2412000000",
  },
  policyHash: RULES_HASH,
  isStopped: false,
  lastAction: {
    text: "Bought 9.97 HBAR for 0.50 USDC on V2",
    at: "2026-12-05T08:00:12Z",
    url: "https://hashscan.io/testnet/transaction/0.0.7019501-1796457605-000000000",
  },
  nextTurn: "2026-12-05T09:00:00Z",
  alerts: [],
};

export const fleetResponse = {
  updatedAt: "2026-12-05T08:21:30Z",
  source: "indexer",
  owner: OWNER,
  agents: [fleetAgent],
};

export const journalRows = [
  {
    sequence: 18,
    at: "2026-12-05T08:00:12Z",
    kind: "action",
    text: "Bought 9.97 HBAR for 0.50 USDC on V2",
    reason: null,
    aiModel: null,
    url: "https://hashscan.io/testnet/transaction/0.0.7019501-1796457605-000000000",
    test: false,
  },
  {
    sequence: 17,
    at: "2026-12-05T08:00:05Z",
    kind: "decision",
    text: "Buy 0.50 USDC of HBAR on V2",
    reason: "Price 3.1% below its 7-day average, oracles agree within 0.4%; V2 gives 7% more HBAR than V1.",
    aiModel: "deepseek/deepseek-v4.1-flash-1017",
    url: "https://hashscan.io/testnet/topic/0.0.7019503",
    test: false,
  },
];

export const agentDetail = {
  ...fleetAgent,
  updatedAt: "2026-12-05T08:21:30Z",
  source: "indexer",
  owner: OWNER,
  rules: {
    json: ruleset,
    hash: RULES_HASH,
    onChainHash: RULES_HASH,
    matches: true,
    url: "https://hashscan.io/testnet/transaction/0.0.7019100-1796425800-000000003",
  },
  journal: journalRows,
  refusals: [
    {
      at: "2026-12-05T08:20:00Z",
      refusedBy: "vault",
      reason: "refused by vault: over daily cap",
      url: "https://hashscan.io/testnet/transaction/0.0.7019501-1796458800-000000000",
      test: true,
    },
  ],
  approvals: [],
  links: {
    vault: "https://hashscan.io/testnet/contract/0.0.7019502",
    identity: "https://hashscan.io/testnet/contract/0.0.6400000",
    hostAdmission: "https://hashscan.io/testnet/transaction/0.0.7019001-1796374800-000000001",
    ordersTopic: "https://hashscan.io/testnet/topic/0.0.7019504",
    journalTopic: "https://hashscan.io/testnet/topic/0.0.7019503",
  },
};

export const templatesResponse = {
  updatedAt: "2026-12-05T08:21:30Z",
  templates: [
    {
      id: "smart-dca-plus",
      name: "Smart DCA+",
      examplePrompt: "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day",
      paysFor: "its AI decisions, 0.015 USDC each, via x402",
      protections: ["vault caps per token", "HIP-336 allowances", "stop at any time from Claude Code"],
      pricePerAction: "15000",
      aiModel: "deepseek/deepseek-v4.1-flash-1017",
      liveAgentUrl: "https://example.org/agents/0.0.7019501",
    },
  ],
};

export const agentsJsonAgent = {
  id: "dca-1",
  template: "smart-dca-plus",
  aiModel: "deepseek/deepseek-v4.1-flash-1017",
  account: "0.0.7019501",
  vault: { address: "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4", contractId: "0.0.7019502" },
  journalTopic: "0.0.7019503",
  ordersTopic: "0.0.7019504",
  rulesHash: RULES_HASH,
  bornAt: "2026-12-04T23:10:00Z",
};

export const hcsRef = {
  topicId: "0.0.7019504",
  sequence: 5,
  txId: "0.0.7019100-1796458890-000000000",
  url: "https://hashscan.io/testnet/transaction/0.0.7019100-1796458890-000000000",
};

export const txRef = {
  txId: "0.0.7019100-1796458890-000000001",
  url: "https://hashscan.io/testnet/transaction/0.0.7019100-1796458890-000000001",
};
