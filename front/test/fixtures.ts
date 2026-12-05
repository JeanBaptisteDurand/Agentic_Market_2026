// Des réponses de l'indexeur à la forme réelle (services/api/src/schemas.ts, FleetResponseSchema de @am/sdk), sur le
// modèle de ce qui tourne sur Hedera testnet depuis le 5/12 (README, « Live on Hedera testnet ») et des mondes de test
// de l'indexeur (services/api/test/world.ts). Les champs que le front ne lit pas sont gardés : il doit les ignorer.
const tx = (ref: string) => `https://hashscan.io/testnet/transaction/${ref}`;
export const NOW = Date.parse("2026-12-05T12:00:00.000Z");
const iso = (minutesFromNow: number) => new Date(NOW + minutesFromNow * 60_000).toISOString();

const machine = (over: Record<string, unknown>) => ({
  address: "0x1111111111111111111111111111111111111111",
  role: "inference",
  account: "0.0.11735960",
  status: "verified",
  verified: true,
  route: "C",
  admittedAt: iso(-600),
  expiresAt: iso(8 * 24 * 60 - 600),
  admissionLink: tx("1796430000.000000001"),
  admissions: 1,
  imageId: `0x${"22".repeat(32)}`,
  composeHash: null,
  osId: null,
  systemImage: "dstack-0.6.6",
  vmSize: "tdx.small",
  operator: null,
  proof: { topic: "0.0.11735627", sequence: 3, link: tx("1796430001.000000000") },
  erc8004: { agentId: "278", tag: "tdx-dcap-verifier", link: tx("1796430002.000000000") },
  ledgerTopic: "0.0.11735961",
  hbarBalance: "24.00",
  publicUrl: null,
  ...over,
});

export const machines = {
  updatedAt: iso(-1),
  source: "indexer",
  registry: { address: "0x0000000000000000000000000000000000b31231", contractId: "0.0.11735601", link: "https://hashscan.io/testnet/contract/0.0.11735601" },
  machinesTopic: "0.0.11735627",
  verifiedCount: 5,
  routes: { A: 0, C: 6 },
  machines: [
    // une admission plus ancienne du vendeur de données, expirée : elle reste dans la liste, en bas
    machine({ address: "0x9999999999999999999999999999999999999999", role: "data-seller", account: "0.0.11700000", status: "expired", verified: false, admittedAt: iso(-20_000), expiresAt: iso(-8_000), ledgerTopic: null, erc8004: null }),
    machine({}),
    machine({ address: "0x2222222222222222222222222222222222222222", role: "fleet-host", account: "0.0.11735970", admittedAt: iso(-300), ledgerTopic: null, erc8004: { agentId: "311", tag: "tdx-dcap-verifier", link: tx("1796430003.000000000") } }),
    machine({ address: "0x3333333333333333333333333333333333333333", role: "data-seller", account: "0.0.11738163", admittedAt: iso(-200), ledgerTopic: "0.0.11738165", publicUrl: "https://seller.example.org" }),
    machine({ address: "0x4444444444444444444444444444444444444444", role: "skill:video-cut", account: "0.0.11735980", admittedAt: iso(-500), ledgerTopic: "0.0.11735981" }),
    machine({ address: "0x5555555555555555555555555555555555555555", role: "skill:trapped-demo", account: "0.0.11735990", admittedAt: iso(-550), ledgerTopic: "0.0.11735991" }),
  ],
};

const skill = (over: Record<string, unknown>) => ({
  id: "video-cut",
  version: "1.0.0",
  status: "verified",
  summary: "Cuts a short promo from video clips.",
  price: "0.05",
  priceBaseUnits: "50000",
  split: { creator: 8500, operator: 1000, platform: 500 },
  creator: { address: "0xed2747cb1fdb707457f1429227823b3880cf75c8", account: "0.0.11735545", external: false },
  publishedAt: iso(-900),
  updatedAt: iso(-880),
  publishLink: tx("0.0.11735545-1796431837-138278914"),
  statusLink: tx("0.0.11735543-1796431858-974722463"),
  machine: { address: "0x4444444444444444444444444444444444444444", account: "0.0.11735980", verified: true, expiresAt: iso(10_000), admissionLink: tx("1796430004.000000001") },
  report: null,
  receipts: { count: 1, revenue: "0.05" },
  creatorEarnings: "0.02975",
  votes: { count: 0, distinctPayers: 0, totalWeight: "0", averageRating: null, costOfFakeReview: "0.0075" },
  manifestAvailable: true,
  listedOnHcs2: true,
  ...over,
});

export const skills = {
  updatedAt: iso(-1),
  source: "indexer",
  registry: { address: "0x0000000000000000000000000000000000b31232", contractId: "0.0.11735602", link: "https://hashscan.io/testnet/contract/0.0.11735602" },
  skills: [
    skill({ id: "trapped-demo", status: "flagged", summary: "Summarizes a repository.", price: "0.01", machine: { address: "0x5555555555555555555555555555555555555555", account: "0.0.11735990", verified: true, expiresAt: iso(10_000), admissionLink: tx("1796430005.000000001") } }),
    skill({}),
    skill({ id: "old-cut", status: "rejected", machine: null }),
  ],
};

const line = (over: Record<string, unknown>) => ({
  ledgerTopic: "0.0.11738165",
  sequence: 1,
  kind: "revenue",
  amount: "0.02",
  asset: "USDC",
  counterparty: "0.0.7162784",
  payerClass: "ours",
  split: { external: "0.00", fundedByUs: "0.00", ours: "0.02" },
  vendor: null,
  txId: "0.0.7162784-1796437232-748028386",
  link: tx("0.0.7162784-1796437232-748028386"),
  receiptHash: null,
  at: iso(-30),
  period: null,
  messageLink: tx("1796437240.000000000"),
  change: null,
  kept: null,
  settlement: { status: "verified", reason: null },
  ...over,
});

const books = (over: Record<string, unknown>) => ({
  ledgerTopic: "0.0.11738165",
  ledgerLink: "https://hashscan.io/testnet/topic/0.0.11738165",
  name: "data-seller",
  role: "data-seller",
  address: "0x3333333333333333333333333333333333333333",
  account: "0.0.11738163",
  machineVerified: true,
  revenue: { external: null, fundedByUs: "0.00", ours: "0.04", total: "0.04" },
  costs: { usdc: "0.015", hbar: "0.00", offchainUsd: "0.00" },
  netUsdc: "0.025",
  lines: 3,
  sales: 2,
  service: null,
  invalidMessages: 0,
  ...over,
});

/** Du plus récent au plus ancien, comme l'indexeur. */
export const ledger = {
  updatedAt: iso(-1),
  source: "indexer",
  agents: [
    books({ service: { price: "0.025", since: iso(-20), stopped: false, changes: 1 } }),
    books({ ledgerTopic: "0.0.11735981", ledgerLink: "https://hashscan.io/testnet/topic/0.0.11735981", name: "video-cut", role: "skill:video-cut", address: "0x4444444444444444444444444444444444444444", account: "0.0.11735980" }),
    books({ ledgerTopic: "0.0.11735961", ledgerLink: "https://hashscan.io/testnet/topic/0.0.11735961", name: "gateway", role: "inference", address: "0x1111111111111111111111111111111111111111", account: "0.0.11735960" }),
  ],
  lines: [
    // une vente pas encore réglée (pending) et une refusée : ni l'une ni l'autre n'est un reçu
    line({ sequence: 9, at: iso(-2), txId: "0.0.7162784-1796440000-000000001", link: tx("0.0.7162784-1796440000-000000001"), settlement: { status: "pending", reason: null } }),
    line({ sequence: 8, at: iso(-3), txId: "0.0.7162784-1796440000-000000002", link: tx("0.0.7162784-1796440000-000000002"), settlement: { status: "refused", reason: "not credited" } }),
    // un coût déclaré hors chaîne : pas de transaction
    line({ sequence: 7, kind: "offchain-cost", asset: "USD", amount: "1.46", txId: "offchain", link: null, at: iso(-5), settlement: null, payerClass: null, split: null, counterparty: null }),
    line({ sequence: 6, kind: "usdc-cost", amount: "0.015", at: iso(-10), txId: "0.0.7162784-1796437413-789088384", link: tx("0.0.7162784-1796437413-789088384"), settlement: null, payerClass: null, split: null }),
    line({ ledgerTopic: "0.0.11735961", sequence: 2, kind: "revenue", amount: "0.015", at: iso(-10), txId: "0.0.11738163-1796437413-789088384", link: tx("0.0.11738163-1796437413-789088384") }),
    line({ ledgerTopic: "0.0.11735981", sequence: 1, amount: "0.05", at: iso(-60), txId: "0.0.7162784-1796432504-263550500", link: tx("0.0.7162784-1796432504-263550500") }),
    // d'un indexeur plus ancien : pas de champ settlement
    line({ sequence: 1, at: iso(-90), settlement: undefined }),
  ],
  total: 7,
};

export const health = {
  status: "ok",
  service: "indexer",
  network: "hedera-testnet",
  now: iso(0),
  updatedAt: iso(-1),
  refreshMs: 15_000,
  lastRefresh: { at: iso(-1), ok: true, durationMs: 840, error: null },
  deployment: {
    file: "present",
    updatedAt: iso(-1_000),
    contracts: { EnclaveRegistry: { address: "0x0000000000000000000000000000000000b31231", contractId: "0.0.11735601" } },
    topics: { machines: "0.0.11735627", skills: "0.0.11735628", verify: "0.0.11735629" },
  },
  components: { machines: "ok", skills: "ok", ledger: "ok", fleet: "ok" },
  demoOwner: "0.0.11735548",
  classificationComplete: true,
  issues: [],
};

export const fleet = {
  updatedAt: iso(-1),
  source: "indexer",
  owner: "0.0.11735548",
  agents: [
    {
      name: "dca-5",
      template: "Smart DCA+",
      aiModel: "DeepSeek V4.1 Flash",
      state: "running",
      stateSince: iso(-400),
      account: "0.0.11738301",
      vault: "0.0.11738299",
      journalTopic: "0.0.11738304",
      ordersTopic: "0.0.11738305",
      erc8004AgentId: "313",
      host: { account: "0.0.11735970", admittedAt: iso(-300), expiresAt: iso(10_000), admissionLink: tx("1796430003.000000001") },
      budget: null,
      policyHash: null,
      isStopped: false,
      lastAction: { text: "Buy 0.23 USDC of HBAR on V2", at: iso(-45), link: tx("0.0.7314364-1796444696-038586850") },
      nextTurn: iso(15),
      alerts: [],
    },
    {
      name: "dca-1",
      template: "Smart DCA+",
      aiModel: null,
      state: "stopped",
      stateSince: iso(-500),
      account: "0.0.11736001",
      vault: "0.0.11736000",
      journalTopic: "0.0.11736002",
      ordersTopic: "0.0.11736003",
      erc8004AgentId: null,
      host: { account: "0.0.11735970", admittedAt: iso(-300), expiresAt: iso(10_000), admissionLink: null },
      budget: null,
      lastAction: { text: "Stopped by its owner", at: iso(-500), link: null },
      nextTurn: null,
      alerts: [],
    },
  ],
};
