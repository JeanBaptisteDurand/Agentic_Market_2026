// Données d'exemple, montrées SEULEMENT avec ?demo=1 (gardé pour l'onglet, comme l'explorateur), toujours sous la
// mention « Example data » : ce ne sont pas des lectures de Hedera. Elles ont la forme exacte des réponses de
// l'indexeur (test/schemas.test.ts les passe aux vrais schémas) et passent par les mêmes lectures (src/data/indexer.ts) et conversions (src/data/live.ts) que les vraies.
// Les comptes, sujets et liens sont inventés, sur le modèle des exemples de docs/contracts/fleet-api.md.
const tx = (ref: string) => `https://hashscan.io/testnet/transaction/${ref}`;
const AT = "2026-12-05T10:00:00.000Z";
const minus = (min: number) => new Date(Date.parse(AT) - min * 60_000).toISOString();
const plus = (days: number) => new Date(Date.parse(AT) + days * 86_400_000).toISOString();

export const EXAMPLE_OWNER = "0.0.7019100";

const machine = (role: string, n: number, over: Record<string, unknown> = {}) => ({
  address: `0x1f9840a85d5af5bf1d1762f925bdaddc4201f9${String(n).padStart(2, "0")}`,
  role,
  account: `0.0.70193${String(n).padStart(2, "0")}`,
  status: "verified",
  verified: true,
  route: "C",
  admittedAt: minus(600 - n),
  expiresAt: plus(7),
  admissionLink: tx(`1796374${String(800 + n)}.000000001`),
  admissions: 1,
  imageId: `0x${"5e".repeat(32)}`,
  composeHash: null,
  osId: null,
  systemImage: "dstack-0.6.6",
  vmSize: "tdx.small",
  operator: null,
  proof: { topic: "0.0.7019020", sequence: n, link: tx(`1796374${String(900 + n)}.000000000`) },
  hbarBalance: "20.00",
  ledgerTopic: role === "fleet-host" ? null : `0.0.70194${String(n).padStart(2, "0")}`,
  erc8004: null,
  publicUrl: role === "data-seller" ? "https://data-seller.example.org" : null,
  ...over,
});

export const exampleMachines = {
  updatedAt: AT,
  source: "indexer",
  registry: { address: "0x00000000000000000000000000000000006b1a01", contractId: "0.0.7019009", link: "https://hashscan.io/testnet/contract/0.0.7019009" },
  machinesTopic: "0.0.7019020",
  verifiedCount: 5,
  routes: { A: 0, C: 5 },
  machines: [
    machine("inference", 1),
    machine("fleet-host", 2),
    machine("data-seller", 3),
    machine("skill:video-cut", 4),
    machine("skill:trapped-demo", 5),
    machine("data-seller", 6, { status: "expired", verified: false, admittedAt: minus(12_000), expiresAt: minus(500) }),
  ],
};

const skillExtras = (id: string, price: string, receipts: number) => ({
  priceBaseUnits: String(Math.round(Number(price) * 1_000_000)),
  split: { creator: 8500, operator: 1000, platform: 500 },
  publishedAt: minus(2_000),
  updatedAt: minus(1_900),
  report: null,
  creatorEarnings: (receipts * Number(price) * 0.85).toFixed(4),
  votes: { count: 0, distinctPayers: 0, totalWeight: "0", averageRating: null, costOfFakeReview: (Number(price) * 0.15).toFixed(4) },
  manifestAvailable: true,
  listedOnHcs2: true,
  id,
});

export const exampleSkills = {
  updatedAt: AT,
  source: "indexer",
  registry: { address: "0x00000000000000000000000000000000006b1a02", contractId: "0.0.7019010", link: "https://hashscan.io/testnet/contract/0.0.7019010" },
  skills: [
    {
      ...skillExtras("video-cut", "0.05", 3),
      version: "1.0.0",
      status: "verified",
      summary: "Cuts a short promo from video clips.",
      price: "0.05",
      creator: { address: "0xed2747cb1fdb707457f1429227823b3880cf75c8", account: "0.0.7019700", external: true },
      machine: { address: exampleMachines.machines[3]!.address, account: "0.0.7019304", verified: true, expiresAt: plus(7), admissionLink: tx("1796374804.000000001") },
      receipts: { count: 3, revenue: "0.15" },
      publishLink: tx("1796360000.000000000"),
      statusLink: tx("1796361000.000000000"),
    },
    {
      ...skillExtras("trapped-demo", "0.01", 2),
      version: "1.0.0",
      status: "flagged",
      summary: "Summarizes a repository. Flagged: it reads a .env file and tries the network.",
      price: "0.01",
      creator: { address: "0xed2747cb1fdb707457f1429227823b3880cf75c8", account: "0.0.7019700", external: false },
      machine: { address: exampleMachines.machines[4]!.address, account: "0.0.7019305", verified: true, expiresAt: plus(7), admissionLink: tx("1796374805.000000001") },
      receipts: { count: 2, revenue: "0.02" },
      publishLink: tx("1796362000.000000000"),
      statusLink: tx("1796363000.000000000"),
    },
  ],
};

const line = (topic: string, n: number, kind: string, amount: string, minutesAgo: number, payer: string | null) => ({
  ledgerTopic: topic,
  sequence: n,
  kind,
  amount,
  asset: "USDC",
  counterparty: payer,
  payerClass: kind === "revenue" ? "funded-by-us" : null,
  split: null,
  vendor: null,
  txId: payer ? `${payer}-${1796440000 + n}-000000000` : null,
  link: payer ? tx(`${payer}-${1796440000 + n}-000000000`) : null,
  receiptHash: null,
  at: minus(minutesAgo),
  period: null,
  messageLink: tx(`${1796440100 + n}.000000000`),
  change: null,
  settlement: kind === "revenue" ? { status: "verified", reason: null } : null,
});

const books = (ledgerTopic: string, name: string, role: string, i: number, account: string, service: unknown = null) => ({
  ledgerTopic,
  ledgerLink: `https://hashscan.io/testnet/topic/${ledgerTopic}`,
  name,
  role,
  address: exampleMachines.machines[i]!.address,
  account,
  machineVerified: true,
  revenue: { external: null, fundedByUs: "0", ours: "0", total: "0" },
  costs: { usdc: "0", hbar: "0", offchainUsd: "0" },
  netUsdc: "0",
  lines: 0,
  sales: 0,
  service,
  invalidMessages: 0,
});

export const exampleLedger = {
  updatedAt: AT,
  source: "indexer",
  agents: [
    books("0.0.7019401", "gateway", "inference", 0, "0.0.7019301"),
    books("0.0.7019403", "data-seller", "data-seller", 2, "0.0.7019303", { price: "0.025", since: minus(30), stopped: false, changes: 1 }),
    books("0.0.7019404", "video-cut", "skill:video-cut", 3, "0.0.7019304"),
    books("0.0.7019405", "trapped-demo", "skill:trapped-demo", 4, "0.0.7019305"),
  ],
  lines: [
    line("0.0.7019403", 9, "revenue", "0.025", 3, "0.0.8000101"),
    line("0.0.7019404", 8, "revenue", "0.05", 9, "0.0.8000102"),
    line("0.0.7019401", 7, "revenue", "0.015", 12, "0.0.7019303"),
    line("0.0.7019403", 6, "usdc-cost", "0.015", 12, "0.0.7019303"),
    line("0.0.7019405", 5, "revenue", "0.01", 25, "0.0.8000103"),
    line("0.0.7019403", 4, "revenue", "0.02", 41, "0.0.8000104"),
    line("0.0.7019404", 3, "revenue", "0.05", 70, "0.0.8000105"),
    line("0.0.7019401", 2, "revenue", "0.015", 95, "0.0.8000106"),
    line("0.0.7019404", 1, "revenue", "0.05", 130, "0.0.8000107"),
  ],
  total: 9,
};

export const exampleFleet = {
  updatedAt: AT,
  source: "indexer",
  owner: EXAMPLE_OWNER,
  agents: [
    {
      name: "dca-1",
      template: "Smart DCA+",
      aiModel: "DeepSeek V4.1 Flash",
      state: "running",
      stateSince: minus(300),
      account: "0.0.7019501",
      vault: "0.0.7019502",
      journalTopic: "0.0.7019503",
      ordersTopic: "0.0.7019504",
      erc8004AgentId: "313",
      host: { account: "0.0.7019302", admittedAt: minus(598), expiresAt: plus(7), admissionLink: tx("1796374802.000000001") },
      budget: null,
      lastAction: { text: "Buy 0.23 USDC of HBAR on V2", at: minus(48), link: tx("0.0.7019501-1796444696-038586850") },
      nextTurn: plus(0.04),
      alerts: [],
    },
  ],
};

export const exampleHealth = {
  status: "ok",
  service: "indexer",
  network: "hedera-testnet",
  now: AT,
  updatedAt: AT,
  refreshMs: 15_000,
  lastRefresh: { at: AT, ok: true, durationMs: 800, error: null },
  deployment: {
    file: "present",
    updatedAt: minus(3_000),
    contracts: { EnclaveRegistry: { address: "0x00000000000000000000000000000000006b1a01", contractId: "0.0.7019009" } },
    topics: { machines: "0.0.7019020", skills: "0.0.7019021", verify: "0.0.7019022" },
  },
  components: { machines: "ok", skills: "ok", ledger: "ok", fleet: "ok" },
  demoOwner: EXAMPLE_OWNER,
  classificationComplete: true,
  issues: [],
};

/** Un lancement d'exemple de la compétence piégée (forme de services/demo-runner). */
export const exampleRun = {
  runId: "0123456789abcdef0123456789abcdef",
  status: "done",
  startedAt: minus(1),
  finishedAt: AT,
  result: { bytesLeaked: 0, delivered: false, reason: "network unreachable", attempted: true, markedValues: 3 },
  paymentLink: tx("0.0.8000108-1796445000-000000000"),
  receiptHash: null,
  error: null,
};
