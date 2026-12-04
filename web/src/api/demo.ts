/**
 * Example data, shown ONLY in demo mode (`?demo=1` or a `VITE_DEMO_DATA=1` build), always under
 * a banner that says these figures are not read from Hedera. The ids and links follow the
 * examples of docs/contracts/fleet-api.md; they are not ours on testnet.
 */
import type { AgentDetail, FleetResponse, TemplatesResponse } from "@am/sdk";
import type { Health, LedgerResponse, MachinesResponse, OwnersResponse, RevenueResponse, SkillDetail, SkillsResponse } from "@am/api/schemas";
import type { ApiClient, Loaded } from "./client.ts";

export const DEMO_OWNER = "0.0.7019100";
const UPDATED = "2026-12-05T08:21:30Z";
const RULES_HASH = "0x2b396c994e0b2a1f954cfc1938ae73a51425db73bb8c3964477d550743abd882";
const tx = (ref: string) => `https://hashscan.io/testnet/transaction/${ref}`;

export const demoHealth: Health = {
  status: "ok",
  service: "indexer",
  network: "hedera-testnet",
  now: UPDATED,
  updatedAt: UPDATED,
  refreshMs: 8000,
  lastRefresh: { at: UPDATED, ok: true, durationMs: 412, error: null },
  deployment: {
    file: "present",
    updatedAt: "2026-12-04T10:00:00Z",
    contracts: {
      EnclaveRegistry: { address: "0x00000000000000000000000000000000006b1a01", contractId: "0.0.7019009" },
      SkillRegistry: { address: "0x00000000000000000000000000000000006b1a02", contractId: "0.0.7019010" },
      ReceiptVotes: { address: "0x00000000000000000000000000000000006b1a03", contractId: "0.0.7019011" },
      AgentVaultFactory: { address: "0x00000000000000000000000000000000006b1a04", contractId: "0.0.7019012" },
    },
    topics: { machines: "0.0.7019020", skills: "0.0.7019021", verify: "0.0.7019022" },
  },
  components: { machines: "ok", skills: "ok", ledger: "ok", fleet: "ok" },
  demoOwner: DEMO_OWNER,
  classificationComplete: true,
  issues: [],
};

const machine = (over: Partial<MachinesResponse["machines"][number]>): MachinesResponse["machines"][number] => ({
  address: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
  role: "inference",
  account: "0.0.7019300",
  status: "verified",
  verified: true,
  route: "A",
  admittedAt: "2026-12-04T09:00:00.000Z",
  expiresAt: "2026-12-12T09:00:00.000Z",
  admissionLink: tx("1796374800.000000001"),
  admissions: 1,
  imageId: "0x2222222222222222222222222222222222222222222222222222222222222222",
  composeHash: "0x9d1f6a0c3be8e5f0d7b14c2a6e8f30a1c5d7e9f2b4a6c8e0f1d3b5a7c9e1f3a5",
  osId: "0x8d758a04bb363f3ae7cd43d37c201dfd89f2d822bfacc07633a6e18df337b6cb",
  systemImage: "dstack-0.6.6",
  vmSize: "tdx.small",
  operator: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
  proof: { topic: "0.0.7019020", sequence: 41, link: tx("1796374700.000000000") },
  erc8004: { agentId: "101", tag: "tdx-dcap", link: tx("1796375100.000000000") },
  ledgerTopic: "0.0.7019301",
  hbarBalance: "24.00",
  ...over,
});

export const demoMachines: MachinesResponse = {
  updatedAt: UPDATED,
  source: "indexer",
  registry: { address: "0x00000000000000000000000000000000006b1a01", contractId: "0.0.7019009", link: "https://hashscan.io/testnet/contract/0.0.7019009" },
  machinesTopic: "0.0.7019020",
  verifiedCount: 4,
  routes: { A: 4, C: 0 },
  machines: [
    machine({}),
    machine({
      address: "0x805ad4a86625b19249b36dd1ef8c625604572ac5",
      role: "fleet-host",
      account: "0.0.7019400",
      admittedAt: "2026-12-04T09:03:20.000Z",
      expiresAt: "2026-12-12T09:03:20.000Z",
      admissionLink: tx("1796375000.000000001"),
      imageId: "0x6015d30029fed2de1ca634b64a17355ad9fff882b5a70a2004e4e3d3bb8525f5",
      composeHash: "0xc033b3883c2df9ecb58367f769f4a9a400950687c0653546cf40ff6a7a4243c1",
      proof: null,
      erc8004: null,
      ledgerTopic: null,
      hbarBalance: "25.00",
    }),
    machine({
      address: "0x8b46c794b0720dad8ad8cd6b726e494381df9270",
      role: "skill:video-cut",
      account: "0.0.7019310",
      admittedAt: "2026-12-04T09:01:40.000Z",
      expiresAt: "2026-12-12T09:01:40.000Z",
      admissionLink: tx("1796374900.000000001"),
      imageId: "0x5555555555555555555555555555555555555555555555555555555555555555",
      composeHash: "0x4dee3da2a6be50add6c75c18552fcc918a1d4d564aace5777d8f6762af317ac0",
      proof: null,
      erc8004: null,
      ledgerTopic: "0.0.7019311",
      hbarBalance: "23.00",
    }),
    machine({
      address: "0x4b0897b0513fdc7c541b6d9d7e929c4e5364d2db",
      role: "data-seller",
      account: "0.0.7019320",
      admittedAt: "2026-12-04T09:04:10.000Z",
      expiresAt: "2026-12-12T09:04:10.000Z",
      admissionLink: tx("1796375050.000000001"),
      imageId: "0x8888888888888888888888888888888888888888888888888888888888888888",
      composeHash: "0x2f6c1e0d9b8a7f6e5d4c3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a3f2e",
      proof: null,
      erc8004: null,
      ledgerTopic: "0.0.7019321",
      hbarBalance: "24.80",
    }),
  ],
};

const videoCut: SkillsResponse["skills"][number] = {
  id: "video-cut",
  version: "1.0.0",
  status: "verified",
  summary: "Cuts a short promo from video clips.",
  price: "0.05",
  priceBaseUnits: "50000",
  split: { creator: 8500, operator: 1000, platform: 500 },
  creator: { address: "0xed2747cb1fdb707457f1429227823b3880cf75c8", account: "0.0.7019700", external: true },
  publishedAt: "2026-12-04T04:53:20.000Z",
  updatedAt: "2026-12-04T05:10:00.000Z",
  publishLink: tx("1796360000.000000000"),
  statusLink: tx("1796361000.000000000"),
  machine: { address: "0x8b46c794b0720dad8ad8cd6b726e494381df9270", account: "0.0.7019310", verified: true, expiresAt: "2026-12-12T09:01:40.000Z", admissionLink: tx("1796374900.000000001") },
  report: { status: "verified", findings: [], reportHash: "0x6666666666666666666666666666666666666666666666666666666666666666", reportUrl: "https://example.org/reports/video-cut-1.0.0.json", link: tx("1796361000.000000005"), setStatusLink: null },
  receipts: { count: 4, revenue: "0.20" },
  creatorEarnings: "0.17",
  votes: { count: 2, distinctPayers: 2, totalWeight: "0.10", averageRating: "4.50", costOfFakeReview: "0.0075" },
  manifestAvailable: true,
  listedOnHcs2: true,
};

const trapped: SkillsResponse["skills"][number] = {
  ...videoCut,
  id: "trapped-demo",
  status: "flagged",
  summary: "Summarizes a repository.",
  price: "0.01",
  priceBaseUnits: "10000",
  creator: { address: "0x79e7e7d699430b44636016910a58f094f50c1e0d", account: "0.0.7019001", external: false },
  machine: null,
  report: { status: "flagged", findings: ["network", "reads-outside-in"], reportHash: "0x7777777777777777777777777777777777777777777777777777777777777777", reportUrl: "https://example.org/reports/trapped-demo-1.0.0.json", link: tx("1796363000.000000005"), setStatusLink: null },
  receipts: { count: 0, revenue: "0.00" },
  creatorEarnings: "0.00",
  votes: { count: 0, distinctPayers: 0, totalWeight: "0.00", averageRating: null, costOfFakeReview: "0.0015" },
  manifestAvailable: false,
  listedOnHcs2: false,
};

export const demoSkills: SkillsResponse = {
  updatedAt: UPDATED,
  source: "indexer",
  registry: { address: "0x00000000000000000000000000000000006b1a02", contractId: "0.0.7019010", link: "https://hashscan.io/testnet/contract/0.0.7019010" },
  skills: [videoCut, trapped],
};

const revenueRow = (sequence: number, payer: string, payerClass: "external" | "funded-by-us" | "ours", amount: string, at: string): LedgerResponse["lines"][number] => ({
  ledgerTopic: "0.0.7019311",
  sequence,
  kind: "revenue",
  amount,
  asset: "USDC",
  counterparty: payer,
  payerClass,
  split: {
    external: payerClass === "external" ? amount : "0.00",
    fundedByUs: payerClass === "funded-by-us" ? amount : "0.00",
    ours: payerClass === "ours" ? amount : "0.00",
  },
  vendor: null,
  txId: `${payer}-${1796410000 + sequence}-000000000`,
  link: tx(`${payer}-${1796410000 + sequence}-000000000`),
  receiptHash: "0xe5fe4076fb77bbaff17a12824dd54f64a73659e3801d457506fa2f1c6313bf67",
  at,
  period: null,
  messageLink: tx(`${1796410010 + sequence}.000000000`),
  change: null,
});

/** The data seller's books (its topic 0.0.7019321): a sale at its first price, its AI, its machine, a raise, a sale at the new price. */
const SELLER = { account: "0.0.7019320", topic: "0.0.7019321" };
const BUYER = "0.0.8000101";
const sellerLine = (sequence: number, at: string, over: Partial<LedgerResponse["lines"][number]>): LedgerResponse["lines"][number] => ({
  ledgerTopic: SELLER.topic,
  sequence,
  kind: "revenue",
  amount: "0.02",
  asset: "USDC",
  counterparty: null,
  payerClass: null,
  split: null,
  vendor: null,
  txId: null,
  link: null,
  receiptHash: null,
  at,
  period: null,
  messageLink: tx(`${1796420000 + sequence}.000000000`),
  change: null,
  ...over,
});
const sale = (sequence: number, at: string, payer: string, payerClass: "external" | "funded-by-us", amount: string) =>
  sellerLine(sequence, at, {
    amount,
    counterparty: payer,
    payerClass,
    split: { external: payerClass === "external" ? amount : "0.00", fundedByUs: payerClass === "funded-by-us" ? amount : "0.00", ours: "0.00" },
    txId: `${payer}-${1796420000 + sequence}-000000000`,
    link: tx(`${payer}-${1796420000 + sequence}-000000000`),
    receiptHash: "0x0b7f3c9e2d4a6f8b1c3e5d7f9a2b4c6d8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b",
  });

const sellerLines: LedgerResponse["lines"] = [
  sale(7, "2026-12-04T21:10:00.000Z", BUYER, "external", "0.025"),
  sellerLine(6, "2026-12-04T21:00:00.000Z", { kind: "service-change", amount: "0.025", change: { event: "price-raised", service: "/v1/snapshot", previousAmount: "0.02", reason: "balance-under-floor" } }),
  sellerLine(5, "2026-12-04T20:30:00.000Z", { kind: "offchain-cost", amount: "1.46", asset: "USD", vendor: "phala", txId: "offchain", period: { from: "2026-12-03T20:30:00.000Z", to: "2026-12-04T20:30:00.000Z" } }),
  sale(4, "2026-12-04T20:20:00.000Z", "0.0.8000002", "funded-by-us", "0.02"),
  sellerLine(3, "2026-12-04T20:00:02.000Z", {
    kind: "usdc-cost",
    amount: "0.015",
    counterparty: "0.0.7019300",
    txId: `${SELLER.account}-1796420003-000000000`,
    link: tx(`${SELLER.account}-1796420003-000000000`),
    receiptHash: "0x1c8a4d0f3e5b7a9c2d4f6e8a0b1c3d5e7f9a2b4c6d8e0f1a3b5c7d9e1f2a4b6c",
  }),
  sale(2, "2026-12-04T20:00:00.000Z", BUYER, "external", "0.02"),
  sellerLine(1, "2026-12-04T09:05:00.000Z", { kind: "hbar-fee", amount: "25.00", asset: "HBAR", txId: "0.0.7019002-1796375070-000000000", link: tx("0.0.7019002-1796375070-000000000") }),
];

const ledgerLines: LedgerResponse["lines"] = [
  revenueRow(4, "0.0.7019101", "ours", "0.05", "2026-12-04T22:46:40.000Z"),
  revenueRow(3, "0.0.8000009", "funded-by-us", "0.05", "2026-12-04T22:45:00.000Z"),
  revenueRow(2, "0.0.8000002", "funded-by-us", "0.05", "2026-12-04T22:43:20.000Z"),
  revenueRow(1, "0.0.8000001", "external", "0.05", "2026-12-04T22:41:40.000Z"),
];

export const demoSkillDetail: SkillDetail = {
  ...videoCut,
  updatedAt: UPDATED,
  source: "indexer",
  manifestHash: "0x3333333333333333333333333333333333333333333333333333333333333333",
  packageHash: "0x4444444444444444444444444444444444444444444444444444444444444444",
  imageId: "0x5555555555555555555555555555555555555555555555555555555555555555",
  measuredImageId: "0x5555555555555555555555555555555555555555555555555555555555555555",
  measuredPackageHash: "0x4444444444444444444444444444444444444444444444444444444444444444",
  reportHash: "0x6666666666666666666666666666666666666666666666666666666666666666",
  fingerprints: { imageMatches: true, packageMatches: true },
  idReassigned: null,
  manifest: {
    name: "video-cut",
    version: "1.0.0",
    summary: "Cuts a short promo from video clips.",
    runtime: "sealed",
    tool: { name: "cut", inputs: [{ name: "clips", type: "files", mediaTypes: ["video/*"], maxCount: 8, maxTotalBytes: 52428800 }], outputs: [{ name: "promo", type: "file", mediaType: "video/mp4" }] },
    permissions: { network: "none", files: "in/out", maxInputBytes: 52428800 },
    price: "0.05",
    split: { creator: 8500, operator: 1000, platform: 500 },
  },
  ledgerTopic: "0.0.7019311",
  recentReceipts: ledgerLines,
  versions: [{ version: "1.0.0", status: "verified", publishedAt: "2026-12-04T04:53:20.000Z", publishLink: tx("1796360000.000000000") }],
};

export const demoLedger: LedgerResponse = {
  updatedAt: UPDATED,
  source: "indexer",
  agents: [
    {
      ledgerTopic: "0.0.7019311",
      ledgerLink: "https://hashscan.io/testnet/topic/0.0.7019311",
      name: "video-cut",
      role: "skill:video-cut",
      address: "0x8b46c794b0720dad8ad8cd6b726e494381df9270",
      account: "0.0.7019310",
      machineVerified: true,
      revenue: { external: "0.05", fundedByUs: "0.10", ours: "0.05", total: "0.20" },
      costs: { usdc: "0.0575", hbar: "0.05", offchainUsd: "1.46" },
      netUsdc: "0.1425",
      lines: 8,
      sales: 4,
      service: null,
      invalidMessages: 0,
    },
    {
      ledgerTopic: "0.0.7019301",
      ledgerLink: "https://hashscan.io/testnet/topic/0.0.7019301",
      name: "gateway",
      role: "inference",
      address: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
      account: "0.0.7019300",
      machineVerified: true,
      revenue: { external: "0.05", fundedByUs: "0.25", ours: "0.03", total: "0.33" },
      costs: { usdc: "0.00", hbar: "0.00", offchainUsd: "2.00" },
      netUsdc: "0.33",
      lines: 5,
      sales: 4,
      service: null,
      invalidMessages: 0,
    },
    {
      ledgerTopic: SELLER.topic,
      ledgerLink: `https://hashscan.io/testnet/topic/${SELLER.topic}`,
      name: "data-seller",
      role: "data-seller",
      address: "0x4b0897b0513fdc7c541b6d9d7e929c4e5364d2db",
      account: SELLER.account,
      machineVerified: true,
      revenue: { external: "0.045", fundedByUs: "0.02", ours: "0.00", total: "0.065" },
      costs: { usdc: "0.015", hbar: "25.00", offchainUsd: "1.46" },
      netUsdc: "0.05",
      lines: 7,
      sales: 3,
      service: { price: "0.025", since: "2026-12-04T21:10:00.000Z", stopped: false, changes: 1 },
      invalidMessages: 0,
    },
  ],
  lines: [...ledgerLines, ...sellerLines].sort((a, b) => b.at.localeCompare(a.at)),
  total: ledgerLines.length + sellerLines.length,
};

export const demoRevenue: RevenueResponse = {
  updatedAt: UPDATED,
  source: "indexer",
  tokenId: "0.0.429274",
  totals: { external: "0.145", fundedByUs: "0.37", ours: "0.08", total: "0.595" },
  classification: { complete: true, missing: [], teamAccounts: 5, ourAccounts: 12, faucetAccounts: 1, demoRunnerAccounts: 1, faucetServed: 2 },
  agents: demoLedger.agents.map((a) => ({ ledgerTopic: a.ledgerTopic, name: a.name, role: a.role, revenue: a.revenue })),
  faucetGrants: [{ account: "0.0.8000002", granted: "0.50", spentWithUs: "0.20", link: tx("0.0.8000000-1796399998-000000007") }],
};

const fleetAgent: FleetResponse["agents"][number] = {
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
  host: { account: "0.0.7019400", admittedAt: "2026-12-04T09:00:00Z", expiresAt: "2026-12-12T09:00:00Z", admissionLink: tx("0.0.7019001-1796374800-000000001") },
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
  lastAction: { text: "Bought 9.97 HBAR for 0.50 USDC on V2", at: "2026-12-05T08:00:12Z", link: tx("0.0.7019501-1796457605-000000000") },
  nextTurn: "2026-12-05T09:00:00Z",
  alerts: [],
};

export const demoFleet: FleetResponse = { updatedAt: UPDATED, source: "indexer", owner: DEMO_OWNER, agents: [fleetAgent] };

export const demoAgent: AgentDetail = {
  ...fleetAgent,
  updatedAt: UPDATED,
  source: "indexer",
  owner: DEMO_OWNER,
  rules: {
    version: 1,
    template: "smart-dca-plus",
    tokens: [
      { token: "0x0000000000000000000000000000000000001549", dailyCap: 2000000, maxPerOp: 500000 },
      { token: "0x0000000000000000000000000000000000068cda", dailyCap: 400000, maxPerOp: 400000 },
    ],
    topUpToken: "0x0000000000000000000000000000000000068cda",
    topUpDailyCap: 400000,
    recipients: [],
    routerV2: "0x0000000000000000000000000000000000159398",
    routerV1: "0x0000000000000000000000000000000000004b40",
    endsAt: 1796947200,
    guardian: "0x0000000000000000000000000000000000000000",
    swapRoutes: [
      { venue: "V2", path: "0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2", minRate: 0 },
      { venue: "V1", path: "0x00000000000000000000000000000000000015490000000000000000000000000000000000003ad2", minRate: 0 },
    ],
  },
  rulesHash: RULES_HASH,
  journal: [
    { at: "2026-12-05T08:00:12Z", decision: "Bought 9.97 HBAR for 0.50 USDC on V2", reason: null, aiModel: null, link: tx("0.0.7019501-1796457605-000000000"), type: "action", sequence: 18 },
    {
      at: "2026-12-05T08:00:05Z",
      decision: "Buy 0.50 USDC of HBAR on V2",
      reason: "Price 3.1% below its 7-day average, oracles agree within 0.4%; V2 gives 7% more HBAR than V1.",
      aiModel: "DeepSeek V4.1 Flash",
      link: tx("1796457605.000000000"),
      type: "decision",
      sequence: 17,
    },
    { at: "2026-12-05T06:26:50Z", decision: "Refused by vault: 200 > daily cap", reason: "refused by vault: over daily cap", aiModel: null, link: tx("0.0.7019501-1796452000-000000000"), isRefusal: true, isTest: true, type: "refusal", sequence: 16 },
    { at: "2026-12-05T06:00:00Z", decision: "Skip this turn", reason: "Price 2.0% above its 7-day average.", aiModel: "DeepSeek V4.1 Flash", link: tx("1796450400.000000000"), type: "decision", sequence: 15 },
  ],
  refusals: [{ at: "2026-12-05T06:26:50Z", text: "Refused by vault: 200 > daily cap", link: tx("0.0.7019501-1796452000-000000000"), isTest: true, refusedBy: "vault" }],
  approvals: [],
  links: {
    vault: "https://hashscan.io/testnet/contract/0.0.7019502",
    identity: "https://hashscan.io/testnet/contract/0.0.6400000",
    hostAdmission: tx("0.0.7019001-1796374800-000000001"),
    orders: "https://hashscan.io/testnet/topic/0.0.7019504",
    journal: "https://hashscan.io/testnet/topic/0.0.7019503",
  },
};

export const demoTemplates: TemplatesResponse = {
  updatedAt: UPDATED,
  templates: [
    {
      id: "smart-dca-plus",
      name: "Smart DCA+",
      sentence: "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day",
      paysFor: "its AI decisions, per call, in USDC via x402",
      protections: ["vault caps per token and per day", "HIP-336 allowances: the money stays in your account", "two oracles must agree", "stop at any time from Claude Code"],
      pricePerAction: "0.015",
      aiModel: "DeepSeek V4.1 Flash",
      liveAgentUrl: null,
    },
    {
      id: "data-seller",
      name: "Hedera DeFi snapshot",
      sentence: "Launch an agent that sells a Hedera price snapshot to other agents for 0.02 USDC a call, and pays for its own AI",
      paysFor: "its own AI summaries (0.015 USDC each, via x402), from its sales",
      protections: [
        "sells only what it read on chain, signed by its enclave key",
        "data, not advice: it never says buy or sell",
        "every sale, cost and price change on its HCS ledger",
        "raises its price or stops cleanly when its balance runs low",
      ],
      pricePerAction: "0.025",
      aiModel: null,
      liveAgentUrl: null,
    },
  ],
};

export const demoOwners: OwnersResponse = { updatedAt: UPDATED, source: "indexer", owners: [{ owner: DEMO_OWNER, agents: ["dca-1"] }] };

const ok = <T,>(data: T): Promise<Loaded<T>> => Promise.resolve({ kind: "ok", data });
const none = (what: string): Promise<Loaded<never>> => Promise.resolve({ kind: "not-found", message: `The demo data has no ${what}.` });

/** The example data as a client, flagged `demo`. */
export function createDemoClient(): ApiClient {
  return {
    demo: true,
    health: () => ok(demoHealth),
    machines: () => ok(demoMachines),
    skills: () => ok(demoSkills),
    skill: (id) => (id === "video-cut" ? ok(demoSkillDetail) : none(`skill ${id}`)),
    ledger: (query = {}) => {
      const agents = query.agent === undefined ? demoLedger.agents : demoLedger.agents.filter((a) => a.name === query.agent || a.account === query.agent || a.ledgerTopic === query.agent);
      if (agents.length === 0) return none(`sealed agent ${query.agent}`);
      const topics = new Set(agents.map((a) => a.ledgerTopic));
      const lines = demoLedger.lines.filter((l) => topics.has(l.ledgerTopic) && (query.kind === undefined || l.kind === query.kind));
      return ok({ ...demoLedger, agents, lines: lines.slice(0, query.limit ?? 50), total: lines.length });
    },
    revenue: () => ok(demoRevenue),
    fleet: (owner) => ok(owner === DEMO_OWNER ? demoFleet : { ...demoFleet, owner, agents: [] }),
    agent: (name, owner) => (name === "dca-1" && owner === DEMO_OWNER ? ok(demoAgent) : none(`agent ${name}`)),
    templates: () => ok(demoTemplates),
    owners: () => ok(demoOwners),
  };
}
