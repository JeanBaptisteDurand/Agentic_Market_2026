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
  recipients: ["0x0000000000000000000000000000000000004b40", "0x0000000000000000000000000000000000159398"],
  routerV2: "0x0000000000000000000000000000000000159398",
  routerV1: "0x0000000000000000000000000000000000004b40",
  endsAt: 1796947200,
  guardian: "0x0000000000000000000000000000000000000000",
};

/** Its canonical text and keccak256: the bytes `policyOf()` hashes (docs/contracts/hcs-messages.md). */
export const RULES_TEXT =
  '{"endsAt":1796947200,"guardian":"0x0000000000000000000000000000000000000000","recipients":["0x0000000000000000000000000000000000004b40","0x0000000000000000000000000000000000159398"],"routerV1":"0x0000000000000000000000000000000000004b40","routerV2":"0x0000000000000000000000000000000000159398","template":"smart-dca-plus","tokens":[{"dailyCap":2000000,"maxPerOp":500000,"token":"0x0000000000000000000000000000000000001549"},{"dailyCap":400000,"maxPerOp":400000,"token":"0x0000000000000000000000000000000000068cda"}],"topUpDailyCap":400000,"topUpToken":"0x0000000000000000000000000000000000068cda","version":1}';
export const RULES_HASH = "0x84dbe720533a2bbeb14259414747f32023ed52fa10201837d07c0e7729ad809c";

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
