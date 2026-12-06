// Lancer un agent en ligne depuis le wallet du navigateur (JB, 5/12) : les étapes de `fleet_launch` (packages/cli/src/mcp/fleet/
// tools.ts), dans l'ordre, sur un wallet EIP-1193 (MetaMask sur Hedera testnet, chaîne 0x128) et notre relais de lancement
// (`/demo-runner/launch/*`, services/demo-runner/src/launch.ts). Une bibliothèque, sans React : l'outil du Chat la branche.
//
// Ce que fait le wallet lui-même (sa fenêtre, à chaque fois) : `createVault` sur la fabrique, `associateTokens` du coffre, les
// `approve(coffre, montant)` ERC-20 de chaque jeton (HIP-218 ; le dépensier est l'adresse EVM du coffre, jamais sa forme
// longue en zéros : règle B3), les HBAR de l'agent, `registerAgent`. Ce qu'il signe sans rien envoyer (`personal_sign`,
// EIP-191) : la demande du sujet des ordres, l'ordre `set-rules`, le lancement. Le relais crée le sujet et y poste les ordres
// signés (un wallet ne parle pas à HCS), et passe le lancement scellé à l'hôte de la flotte sans pouvoir le lire ni le forger :
// l'hôte vérifie la signature du propriétaire (enclave/fleet-host/src/host/launchAuth.ts et orderAuth.ts).
//
// L'état (`LaunchState`) est du JSON pur : après chaque étape, `onProgress` le reçoit (à garder dans le stockage local) et
// `runLaunch` reprend à la première étape non faite. Tests : test/launch.test.ts (un faux wallet, un faux relais).
import {
  DEFAULT_HPKE_INFO,
  HEDERA_TESTNET_EXTERNAL,
  WHBAR_TOKEN_ID,
  buildVaultRules,
  canonicalJsonBytes,
  canonicalRulesJson,
  parseHbar,
  parseHpkePublicKey,
  parseUsdc,
  rulesHashOfText,
  sealRequest,
  swapPathV1,
  swapPathV2,
  swapRouteMinRate,
  toLongZeroAddress,
  verifyBirthCertificate,
  type VaultRules,
} from "@am/sdk";
import { bytesToHex, decodeEventLog, decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from "viem";
import { HEDERA_TESTNET_CHAIN_ID, MIRROR_NODE, isUserRejection, onHedera, switchToHedera, type Eip1193 } from "@/lib/wallet";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
type Address = `0x${string}`;

// ---------------------------------------------------------------- les formats signés (les mêmes octets que l'hôte et le relais)

export const LAUNCH_AUTH_DOMAIN = "fleet-launch/v1";
export const ORDER_AUTH_DOMAIN = "fleet-order/v1";
export const RELAY_TOPIC_DOMAIN = "fleet-relay-topic/v1";
/** Un lancement signé vaut 5 minutes (l'hôte en prend 10 au plus) ; une demande de sujet, 5 ; un ordre, 10. */
export const LAUNCH_AUTH_TTL_SECONDS = 300;
export const ORDER_TTL_SECONDS = 600;
export const RELAY_BASE = "/demo-runner/launch";
export const SEALED_AAD = new TextEncoder().encode("POST /sealed/v1");

export function launchAuthMessage(launch: Record<string, unknown>, host: string, expiresAt: number): Uint8Array {
  return canonicalJsonBytes({ domain: LAUNCH_AUTH_DOMAIN, host: host.toLowerCase(), expiresAt, launch });
}
export function orderAuthMessage(ordersTopic: string, nonce: string, expiresAt: number, order: Record<string, unknown>): Uint8Array {
  return canonicalJsonBytes({ domain: ORDER_AUTH_DOMAIN, ordersTopic, nonce, expiresAt, order });
}
export function topicRequestMessage(ownerAccount: string, expiresAt: number): Uint8Array {
  return canonicalJsonBytes({ domain: RELAY_TOPIC_DOMAIN, ownerAccount, expiresAt });
}

// ---------------------------------------------------------------- les contrats (contracts/abi/*.json, packages/cli/src/mcp/fleet/abi.ts)

export const FACTORY_ABI = parseAbi([
  "function createVault(((address token, uint120 dailyCap, uint120 maxPerOp, uint120 softLimit)[] tokens, address topUpToken, uint120 topUpDailyCap, address[] recipients, address routerV2, address routerV1, uint64 endsAt, address guardian, bytes32 rulesHash, (uint8 venue, bytes path, uint256 minRate)[] swapRoutes) cfg) returns (address vault)",
  "event VaultCreated(address indexed owner, address indexed vault, bytes32 rulesHash)",
]);
export const VAULT_ABI = parseAbi([
  "function associateTokens()",
  "function registerAgent((address agent, address owner, bytes32 templateHash, bytes32 rulesHash, address vault, uint64 bornAt) cert, bytes hostSignature)",
]);
export const ERC20_ABI = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);
export const QUOTE_ABI = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
]);
/** Le gaz de chaque appel du propriétaire, celui de `fleet_launch` (GAS de tools.ts ; le coffre : 6 000 000). */
export const GAS = { createVault: 6_000_000n, associate: 2_500_000n, register: 600_000n } as const;
/** Un HBAR = 10^8 tinybars ; le relais JSON-RPC de Hedera compte la valeur en weibars (1 tinybar = 10^10). */
export const WEIBARS_PER_TINYBAR = 10_000_000_000n;

// ---------------------------------------------------------------- le plan (les règles de fleet_plan qui sont des fonctions du sdk)

export const DEFAULT_AI_MODEL = "deepseek/deepseek-v4.1-flash-1017";
/** Une décision d'IA du modèle par défaut : 0,015 USDC de Circle (plan.ts, AI_DECISION_PRICE). */
export const AI_DECISION_PRICE = 15_000n;
export const AGENT_HBAR_TINYBARS = 2_500_000_000n;
export const SMART_DCA_V2_FEE = 3000;
export const SMART_DCA_VENUE_GAP_BPS = 5000;
export const ROUTE_FLOOR_BPS = 5000;
export const THRESHOLD_ORDER_TURN_SECONDS = 1800;
/** Au-delà, fleet_plan refuse le budget d'IA (20 USDC). */
export const AI_BUDGET_MAX = 20_000_000n;
const DAY = 86_400;

export type LaunchTemplate = "smart-dca-plus" | "threshold-order";

export type LaunchPlanInput = {
  template: LaunchTemplate;
  /** Le nom court de l'agent (`dca-1`), unique pour ce propriétaire. */
  name: string;
  /** USDC de test de SaucerSwap par achat (`"0.50"`) ; pour l'ordre à seuil, son montant. */
  maxPerOperation: string;
  /** USDC par jour (Smart DCA+ ; défaut 2). */
  dailyCap?: string;
  /** 1 à 30 jours (défaut 7, comme fleet_plan). */
  days?: number;
  /** Le modèle des décisions (celui de l'hôte) ; null : sans IA. Smart DCA+ seulement. */
  aiModel?: string | null;
  /** Le prix d'une décision, en unités de base (défaut 15 000). */
  aiDecisionPrice?: bigint;
  turnSeconds?: number;
  /** L'ordre à seuil : la baisse qui le déclenche, en points de base (100 = 1 %). */
  thresholdBps?: number;
  /** HBAR de l'agent (défaut 25). */
  hbar?: string;
};

export type LaunchPlan = {
  template: LaunchTemplate;
  name: string;
  params: Record<string, number>;
  aiModel: string | null;
  turnSeconds: number;
  days: number;
  /** Unités de base, en texte (JSON). */
  maxPerOp: string;
  dailyCap: string;
  topUpDailyCap: string;
  budget: { saucer: string; circle: string; hbarTinybars: string };
};

export class LaunchError extends Error {
  override name = "LaunchError";
  readonly step: StepId | "plan";
  readonly rejected: boolean;
  constructor(step: StepId | "plan", message: string, rejected = false) {
    super(message);
    this.step = step;
    this.rejected = rejected;
  }
}

/** Un refus de l'hôte de la flotte dans l'enveloppe scellée, avec son code (`unknown-agent`, `wrong-phase`, `slots-full`…). */
export class HostRefusal extends Error {
  override name = "HostRefusal";
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Les décisions d'IA d'un jour au plus : une par tour (plan.ts, aiTurnsPerDay). */
export function aiTurnsPerDay(turnSeconds: number): number {
  return Math.ceil(DAY / turnSeconds);
}

/** Le plafond d'IA d'un jour : les décisions du jour, plus 10 %, arrondi au centime au-dessus (plan.ts, aiDailyCap). */
export function aiDailyCap(turnSeconds: number, price: bigint = AI_DECISION_PRICE): bigint {
  const withMargin = (BigInt(aiTurnsPerDay(turnSeconds)) * price * 11n) / 10n;
  return ((withMargin + 9_999n) / 10_000n) * 10_000n;
}

const NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** Le plan d'un lancement, vérifié ; rien n'est signé. Les mêmes bornes que fleet_plan. */
export function planLaunch(input: LaunchPlanInput): LaunchPlan {
  const fail = (m: string): never => {
    throw new LaunchError("plan", m);
  };
  if (!NAME.test(input.name)) fail("The agent's name must be short, lowercase, like dca-1.");
  const days = input.days ?? 7;
  if (!Number.isInteger(days) || days < 1 || days > 30) fail("An agent runs 1 to 30 days.");
  let maxPerOp = 0n;
  let dailyCap = 0n;
  let hbar = AGENT_HBAR_TINYBARS;
  try {
    maxPerOp = parseUsdc(input.maxPerOperation);
    dailyCap = input.template === "threshold-order" ? maxPerOp : parseUsdc(input.dailyCap ?? "2");
    if (input.hbar !== undefined) hbar = parseHbar(input.hbar);
  } catch {
    fail("The amounts must be plain numbers (USDC with at most 6 decimals).");
  }
  if (maxPerOp <= 0n || dailyCap <= 0n) fail("The amounts must be above zero.");
  if (dailyCap > parseUsdc("1000")) fail("This testnet demo caps a day at 1000 USDC.");
  if (maxPerOp > dailyCap) maxPerOp = dailyCap;
  if (hbar < 500_000_000n || hbar > 10_000_000_000n) fail("The agent needs 5 to 100 HBAR for its fees.");
  if (input.template === "threshold-order") {
    const bps = input.thresholdBps ?? 100;
    if (!Number.isInteger(bps) || bps < 10 || bps > 5000) fail("The threshold is 0.1 % to 50 % below the price at the start.");
    return {
      template: "threshold-order", name: input.name, params: { thresholdBps: bps }, aiModel: null, turnSeconds: THRESHOLD_ORDER_TURN_SECONDS, days,
      maxPerOp: maxPerOp.toString(), dailyCap: maxPerOp.toString(), topUpDailyCap: "0",
      budget: { saucer: maxPerOp.toString(), circle: "0", hbarTinybars: hbar.toString() },
    };
  }
  const turnSeconds = input.turnSeconds ?? 3600;
  if (!Number.isInteger(turnSeconds) || turnSeconds < 60 || turnSeconds > 7 * DAY) fail("A turn is 1 minute to 7 days.");
  const aiModel = input.aiModel === undefined ? DEFAULT_AI_MODEL : input.aiModel;
  const topUp = aiModel === null ? 0n : aiDailyCap(turnSeconds, input.aiDecisionPrice ?? AI_DECISION_PRICE);
  if (topUp * BigInt(days) > AI_BUDGET_MAX) fail("This agent's AI would cost over 20 USDC: fewer days, a slower turn, or no AI.");
  return {
    template: "smart-dca-plus", name: input.name, params: { maxVenueGapBps: SMART_DCA_VENUE_GAP_BPS }, aiModel, turnSeconds, days,
    maxPerOp: maxPerOp.toString(), dailyCap: dailyCap.toString(), topUpDailyCap: topUp.toString(),
    budget: { saucer: (dailyCap * BigInt(days)).toString(), circle: (topUp * BigInt(days)).toString(), hbarTinybars: hbar.toString() },
  };
}

export type RouteFloors = { V2: bigint | null; V1: bigint | null };

/** Les deux seules routes de Smart DCA+ et de l'ordre : USDC de SaucerSwap → WHBAR, sur V2 (0,3 %) et V1. */
export function swapRoutes(floors: RouteFloors) {
  const usdc = HEDERA_TESTNET_EXTERNAL.saucerUsdc.tokenId;
  const all = [
    { venue: "V2" as const, path: swapPathV2([usdc, WHBAR_TOKEN_ID], [SMART_DCA_V2_FEE]), floor: floors.V2 },
    { venue: "V1" as const, path: swapPathV1([usdc, WHBAR_TOKEN_ID]), floor: floors.V1 },
  ];
  return all.flatMap((r) => (r.floor === null || r.floor <= 0n ? [] : [{ venue: r.venue, path: r.path, minRate: r.floor }]));
}

/** Le plancher d'une route : la moitié du taux que donne le pool maintenant (plan.ts, routeFloor). */
export function routeFloor(amountIn: bigint, amountOut: bigint): bigint {
  if (amountIn <= 0n || amountOut <= 0n) return 0n;
  return (amountOut * 10n ** 18n * BigInt(ROUTE_FLOOR_BPS)) / (amountIn * 10_000n);
}

/** Les règles du coffre au lancement : la fin comptée depuis maintenant, les planchers d'aujourd'hui (rulesAtLaunch). */
export function rulesAtLaunch(plan: LaunchPlan, nowMs: number, floors: RouteFloors): VaultRules {
  const { saucerUsdc, usdc, saucerswap } = HEDERA_TESTNET_EXTERNAL;
  const routes = swapRoutes(floors);
  if (routes.length === 0) throw new LaunchError("rules", "Neither SaucerSwap route could be quoted now, so the vault's price floor cannot be set. Nothing was signed.");
  const ai = BigInt(plan.topUpDailyCap) > 0n;
  return buildVaultRules({
    template: plan.template,
    tokens: [
      { token: saucerUsdc.tokenId, dailyCap: BigInt(plan.dailyCap), maxPerOp: BigInt(plan.maxPerOp) },
      ...(ai ? [{ token: usdc.tokenId, dailyCap: BigInt(plan.topUpDailyCap), maxPerOp: BigInt(plan.topUpDailyCap) }] : []),
    ],
    topUpToken: ai ? usdc.tokenId : saucerUsdc.tokenId,
    topUpDailyCap: BigInt(plan.topUpDailyCap),
    recipients: [],
    routerV2: saucerswap.swapRouterV2.contractId,
    routerV1: saucerswap.routerV1.contractId,
    endsAt: Math.floor(nowMs / 1000) + plan.days * DAY,
    swapRoutes: routes,
  });
}

/** Les arguments de `createVault` (AgentVault.Config), comme `vaultConfig` de tools.ts. */
export function vaultConfig(rules: VaultRules, rulesHash: Hex) {
  return {
    tokens: rules.tokens.map((t) => ({ token: t.token as Address, dailyCap: BigInt(t.dailyCap), maxPerOp: BigInt(t.maxPerOp), softLimit: BigInt(t.softLimit ?? 0) })),
    topUpToken: rules.topUpToken as Address,
    topUpDailyCap: BigInt(rules.topUpDailyCap),
    recipients: rules.recipients as Address[],
    routerV2: rules.routerV2 as Address,
    routerV1: rules.routerV1 as Address,
    endsAt: BigInt(rules.endsAt),
    guardian: rules.guardian as Address,
    rulesHash,
    swapRoutes: rules.swapRoutes.map((r) => ({ venue: r.venue === "V2" ? 0 : 1, path: r.path as Hex, minRate: swapRouteMinRate(r) })),
  };
}

// ---------------------------------------------------------------- l'état du lancement

export const STEPS = ["host", "rules", "tokens", "vault", "associate", "allowances", "topic", "set-rules", "born", "funded", "active", "registered"] as const;
export type StepId = (typeof STEPS)[number];

/** Ce que voit le visiteur de chaque étape (l'outil du Chat les montre une à une). */
export const STEP_LABELS: Record<StepId, string> = {
  host: "Checking the fleet host on Hedera",
  rules: "Setting the price floors from SaucerSwap",
  tokens: "Letting your account hold the plan's tokens (wallet, only if needed)",
  vault: "Creating your vault (wallet)",
  associate: "Letting the vault hold its tokens (wallet)",
  allowances: "Allowing the vault to spend the budget (wallet)",
  topic: "Creating the orders topic (sign)",
  "set-rules": "Publishing the rules (sign)",
  born: "Agent born in the sealed host (sign)",
  funded: "Sending the agent its HBAR (wallet)",
  active: "Agent's journal and identity",
  registered: "Registering the agent in your vault (wallet)",
};

export type BornAgent = { address: Address; certificate: { certificate: Record<string, unknown> & { agent: string; owner: string; templateHash: string; rulesHash: string; vault: string; bornAt: number }; host: string; signature: string }; activateBefore: string };
export type ActiveAgent = { account: string; journalTopic: string; ledgerTopic: string; erc8004AgentId: string | null };

export type LaunchState = {
  v: 1;
  plan: LaunchPlan;
  owner: { address: Address; account: string };
  done: StepId[];
  host?: { address: Address; hpkeKey: Hex; expiresAt: number };
  rules?: { json: string; hash: Hex; endsAt: number };
  vault?: { address: Address; tx: string };
  txs: Partial<Record<StepId, string[]>>;
  /**
   * The hash of each wallet transaction, kept as soon as the wallet gives it and before its receipt (review of PR #132,
   * PR132-2): a resume looks at that receipt instead of sending again (no second vault, no second 25 HBAR).
   */
  pending?: Partial<Record<string, string>>;
  /** The plan's tokens the owner's account was associated with by this launch (HIP-719), so a resume never associates twice. */
  associated?: string[];
  ordersTopic?: string;
  born?: BornAgent;
  active?: ActiveAgent;
};

export const nextStep = (state: LaunchState): StepId | null => STEPS.find((s) => !state.done.includes(s)) ?? null;

export type Admission = { admitted: boolean; hpkeKey: Hex | null; expiresAt: number };

export type LaunchDeps = {
  wallet: Eip1193;
  /** Notre origine : le relais et le mirror node public (le seul autre site de la politique). */
  fetch: FetchLike;
  /** `EnclaveRegistry` lu par les relais publics de Hedera (`readAdmission` de @/ai/sealed). */
  readAdmission(registry: string, address: string, role: string): Promise<Admission>;
  registry: string;
  factory: string;
  relayBase?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** 16 octets au hasard, en hex `0x…` (le nonce d'un ordre). */
  nonce?: () => string;
  receiptTries?: number;
};

/** Le propriétaire : l'adresse du wallet et son compte 0.0.x (mirror node), sur Hedera testnet. */
export async function ownerOf(deps: Pick<LaunchDeps, "wallet" | "fetch">): Promise<{ address: Address; account: string }> {
  const accounts = await deps.wallet.request({ method: "eth_requestAccounts" });
  const address = Array.isArray(accounts) && typeof accounts[0] === "string" ? (accounts[0].toLowerCase() as Address) : null;
  if (address === null || !/^0x[0-9a-f]{40}$/.test(address)) throw new LaunchError("host", "The wallet gave no address.");
  const r = await deps.fetch(`${MIRROR_NODE}/api/v1/accounts/${address}?transactions=false`);
  if (r.status === 404) throw new LaunchError("host", "This wallet has no Hedera testnet account yet: get test HBAR at portal.hedera.com first.");
  if (!r.ok) throw new LaunchError("host", `The mirror node answered ${r.status}.`);
  const j = (await r.json()) as { account?: unknown; key?: { _type?: unknown } | null };
  if (typeof j.account !== "string" || !/^0\.0\.\d+$/.test(j.account)) throw new LaunchError("host", "The mirror node gave no account for this wallet.");
  if (j.key?._type !== "ECDSA_SECP256K1") throw new LaunchError("host", "This account has no single ECDSA key: a browser wallet cannot sign for it.");
  return { address, account: j.account };
}

/** Un nouveau lancement (rien n'est signé). */
export function newLaunch(plan: LaunchPlan, owner: { address: Address; account: string }): LaunchState {
  return { v: 1, plan, owner, done: [], txs: {} };
}

// ---------------------------------------------------------------- le wallet

const hex = (b: Uint8Array): Hex => bytesToHex(b);

async function ensureHedera(p: Eip1193): Promise<void> {
  const id = await p.request({ method: "eth_chainId" });
  if (onHedera(typeof id === "string" ? id : "")) return;
  await switchToHedera(p);
  const again = await p.request({ method: "eth_chainId" });
  if (!onHedera(typeof again === "string" ? again : "")) throw new Error("Your wallet is still on another network: nothing was sent.");
}

/** `personal_sign` des octets (EIP-191) ; 65 octets. */
export async function personalSign(p: Eip1193, from: Address, message: Uint8Array): Promise<Hex> {
  const sig = await p.request({ method: "personal_sign", params: [hex(message), from] });
  if (typeof sig !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(sig)) throw new Error("The wallet gave no signature.");
  return sig.toLowerCase() as Hex;
}

type Receipt = { status: "success" | "reverted"; logs: Array<{ address: string; topics: Hex[]; data: Hex }> };

/** Envoie une transaction par le wallet, puis attend son reçu (par le wallet). Un refus du contrat est une erreur. */
export async function sendAndWait(
  p: Eip1193,
  from: Address,
  tx: { to: string; data?: Hex; value?: bigint; gas?: bigint },
  o: { sleep: (ms: number) => Promise<void>; tries: number; onSent?: (hash: string) => void },
): Promise<{ hash: string; receipt: Receipt }> {
  await ensureHedera(p);
  const params: Record<string, string> = { from, to: tx.to.toLowerCase(), value: `0x${(tx.value ?? 0n).toString(16)}`, chainId: HEDERA_TESTNET_CHAIN_ID };
  if (tx.data !== undefined) params.data = tx.data;
  if (tx.gas !== undefined) params.gas = `0x${tx.gas.toString(16)}`;
  const hash = await p.request({ method: "eth_sendTransaction", params: [params] });
  if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error("The wallet gave no transaction hash.");
  // Gardé avant l'attente du reçu (revue de la PR n° 130, PR130-4) : une reprise sait qu'elle a déjà été envoyée.
  o.onSent?.(hash);
  return { hash, receipt: await waitReceipt(p, hash, o) };
}

/** Un reçu lu une fois : le reçu, "reverted", ou null (pas encore vu). */
async function lookReceipt(p: Eip1193, hash: string): Promise<Receipt | "reverted" | null> {
  let r: unknown = null;
  try {
    r = await p.request({ method: "eth_getTransactionReceipt", params: [hash] });
  } catch {
    r = null;
  }
  if (typeof r !== "object" || r === null) return null;
  const st = (r as { status?: unknown }).status;
  const logs = Array.isArray((r as { logs?: unknown }).logs) ? ((r as { logs: Receipt["logs"] }).logs) : [];
  if (st === "0x1" || st === 1) return { status: "success", logs };
  if (st === "0x0" || st === 0) return "reverted";
  return null;
}

/** Le reçu d'une transaction déjà envoyée (par le wallet) ; une transaction refusée par le contrat est une erreur. */
async function waitReceipt(p: Eip1193, hash: string, o: { sleep: (ms: number) => Promise<void>; tries: number }): Promise<Receipt> {
  for (let i = 0; i < o.tries; i++) {
    const seen = await lookReceipt(p, hash);
    if (seen === "reverted") throw new Error(`The transaction was reverted: https://hashscan.io/testnet/transaction/${hash}`);
    if (seen !== null) return seen;
    await o.sleep(1500);
  }
  throw new Error(`No receipt yet for https://hashscan.io/testnet/transaction/${hash}: check it on HashScan, then resume.`);
}

async function walletCall(p: Eip1193, to: string, data: Hex): Promise<Hex | null> {
  try {
    const r = await p.request({ method: "eth_call", params: [{ to: to.toLowerCase(), data }, "latest"] });
    return typeof r === "string" && /^0x[0-9a-fA-F]+$/.test(r) && r.length > 2 ? (r as Hex) : null;
  } catch {
    return null;
  }
}

/** Le prix des deux pools pour un achat de `amountIn`, lu par le wallet (QuoterV2, puis le routeur V1) ; null s'il ne cote pas. */
export async function quoteFloors(p: Eip1193, amountIn: bigint): Promise<RouteFloors> {
  const { saucerUsdc, saucerswap } = HEDERA_TESTNET_EXTERNAL;
  const v2Path = swapPathV2([saucerUsdc.tokenId, WHBAR_TOKEN_ID], [SMART_DCA_V2_FEE]);
  const v2Raw = await walletCall(p, saucerswap.quoterV2.address, encodeFunctionData({ abi: QUOTE_ABI, functionName: "quoteExactInput", args: [v2Path, amountIn] }));
  const v1Raw = await walletCall(p, saucerswap.routerV1.address, encodeFunctionData({ abi: QUOTE_ABI, functionName: "getAmountsOut", args: [amountIn, [saucerUsdc.address as Address, toLongZeroAddress(WHBAR_TOKEN_ID) as Address]] }));
  let outV2: bigint | null = null;
  let outV1: bigint | null = null;
  try {
    if (v2Raw) outV2 = decodeFunctionResult({ abi: QUOTE_ABI, functionName: "quoteExactInput", data: v2Raw })[0];
  } catch {
    outV2 = null;
  }
  try {
    if (v1Raw) outV1 = decodeFunctionResult({ abi: QUOTE_ABI, functionName: "getAmountsOut", data: v1Raw }).at(-1) ?? null;
  } catch {
    outV1 = null;
  }
  return { V2: outV2 && outV2 > 0n ? routeFloor(amountIn, outV2) : null, V1: outV1 && outV1 > 0n ? routeFloor(amountIn, outV1) : null };
}

// ---------------------------------------------------------------- le relais

async function relayJson(deps: LaunchDeps, path: string, body: unknown): Promise<Record<string, unknown>> {
  const base = deps.relayBase ?? RELAY_BASE;
  const r = await deps.fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  if (!r.ok || j === null) throw new Error(`Our launch relay refused (${r.status}): ${typeof j?.error === "string" ? j.error.slice(0, 160) : "no reason"}.`);
  return j;
}

/** Une demande scellée à l'hôte (HPKE vers sa clé admise, lue sur Hedera), par le relais ; sa réponse ouverte ici. */
async function sealedCall(deps: LaunchDeps, host: NonNullable<LaunchState["host"]>, path: string, body?: unknown, method: "POST" | "GET" = "POST"): Promise<unknown> {
  const inner = new TextEncoder().encode(JSON.stringify({ v: 1, method, path, headers: {}, ...(body === undefined ? {} : { body }) }));
  const sealed = await sealRequest(parseHpkePublicKey(host.hpkeKey), inner, { info: DEFAULT_HPKE_INFO, aad: SEALED_AAD });
  const base = deps.relayBase ?? RELAY_BASE;
  const r = await deps.fetch(`${base}/sealed`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: sealed.message as Uint8Array<ArrayBuffer> });
  if (!r.ok) {
    const j = (await r.json().catch(() => null)) as { error?: unknown } | null;
    throw new Error(`The fleet host refused the envelope (${r.status})${typeof j?.error === "string" ? `: ${j.error.slice(0, 120)}` : ""}.`);
  }
  let answer: { status?: unknown; body?: unknown };
  try {
    answer = JSON.parse(new TextDecoder().decode(await sealed.openResponse(new Uint8Array(await r.arrayBuffer())))) as typeof answer;
  } catch {
    throw new Error("The fleet host's answer cannot be opened with this request's key.");
  }
  const status = typeof answer.status === "number" ? answer.status : 0;
  if (status < 200 || status >= 300) {
    const err = (answer.body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
    const code = typeof err?.code === "string" ? err.code : String(status);
    throw new HostRefusal(code, `The fleet host said no (${code})${typeof err?.message === "string" ? `: ${err.message.slice(0, 160)}` : ""}.`);
  }
  return answer.body;
}

const lowerHex = (v: unknown, bytes: number): Hex | null =>
  typeof v === "string" && new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(v) ? (v.toLowerCase() as Hex) : null;

/** La phase d'un agent sur l'hôte (`GET /agents/<adresse>`, scellé) ; null : l'hôte ne le connaît plus (expiré, ou l'hôte a redémarré). */
export async function agentPhase(deps: LaunchDeps, host: NonNullable<LaunchState["host"]>, address: string): Promise<string | null> {
  try {
    const status = (await sealedCall(deps, host, `/agents/${address}`, undefined, "GET")) as { phase?: unknown } | null;
    return typeof status?.phase === "string" ? status.phase : null;
  } catch (e) {
    if (e instanceof HostRefusal && e.code === "unknown-agent") return null;
    throw e;
  }
}

/** HIP-719 : `associate()` sur l'adresse EVM d'un jeton HTS associe le compte qui l'appelle (sélecteur 0x0a754de6). */
export const ASSOCIATE_SELECTOR = "0x0a754de6" as Hex;

/** Le compte est-il associé à ce jeton (mirror node, la relation elle-même) ? Une approbation sans elle échoue (TOKEN_NOT_ASSOCIATED_TO_ACCOUNT). */
export async function accountHoldsToken(f: FetchLike, account: string, tokenId: string): Promise<boolean> {
  const r = await f(`${MIRROR_NODE}/api/v1/accounts/${account}/tokens?token.id=${tokenId}`);
  if (!r.ok) throw new Error(`Hedera's mirror node answered ${r.status} for your account's tokens: try again in a moment, then resume.`);
  const j = (await r.json().catch(() => null)) as { tokens?: Array<{ token_id?: unknown }> } | null;
  return Array.isArray(j?.tokens) && j.tokens.some((t) => t.token_id === tokenId);
}

/** Un agent né est relancé quand il lui reste moins que ceci avant `activateBefore` (l'hôte l'oublie après). */
export const RELAUNCH_MARGIN_MS = 3 * 60_000;

/** Ce que l'hôte et le relais disent de l'heure (secondes), moins la nôtre : les signatures sont datées à leur heure (PR130-7). */
async function serverOffset(deps: Pick<LaunchDeps, "fetch" | "relayBase" | "now">): Promise<number> {
  try {
    const r = await deps.fetch(`${deps.relayBase ?? RELAY_BASE}/health`);
    const j = (await r.json().catch(() => null)) as { now?: unknown } | null;
    const local = Math.floor((deps.now ?? (() => Date.now()))() / 1000);
    return r.ok && typeof j?.now === "number" && Number.isFinite(j.now) ? Math.round(j.now) - local : 0;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------- les étapes

export type Progress = (state: LaunchState, step: StepId, status: "start" | "done") => void;

/**
 * Fait les étapes qui restent, dans l'ordre ; après chacune, `onProgress(state, step, "done")` (à garder). Une erreur
 * (`LaunchError`, avec son étape ; `rejected` si le visiteur a refusé dans son wallet) laisse l'état reprenable.
 */
export async function runLaunch(state: LaunchState, deps: LaunchDeps, onProgress: Progress = () => undefined): Promise<LaunchState> {
  const now = deps.now ?? (() => Date.now());
  const nowS = () => Math.floor(now() / 1000);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tries = deps.receiptTries ?? 40;
  const randomNonce = deps.nonce ?? (() => hex(crypto.getRandomValues(new Uint8Array(16))));
  const p = deps.wallet;
  const from = state.owner.address;
  /**
   * One wallet transaction for `key`, sent once (review of PR #132, PR132-2): its hash is kept before the receipt; a hash kept
   * by an earlier run is looked at first (its receipt), and only a reverted one is sent again.
   */
  const sendOnce = async (key: string, step: StepId, tx: Parameters<typeof sendAndWait>[2]): Promise<{ hash: string; receipt: Receipt }> => {
    const kept = state.pending?.[key];
    if (kept !== undefined) {
      const seen = await lookReceipt(p, kept);
      if (seen === null) throw new Error(`This step's transaction was sent already (https://hashscan.io/testnet/transaction/${kept}) and its receipt is not seen yet: nothing is sent again. Check it on HashScan, then resume.`);
      delete state.pending![key];
      if (seen !== "reverted") return { hash: kept, receipt: seen };
    }
    const out = await sendAndWait(p, from, tx, {
      sleep,
      tries,
      onSent: (h) => {
        (state.pending ??= {})[key] = h;
        onProgress(state, step, "start");
      },
    });
    delete state.pending?.[key];
    return out;
  };
  const plan = state.plan;
  // L'heure du relais (PR130-7) : une horloge locale décalée ne fait plus échouer chaque signature.
  let offset: number | null = null;
  const signNow = async (): Promise<number> => {
    offset ??= await serverOffset(deps);
    return nowS() + offset;
  };
  /** Oublie l'agent né (et ce qui le suit) : la prochaine étape le fait naître à nouveau. */
  const forgetBorn = (also: StepId[] = []) => {
    const drop = new Set<StepId>(["born", ...also]);
    state.done = state.done.filter((s) => !drop.has(s));
    delete state.born;
    for (const s of also) delete state.txs[s];
  };

  const steps: Record<StepId, () => Promise<void | "redo">> = {
    async host() {
      const base = deps.relayBase ?? RELAY_BASE;
      const r = await deps.fetch(`${base}/health?owner=${encodeURIComponent(state.owner.account)}`);
      const health = (await r.json().catch(() => null)) as { now?: unknown; configured?: { topics?: unknown; host?: unknown }; host?: { address?: unknown; aiModel?: unknown; owner?: { canLaunch?: unknown; reason?: unknown } | null } | null } | null;
      if (!r.ok || health?.configured?.topics !== true || health.configured.host !== true) throw new Error("Online launches are not switched on for this site now.");
      const address = typeof health.host?.address === "string" && /^0x[0-9a-fA-F]{40}$/.test(health.host.address) ? (health.host.address.toLowerCase() as Address) : null;
      if (address === null) throw new Error("The fleet host does not answer now.");
      if (typeof health.now === "number" && Number.isFinite(health.now)) offset = Math.round(health.now) - nowS();
      // Plein, ou ce propriétaire a déjà son agent : dit avant toute fenêtre du wallet (revue de la PR n° 130, PR130-2).
      if (health.host?.owner?.canLaunch === false) {
        throw new Error(`The fleet host cannot take this launch now${typeof health.host.owner.reason === "string" ? ` (${health.host.owner.reason.slice(0, 200)})` : ""}. Nothing was signed.`);
      }
      const hostModel = typeof health.host?.aiModel === "string" ? health.host.aiModel : null;
      if (plan.aiModel !== null && hostModel !== null && hostModel !== plan.aiModel) throw new Error(`The fleet host buys AI decisions from ${hostModel} only, not ${plan.aiModel}: plan again.`);
      let a: Admission;
      try {
        a = await deps.readAdmission(deps.registry, address, "fleet-host");
      } catch {
        throw new Error("Hedera's public relays did not answer from this browser, so the fleet host could not be checked.");
      }
      if (!a.admitted || a.hpkeKey === null) throw new Error("EnclaveRegistry on Hedera says this fleet host is not admitted now: nothing was signed.");
      if (a.expiresAt <= nowS() + 600) throw new Error("This fleet host's admission ends in less than 10 minutes: try again after it renews.");
      state.host = { address, hpkeKey: a.hpkeKey, expiresAt: a.expiresAt };
    },

    async rules() {
      const floors = await quoteFloors(p, BigInt(plan.maxPerOp));
      const rules = rulesAtLaunch(plan, now(), floors);
      const json = canonicalRulesJson(rules);
      state.rules = { json, hash: rulesHashOfText(json), endsAt: rules.endsAt };
    },

    async tokens() {
      // Review of PR #132 (PR132-1): an account not associated with a token cannot approve it (TOKEN_NOT_ASSOCIATED_TO_ACCOUNT),
      // which reverted at the allowances after the vault and its association (about 11 HBAR). HIP-719 first, only if needed.
      const { saucerUsdc, usdc } = HEDERA_TESTNET_EXTERNAL;
      const wanted = [
        { id: saucerUsdc.tokenId, address: saucerUsdc.address, amount: BigInt(plan.budget.saucer) },
        { id: usdc.tokenId, address: usdc.address, amount: BigInt(plan.budget.circle) },
      ].filter((t) => t.amount > 0n && !(state.associated ?? []).includes(t.id));
      for (const t of wanted) {
        if (state.pending?.[`tokens:${t.id}`] === undefined && (await accountHoldsToken(deps.fetch, state.owner.account, t.id))) continue;
        const { hash } = await sendOnce(`tokens:${t.id}`, "tokens", { to: t.address, data: ASSOCIATE_SELECTOR });
        state.associated = [...(state.associated ?? []), t.id];
        state.txs.tokens = [...(state.txs.tokens ?? []), hash];
        onProgress(state, "tokens", "start");
      }
    },

    async vault() {
      const rules = JSON.parse(state.rules!.json) as VaultRules;
      const { hash, receipt } = await sendOnce("vault", "vault", { to: deps.factory, data: encodeFunctionData({ abi: FACTORY_ABI, functionName: "createVault", args: [vaultConfig(rules, state.rules!.hash)] }), gas: GAS.createVault });
      let vault: Address | null = null;
      for (const log of receipt.logs) {
        try {
          const ev = decodeEventLog({ abi: FACTORY_ABI, eventName: "VaultCreated", topics: log.topics as [Hex, ...Hex[]], data: log.data });
          if (ev.args.owner.toLowerCase() === from) vault = ev.args.vault.toLowerCase() as Address;
        } catch {
          // un autre événement
        }
      }
      if (vault === null) throw new Error(`The vault was created, but its address is not in the receipt: https://hashscan.io/testnet/transaction/${hash}`);
      state.vault = { address: vault, tx: hash };
      state.txs.vault = [hash];
    },

    async associate() {
      const { hash } = await sendOnce("associate", "associate", { to: state.vault!.address, data: encodeFunctionData({ abi: VAULT_ABI, functionName: "associateTokens" }), gas: GAS.associate });
      state.txs.associate = [hash];
    },

    async allowances() {
      // ERC-20 `approve` sur l'adresse EVM de chaque jeton (HIP-218) ; le dépensier : l'adresse EVM du coffre (B3).
      const { saucerUsdc, usdc } = HEDERA_TESTNET_EXTERNAL;
      const hashes = state.txs.allowances ?? [];
      const wanted = [
        { token: saucerUsdc.address, amount: BigInt(plan.budget.saucer) },
        { token: usdc.address, amount: BigInt(plan.budget.circle) },
      ].filter((a) => a.amount > 0n);
      for (const a of wanted.slice(hashes.length)) {
        const { hash } = await sendOnce(`allowances:${a.token}`, "allowances", { to: a.token, data: encodeFunctionData({ abi: ERC20_ABI, functionName: "approve", args: [state.vault!.address, a.amount] }) });
        hashes.push(hash);
        state.txs.allowances = hashes;
        onProgress(state, "allowances", "start");
      }
    },

    async topic() {
      const expiresAt = (await signNow()) + LAUNCH_AUTH_TTL_SECONDS;
      const signature = await personalSign(p, from, topicRequestMessage(state.owner.account, expiresAt));
      const j = await relayJson(deps, "/topic", { ownerAccount: state.owner.account, expiresAt, signature });
      if (typeof j.topicId !== "string" || !/^0\.0\.\d+$/.test(j.topicId)) throw new Error("Our launch relay gave no topic.");
      state.ordersTopic = j.topicId;
      if (typeof j.txId === "string") state.txs.topic = [j.txId];
    },

    async "set-rules"() {
      const order = { v: 1, type: "set-rules", rulesJson: state.rules!.json, rulesHash: state.rules!.hash };
      const message = await signOrder(p, from, state.ordersTopic!, order, randomNonce(), (await signNow()) + ORDER_TTL_SECONDS);
      const j = await relayJson(deps, "/order", { ordersTopic: state.ordersTopic, message });
      if (typeof j.txId === "string") state.txs["set-rules"] = [j.txId];
    },

    async born() {
      const host = state.host!;
      const body = {
        v: 1,
        name: plan.name,
        template: plan.template,
        ownerAccount: state.owner.account,
        vault: state.vault!.address,
        vaultId: null,
        ordersTopic: state.ordersTopic!,
        ordersSigned: true,
        rulesJson: state.rules!.json,
        params: plan.params,
        aiModel: plan.aiModel,
        turnSeconds: plan.turnSeconds,
      };
      const expiresAt = (await signNow()) + LAUNCH_AUTH_TTL_SECONDS;
      const signature = await personalSign(p, from, launchAuthMessage(body, host.address, expiresAt));
      const answer = (await sealedCall(deps, host, "/agents", { ...body, auth: { v: 1, scheme: "eip191", host: host.address, expiresAt, signature } })) as { agent?: Partial<BornAgent> } | null;
      const agent = answer?.agent;
      const address = lowerHex(agent?.address, 20);
      if (!agent || address === null || typeof agent.activateBefore !== "string") throw new Error("The fleet host's launch answer is malformed.");
      // Le certificat de naissance, vérifié comme fleet_launch le fait : signé par l'hôte admis, pour ce coffre et ces règles.
      const verified = await verifyBirthCertificate(agent.certificate, { expectedHost: host.address, expectedVault: state.vault!.address, expectedRulesHash: state.rules!.hash });
      if (!verified.ok) throw new Error(`The fleet host's birth certificate does not verify (${verified.reason}); nothing more was signed.`);
      if (verified.certificate.agent !== address || verified.certificate.owner !== from) throw new Error("The birth certificate names another agent or another owner; nothing more was signed.");
      state.born = { address, certificate: agent.certificate as BornAgent["certificate"], activateBefore: agent.activateBefore };
    },

    async funded() {
      // Revue de la PR n° 130 (PR130-4) : jamais les HBAR à un agent que l'hôte a oublié, jamais deux fois (le hash gardé
      // avant le reçu : `sendOnce`).
      const born = state.born!;
      if (state.pending?.funded === undefined) {
        const left = Date.parse(born.activateBefore) - now();
        let phase: string | null = null;
        if (left >= RELAUNCH_MARGIN_MS) phase = await agentPhase(deps, state.host!, born.address);
        // Too late to fund it safely: wait until the host forgets it (its slot and its name), then it is born again.
        else if (left > 0) await sleep(left + 2000);
        if (phase === "active") return;
        if (phase !== "born") {
          // Expiré (ou l'hôte a redémarré) : l'agent naît à nouveau (une signature de plus), et rien n'est envoyé à l'ancien.
          forgetBorn();
          return "redo";
        }
      }
      const { hash } = await sendOnce("funded", "funded", { to: born.address, value: BigInt(plan.budget.hbarTinybars) * WEIBARS_PER_TINYBAR });
      state.txs.funded = [hash];
    },

    async active() {
      let answer: { agent?: Record<string, unknown> } | null;
      try {
        answer = (await sealedCall(deps, state.host!, `/agents/${state.born!.address}/activate`)) as typeof answer;
      } catch (e) {
        if (e instanceof HostRefusal && (e.code === "unknown-agent" || e.code === "wrong-phase")) {
          const hbar = (BigInt(plan.budget.hbarTinybars) / 100_000_000n).toString();
          forgetBorn(["funded"]);
          throw new LaunchError("active", `This launch expired: the fleet host no longer has this agent (it was not activated within 10 minutes of its birth, or the host restarted). The ${hbar} HBAR sent to it stay on its account. Resume to launch a new agent: one more signature, and ${hbar} HBAR again. Nothing else was sent.`);
        }
        throw e;
      }
      const a = answer?.agent;
      if (!a || typeof a.account !== "string" || typeof a.journalTopic !== "string" || typeof a.ledgerTopic !== "string") throw new Error("The fleet host's activation answer is malformed.");
      state.active = { account: a.account, journalTopic: a.journalTopic, ledgerTopic: a.ledgerTopic, erc8004AgentId: typeof a.erc8004AgentId === "string" ? a.erc8004AgentId : null };
    },

    async registered() {
      // The launch lane's follow-up (6/12), as before the HBAR: never register an agent its host no longer runs. The
      // host stops an agent that is not registered 30 minutes after its birth, and forgets its agents when it
      // restarts; registered, such an agent would hold the vault for good (the host refuses a vault that has an
      // agent). A registration already sent is judged by its receipt instead (`sendOnce`).
      if (state.pending?.registered === undefined) {
        const phase = await agentPhase(deps, state.host!, state.born!.address);
        if (phase !== "active") {
          const hbar = (BigInt(plan.budget.hbarTinybars) / 100_000_000n).toString();
          forgetBorn(["funded", "active"]);
          delete state.active;
          throw new LaunchError("registered", `The fleet host no longer runs this agent (${phase === null ? "it does not know it any more: the host restarted" : `it is ${phase}`}); it stops an agent that is not registered within 30 minutes of its birth. Registering it now would tie your vault to an agent that does not run, so nothing was sent. The ${hbar} HBAR sent to it stay on its account. Resume to launch a new agent: one more signature, and ${hbar} HBAR again.`);
        }
      }
      const { certificate: c, signature } = state.born!.certificate;
      const { hash } = await sendOnce("registered", "registered", {
        to: state.vault!.address,
        data: encodeFunctionData({
          abi: VAULT_ABI,
          functionName: "registerAgent",
          args: [{ agent: c.agent as Address, owner: c.owner as Address, templateHash: c.templateHash as Hex, rulesHash: c.rulesHash as Hex, vault: c.vault as Address, bornAt: BigInt(c.bornAt) }, signature as Hex],
        }),
        gas: GAS.register,
      });
      state.txs.registered = [hash];
    },
  };

  // Review of PR #132 (PR132-7): the wallet on Hedera testnet before anything goes through it (the price floors are read by it).
  const first = nextStep(state);
  if (first !== null) {
    try {
      await ensureHedera(p);
    } catch (e) {
      if (isUserRejection(e)) throw new LaunchError(first, "You refused to switch your wallet to Hedera testnet: nothing was signed. You can resume.", true);
      throw new LaunchError(first, e instanceof Error ? e.message.slice(0, 300) : "Your wallet could not switch to Hedera testnet.");
    }
  }
  let redo = 0;
  for (let step = nextStep(state); step !== null; step = nextStep(state)) {
    onProgress(state, step, "start");
    try {
      if ((await steps[step]()) === "redo") {
        // Une étape a défait ce qui la précède (l'agent né a expiré) : on reprend plus haut, une seule fois.
        if (++redo > 1) throw new LaunchError(step, "The fleet host's agent expired again before its HBAR could be sent: nothing was sent. Resume to try again.");
        onProgress(state, step, "done");
        continue;
      }
    } catch (e) {
      if (e instanceof LaunchError) throw e;
      if (isUserRejection(e)) throw new LaunchError(step, "You refused in your wallet: nothing more was signed. You can resume.", true);
      throw new LaunchError(step, e instanceof Error ? e.message.slice(0, 300) : "This step failed.");
    }
    state.done.push(step);
    onProgress(state, step, "done");
  }
  return state;
}

/** Un ordre signé par le propriétaire (EIP-191), tel que le relais le poste (`ownerSig` à côté de l'ordre). */
export async function signOrder(p: Eip1193, from: Address, ordersTopic: string, order: Record<string, unknown>, nonce: string, expiresAt: number): Promise<Record<string, unknown>> {
  const signature = await personalSign(p, from, orderAuthMessage(ordersTopic, nonce, expiresAt, order));
  return { ...order, ownerSig: { v: 1, nonce, expiresAt, signature } };
}

/** Un ordre plus tard (pause, reprise, arrêt) d'un agent lancé depuis le navigateur : signé ici, posté par le relais. */
export async function sendOrder(
  deps: Pick<LaunchDeps, "wallet" | "fetch" | "relayBase" | "now" | "nonce">,
  from: Address,
  ordersTopic: string,
  order: { v: 1; type: "pause" } | { v: 1; type: "resume" } | { v: 1; type: "stop"; zeroAllowances: boolean },
): Promise<string | null> {
  const now = deps.now ?? (() => Date.now());
  const nonce = deps.nonce ?? (() => hex(crypto.getRandomValues(new Uint8Array(16))));
  const message = await signOrder(deps.wallet, from, ordersTopic, order, nonce(), Math.floor(now() / 1000) + (await serverOffset(deps)) + ORDER_TTL_SECONDS);
  const j = await relayJson(deps as LaunchDeps, "/order", { ordersTopic, message });
  return typeof j.txId === "string" ? j.txId : null;
}
