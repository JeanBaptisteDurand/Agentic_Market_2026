/**
 * Realistic examples shared by the tests. The same objects appear in docs/contracts/
 * (test/docsExamples.test.ts checks that every JSON example of the docs parses).
 */

export const OWNER = "0.0.7019100";

/** The demo rules (spec S6 § 2) in the shape of contracts/script/vault-rules.example.json. */
export const ruleset = {
  version: 1,
  template: "smart-dca-plus",
  tokens: [
    { token: "0x0000000000000000000000000000000000001549", dailyCap: 2000000, maxPerOp: 500000 },
    { token: "0x0000000000000000000000000000000000068cda", dailyCap: 400000, maxPerOp: 400000 },
  ],
  topUpToken: "0x0000000000000000000000000000000000068cda",
  topUpDailyCap: 400000,
  // Pay recipients only (Smart DCA+ pays nobody through `pay`): a router there would revert.
  recipients: [],
  routerV2: "0x0000000000000000000000000000000000159398",
  routerV1: "0x0000000000000000000000000000000000004b40",
  endsAt: 1796947200,
  guardian: "0x0000000000000000000000000000000000000000",
  // SaucerSwap USDC 0.0.5449 -> WHBAR 0.0.15058: the V2 pool at 0.3 % (0x000bb8) and the V1 pair.
  swapRoutes: [
    { venue: "V2", path: "0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2", minRate: 0 },
    { venue: "V1", path: "0x00000000000000000000000000000000000015490000000000000000000000000000000000003ad2", minRate: 0 },
  ],
};

/** Its canonical text and keccak256: the bytes `policyOf()` hashes (docs/contracts/hcs-messages.md). */
export const RULES_TEXT =
  '{"endsAt":1796947200,"guardian":"0x0000000000000000000000000000000000000000","recipients":[],"routerV1":"0x0000000000000000000000000000000000004b40","routerV2":"0x0000000000000000000000000000000000159398","swapRoutes":[{"minRate":0,"path":"0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2","venue":"V2"},{"minRate":0,"path":"0x00000000000000000000000000000000000015490000000000000000000000000000000000003ad2","venue":"V1"}],"template":"smart-dca-plus","tokens":[{"dailyCap":2000000,"maxPerOp":500000,"token":"0x0000000000000000000000000000000000001549"},{"dailyCap":400000,"maxPerOp":400000,"token":"0x0000000000000000000000000000000000068cda"}],"topUpDailyCap":400000,"topUpToken":"0x0000000000000000000000000000000000068cda","version":1}';
export const RULES_HASH = "0x2b396c994e0b2a1f954cfc1938ae73a51425db73bb8c3964477d550743abd882";

export const fleetAgent = {
  name: "dca-1",
  template: "Smart DCA+",
  aiModel: "DeepSeek V4.1 Flash",
  state: "running",
  stateSince: "2026-12-04T23:10:00Z",
  account: "0.0.7019501",
  vault: "0.0.7019502",
  journalTopic: "0.0.7019503",
  ordersTopic: "0.0.7019504",
  erc8004AgentId: "212",
  host: {
    account: "0.0.7019400",
    admittedAt: "2026-12-04T09:00:00Z",
    expiresAt: "2026-12-12T09:00:00Z",
    admissionLink: "https://hashscan.io/testnet/transaction/0.0.7019001-1796374800-000000001",
  },
  budget: {
    tokens: [
      { tokenId: "0.0.5449", symbol: "USDC", spentToday: "0.50", dailyCap: "2.00", maxPerOperation: "0.50", allowanceLeft: "13.50" },
      { tokenId: "0.0.429274", symbol: "USDC", spentToday: "0.09", dailyCap: "0.40", maxPerOperation: "0.40", allowanceLeft: "2.71" },
    ],
    aiSpentToday: "0.09",
    topUpDailyCap: "0.40",
    hbarBalance: "24.12",
  },
  policyHash: RULES_HASH,
  isStopped: false,
  lastAction: {
    text: "Bought 9.97 HBAR for 0.50 USDC on V2",
    at: "2026-12-05T08:00:12Z",
    link: "https://hashscan.io/testnet/transaction/0.0.7019501-1796457605-000000000",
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
    at: "2026-12-05T08:00:12Z",
    decision: "Bought 9.97 HBAR for 0.50 USDC on V2",
    reason: null,
    aiModel: null,
    link: "https://hashscan.io/testnet/transaction/0.0.7019501-1796457605-000000000",
    type: "action",
    sequence: 18,
  },
  {
    at: "2026-12-05T08:00:05Z",
    decision: "Buy 0.50 USDC of HBAR on V2",
    reason: "Price 3.1% below its 7-day average, oracles agree within 0.4%; V2 gives 7% more HBAR than V1.",
    aiModel: "DeepSeek V4.1 Flash",
    link: "https://hashscan.io/testnet/topic/0.0.7019503",
    type: "decision",
    sequence: 17,
  },
];

export const agentDetail = {
  ...fleetAgent,
  updatedAt: "2026-12-05T08:21:30Z",
  source: "indexer",
  owner: OWNER,
  rules: ruleset,
  rulesHash: RULES_HASH,
  journal: journalRows,
  refusals: [
    {
      at: "2026-12-05T08:20:00Z",
      text: "Refused by vault: 200 > daily cap",
      link: "https://hashscan.io/testnet/transaction/0.0.7019501-1796458800-000000000",
      isTest: true,
      refusedBy: "vault",
    },
  ],
  approvals: [],
  links: {
    vault: "https://hashscan.io/testnet/contract/0.0.7019502",
    identity: "https://hashscan.io/testnet/contract/0.0.6400000",
    hostAdmission: "https://hashscan.io/testnet/transaction/0.0.7019001-1796374800-000000001",
    orders: "https://hashscan.io/testnet/topic/0.0.7019504",
    journal: "https://hashscan.io/testnet/topic/0.0.7019503",
  },
};

export const templatesResponse = {
  updatedAt: "2026-12-05T08:21:30Z",
  templates: [
    {
      id: "smart-dca-plus",
      name: "Smart DCA+",
      sentence: "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day",
      paysFor: "its AI decisions, 0.015 USDC each, via x402",
      protections: ["vault caps per token", "HIP-336 allowances", "stop at any time from Claude Code"],
      pricePerAction: "0.015",
      aiModel: "DeepSeek V4.1 Flash",
      liveAgentUrl: "https://example.org/agents/dca-1",
    },
  ],
};

export const agentsJsonAgent = {
  id: "dca-1",
  template: "Smart DCA+",
  templateId: "smart-dca-plus",
  aiModel: "DeepSeek V4.1 Flash",
  account: "0.0.7019501",
  vault: "0.0.7019502",
  vaultAddress: "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4",
  journalTopic: "0.0.7019503",
  ordersTopic: "0.0.7019504",
  rulesHash: RULES_HASH,
  bornAt: "2026-12-04T23:10:00Z",
};

export const HCS_LINK = "https://hashscan.io/testnet/transaction/0.0.7019100-1796458890-000000000";
export const VAULT_LINK = "https://hashscan.io/testnet/transaction/0.0.7019100-1796458890-000000001";
