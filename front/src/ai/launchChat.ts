// Lancer un agent en ligne depuis le Chat de Sealy, avec le wallet du visiteur (JB, 5/12, 23 h 10). L'outil du modèle
// `launch_agent` et la commande `/launch` passent par ici ; les étapes elles-mêmes sont celles de `src/lib/launch.ts`
// (`planLaunch`, `newLaunch`, `runLaunch`), chargé à la demande (il tire le sdk et viem, hors du paquet de la page).
//
// Avant toute signature, dans cet ordre :
// - la santé du relais de lancement (`/demo-runner/launch/health`) : fermé ou sans hôte, on le dit, avec la voie
//   d'OpenCode et de Claude Code (`/sealy-agents`, puis `fleet_plan` et `fleet_launch`) ; jamais un faux lancement ;
// - le wallet connecté (le même que pour pause, reprise et arrêt) ; sans lui, « Connect wallet », rien d'autre ;
// - la carte du plan : le modèle, ce qu'il fait, le budget que le coffre peut dépenser, les fenêtres du wallet et les
//   signatures, les soldes du propriétaire lus sur le mirror node (ce qui manque est dit, et ne bloque pas) ;
// - la confirmation (règle I15, comme `fleet_launch`) : le visiteur tape le budget total que le coffre peut dépenser
//   (l'autorisation en USDC de SaucerSwap ; revue de la PR n° 132, PR132-3 : le nom seul ne liait aucun montant) avant
//   que le bouton « Launch, sign in your wallet » ne s'allume ; « Cancel » arrête tout.
// Puis `runLaunch` avec le wallet du visiteur ; l'état est gardé dans le stockage local après chaque étape, sous le compte
// du propriétaire et le nom de l'agent, et `/launch resume` (ou l'outil avec `resume`) reprend à la première étape non
// faite. Tests : test/chatlaunch.test.tsx (le faux wallet et le faux relais de test/launch.test.ts).
import deployments from "../../../deployments/hedera-testnet.json";
import type { ToolResult, ToolSpec } from "@/ai/tools";
import type { ChatWallet, FetchLike } from "@/ai/agents";
import type * as LaunchLib from "@/lib/launch";
import type { Admission, LaunchDeps, LaunchPlan, LaunchPlanInput, LaunchState, LaunchTemplate, StepId } from "@/lib/launch";
import { BRAND } from "@/lib/brand";
import { MIRROR_NODE, type Eip1193 } from "@/lib/wallet";

/** La fabrique des coffres et le registre des machines, pris au fichier des déploiements à la construction du site. */
export const FACTORY_ADDRESS = deployments.contracts.AgentVaultFactory.address.toLowerCase();
export const REGISTRY_ADDRESS = deployments.contracts.EnclaveRegistry.address.toLowerCase();
/** Le relais de lancement (le même que `RELAY_BASE` de src/lib/launch.ts ; un test le vérifie). */
export const LAUNCH_RELAY = "/demo-runner/launch";
const HASHSCAN = "https://hashscan.io/testnet";
const ENTITY = /^0\.0\.\d{1,12}$/;
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const D = BRAND.displayName.toLowerCase();

/** La voie du terminal, quand le navigateur ne peut pas lancer. */
export const TERMINAL_WAY = `In OpenCode or Claude Code, type /${D}-agents: the assistant plans the agent (fleet_plan) and launches it (fleet_launch) with its own confirmation.`;
export const LAUNCH_CLOSED = `Browser launches are closed right now: our launch relay has no fleet host to talk to. Nothing was signed. ${TERMINAL_WAY}`;
const NO_WALLET = "No wallet is connected in this chat: connect one with the Connect wallet button in the chat's header, then ask again. Nothing was signed.";
/** Sans extension de wallet, il n'y a pas de bouton « Connect wallet » : on le dit, et comment en avoir un (la voie de /agents). */
export const NO_BROWSER_WALLET = `This browser has no wallet extension (an EVM wallet such as MetaMask or Rabby), so there is no Connect wallet button here and agents are read only. To launch one, open this page in a browser with MetaMask on Hedera testnet (network 296, RPC https://testnet.hashio.io/api) and a Hedera testnet account, which the faucet at portal.hedera.com creates. Nothing was signed. ${TERMINAL_WAY}`;
const RESUME_HINT = "type /launch resume to continue";

// ---------------------------------------------------------------- les modèles d'agents et l'outil

export type TemplateInfo = { id: LaunchTemplate; name: string; does: string; asks: string };
export const LAUNCH_TEMPLATES: readonly TemplateInfo[] = [
  {
    id: "smart-dca-plus",
    name: "Smart DCA+",
    does: "buys HBAR with your SaucerSwap test USDC, at most your amount per buy and per day; each hour an AI decision chooses to buy now or wait, always inside the vault's rules",
    asks: "a name (like dca-1), the USDC per buy, the USDC per day (default 2), the days (1 to 30, default 7)",
  },
  {
    id: "threshold-order",
    name: "Threshold order",
    does: "buys HBAR once with your SaucerSwap test USDC when HBAR's price falls your threshold below its price at launch; checked every 30 minutes, no AI",
    asks: "a name (like order-1), the USDC to spend, the drop in % that triggers it (0.1 to 50, default 1), the days (1 to 30, default 7)",
  },
];

export const LAUNCH_TOOL: ToolSpec = {
  type: "function",
  function: {
    name: "launch_agent",
    description:
      "Launch a new online agent for the visitor, with their own wallet, on Hedera testnet. Only when they ask, and only once they gave the name and the amounts (ask for what is missing first). The page first checks our launch relay, then shows a plan card (the budget the vault may spend, the wallet windows, the signatures, their balances); the visitor types the total budget the vault may spend, to confirm, then signs each step in their own wallet. With resume=true, continues a launch that stopped (name optional: the last one). The agent executes the visitor's rule; it recommends nothing.",
    parameters: {
      type: "object",
      properties: {
        template: { type: "string", description: "smart-dca-plus (buys HBAR every hour on an AI decision, within caps) or threshold-order (buys once when HBAR falls a threshold)", enum: ["smart-dca-plus", "threshold-order"] },
        name: { type: "string", description: "The agent's short name, lowercase, like dca-1" },
        maxPerOperation: { type: "string", description: "SaucerSwap test USDC per buy (Smart DCA+) or the order's amount, like \"0.5\"" },
        dailyCap: { type: "string", description: "Smart DCA+ only: USDC per day at most (default \"2\")" },
        days: { type: "string", description: "How many days the agent runs, 1 to 30 (default 7)" },
        thresholdPercent: { type: "string", description: "Threshold order only: the drop in % below the price at launch that triggers the buy, 0.1 to 50 (default 1)" },
        resume: { type: "string", description: "\"true\" to continue a launch that stopped", enum: ["true", "false"] },
      },
      additionalProperties: false,
    },
  },
};

// ---------------------------------------------------------------- les montants

/** Des unités de base en décimal court (`6000000`, 6 → `6` ; `400000` → `0.4`). */
export function units(v: bigint | string, decimals: number): string {
  const n = typeof v === "bigint" ? v : BigInt(v);
  const neg = n < 0n;
  const a = neg ? -n : n;
  const base = 10n ** BigInt(decimals);
  const frac = (a % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${a / base}${frac ? `.${frac}` : ""}`;
}
const usdc = (v: bigint | string) => units(v, 6);
const hbar = (tinybars: bigint | string) => units(tinybars, 8);

/** Le prix d'une décision d'IA du modèle de l'hôte (`AI_DECISION_PRICES` de packages/cli/src/mcp/fleet/plan.ts ; inconnu : le plus cher). */
export function decisionPrice(model: string | null): bigint {
  const known: Record<string, bigint> = { "deepseek/deepseek-v4.1-flash-1017": 15_000n, "z-ai/glm-5.3": 50_000n };
  if (model === null) return 15_000n;
  return Object.hasOwn(known, model) ? known[model]! : 50_000n;
}

// ---------------------------------------------------------------- le relais

export type RelayHealth = { open: true; host: string; aiModel: string | null; room: { canLaunch: boolean; reason: string | null } | null } | { open: false; reason: string };

/**
 * `GET /demo-runner/launch/health[?owner=0.0.x]` : ouvert seulement si le relais a ses sujets et un hôte qui répond ; avec
 * `owner`, la place de ce propriétaire sur l'hôte (plein, ou déjà son agent), pour refuser avant toute fenêtre du wallet.
 */
export async function relayHealth(f: FetchLike, base = LAUNCH_RELAY, owner: string | null = null): Promise<RelayHealth> {
  try {
    const r = await f(`${base}/health${owner !== null && ENTITY.test(owner) ? `?owner=${owner}` : ""}`, { headers: { accept: "application/json" } });
    const j = (await r.json().catch(() => null)) as { configured?: { topics?: unknown; host?: unknown }; host?: { address?: unknown; aiModel?: unknown; owner?: { canLaunch?: unknown; reason?: unknown } | null } | null } | null;
    if (!r.ok || j === null) return { open: false, reason: `our launch relay answered HTTP ${r.status}` };
    if (j.configured?.topics !== true || j.configured.host !== true) return { open: false, reason: "our launch relay is not configured with a fleet host" };
    const address = typeof j.host?.address === "string" && /^0x[0-9a-fA-F]{40}$/.test(j.host.address) ? j.host.address.toLowerCase() : null;
    if (address === null) return { open: false, reason: "the fleet host does not answer our launch relay now" };
    const o = j.host?.owner;
    const room = typeof o?.canLaunch === "boolean" ? { canLaunch: o.canLaunch, reason: typeof o.reason === "string" ? o.reason.slice(0, 300) : null } : null;
    return { open: true, host: address, aiModel: typeof j.host?.aiModel === "string" ? j.host.aiModel : null, room };
  } catch {
    return { open: false, reason: "our launch relay could not be reached" };
  }
}

// ---------------------------------------------------------------- les soldes

/** `associated` : le compte est-il associé au jeton (la liste du mirror node ne montre que les jetons associés) ; null : pas lu. */
export type Balances = { hbarTinybars: bigint | null; tokens: Record<string, bigint | null>; associated?: Record<string, boolean | null> };
export const SAUCER_USDC = "0.0.5449";
export const CIRCLE_USDC = "0.0.429274";

/** Les HBAR et les jetons du plan, lus sur le mirror node public ; null : pas lu (la carte le dit, rien ne bloque). */
export async function readBalances(account: string, tokenIds: readonly string[], f: FetchLike): Promise<Balances> {
  const out: Balances = { hbarTinybars: null, tokens: Object.fromEntries(tokenIds.map((t) => [t, null])), associated: Object.fromEntries(tokenIds.map((t) => [t, null])) };
  if (!ENTITY.test(account)) return out;
  try {
    const r = await f(`${MIRROR_NODE}/api/v1/accounts/${account}?transactions=false`, { headers: { accept: "application/json" } });
    if (!r.ok) return out;
    const j = (await r.json()) as { balance?: { balance?: unknown; tokens?: unknown } };
    if (typeof j.balance?.balance === "number" && Number.isSafeInteger(j.balance.balance)) out.hbarTinybars = BigInt(j.balance.balance);
    const list = Array.isArray(j.balance?.tokens) ? (j.balance.tokens as Array<{ token_id?: unknown; balance?: unknown }>) : null;
    if (list) for (const t of tokenIds) {
      const hit = list.find((x) => x.token_id === t);
      out.tokens[t] = hit && typeof hit.balance === "number" && Number.isSafeInteger(hit.balance) ? BigInt(hit.balance) : 0n;
      // Absent from the list: not associated (review of PR #132, PR132-1), so an approval would revert; the launch associates it first.
      out.associated![t] = hit !== undefined;
    }
  } catch {
    // pas lu : la carte le dit
  }
  return out;
}

/**
 * À peu près les frais des transactions du propriétaire, en plus des HBAR de l'agent (ESTIMATED, gaz de Hedera testnet). Mesuré
 * le 5/12 (contrôle du lancement, LAUNCH-2) : 15,15 HBAR (le coffre 8,85, l'association 2,49, deux autorisations 1,25 chacune,
 * l'envoi 1,05, l'enregistrement 0,26) ; on en dit 18 (la revue de la PR n° 132 aussi, PR132-6), une association du compte
 * à un jeton comprise, pour que « assez » soit vrai.
 */
export const OWNER_FEES_TINYBARS = 1_800_000_000n;

// ---------------------------------------------------------------- la carte du plan

/** `name` : ce que le visiteur tape pour allumer le bouton, le budget total (I15, comme `fleet_launch`). */
export type LaunchCard = { title: string; lines: string[]; name: string; ok: string; skip: string };

/** Les fenêtres du wallet d'un plan, dans l'ordre (les mêmes que `runLaunch`). */
export function walletWindows(plan: LaunchPlan, notAssociated: readonly string[] = []): string[] {
  const allowances = [BigInt(plan.budget.saucer) > 0n ? "SaucerSwap test USDC" : null, BigInt(plan.budget.circle) > 0n ? "Circle test USDC" : null].filter((x): x is string => x !== null);
  return [...notAssociated.map((t) => `associate your account with ${t}`), "create your vault", "let the vault hold its tokens", ...allowances.map((t) => `allow the vault to spend your ${t}`), `send the agent its ${hbar(plan.budget.hbarTinybars)} HBAR`, "register the agent in your vault"];
}

const TOKEN_LABEL: Record<string, string> = { "0.0.5449": "SaucerSwap test USDC", "0.0.429274": "Circle test USDC" };

/** La carte montrée avant toute signature : le modèle, le budget, les fenêtres, les signatures, les soldes. */
export function launchCard(plan: LaunchPlan, o: { balances: Balances | null; resumeFrom?: string | null; endsAt?: number | null; bornUntil?: string | null }): LaunchCard {
  const t = LAUNCH_TEMPLATES.find((x) => x.id === plan.template)!;
  const lines: string[] = [];
  if (plan.template === "threshold-order") {
    lines.push(`${t.name}: buys HBAR once with ${usdc(plan.maxPerOp)} SaucerSwap test USDC when HBAR's price falls ${(plan.params.thresholdBps ?? 0) / 100} % below its price at launch; it checks every 30 minutes, for ${plan.days} day${plan.days === 1 ? "" : "s"}, with no AI.`);
    lines.push(`Budget your vault may spend: ${usdc(plan.maxPerOp)} SaucerSwap test USDC, once. Your allowance to the vault: ${usdc(plan.budget.saucer)} SaucerSwap test USDC. The agent's fees: ${hbar(plan.budget.hbarTinybars)} HBAR.`);
  } else {
    lines.push(`${t.name}: ${t.does}.`);
    const turns = Math.ceil(86_400 / plan.turnSeconds);
    lines.push(`Budget your vault may spend: ${usdc(plan.maxPerOp)} SaucerSwap test USDC per buy, ${usdc(plan.dailyCap)} per day, for ${plan.days} day${plan.days === 1 ? "" : "s"}. Your allowances to the vault: ${usdc(plan.budget.saucer)} SaucerSwap test USDC${BigInt(plan.budget.circle) > 0n ? ` and ${usdc(plan.budget.circle)} Circle test USDC` : ""}. The agent's fees: ${hbar(plan.budget.hbarTinybars)} HBAR.`);
    lines.push(plan.aiModel
      ? `AI decisions: up to ${turns} a day from ${plan.aiModel}, paid from the vault in Circle test USDC, at most ${usdc(plan.topUpDailyCap)} a day (the decisions plus a 10 % margin).`
      : "No AI: the agent buys on its rule alone.");
  }
  const notAssociated = Object.entries(o.balances?.associated ?? {}).filter(([, a]) => a === false).map(([id]) => TOKEN_LABEL[id] ?? id);
  const windows = walletWindows(plan, notAssociated);
  lines.push(`Your wallet opens ${windows.length} windows on Hedera testnet, paid in HBAR by you: ${windows.join("; ")}. It also signs 3 messages that send nothing: the orders topic, the rules, the agent's birth.`);
  lines.push(...balanceLines(plan, o.balances));
  lines.push("Hedera testnet only; the agent executes your rule, it recommends nothing. Your USDC stays on your own account, spent only by the vault within these caps; pause, resume or stop it here at any time.");
  if (o.resumeFrom) lines.push(`This launch stopped at: ${o.resumeFrom}. The steps already done are not done again.`);
  if (o.endsAt) lines.push(`The vault's rules end at ${new Date(o.endsAt * 1000).toISOString().replace(/:\d\d\.\d{3}Z$/, " UTC").replace("T", " ")}.`);
  if (o.bornUntil) lines.push(`The agent born for this launch waits for its HBAR until ${o.bornUntil.replace(/:\d\d(\.\d{3})?Z$/, " UTC").replace("T", " ")}; after that it is born again (one more signature), and nothing is sent to the old one.`);
  // I15, as fleet_launch: the visitor types the total budget, so the typed text binds the amount (review of PR #132, PR132-3).
  const budget = usdc(plan.budget.saucer);
  lines.push(`To confirm, type the total budget your vault may spend, ${budget} (SaucerSwap test USDC), to enable the button.`);
  return { title: `${o.resumeFrom ? "Resume the launch of" : "Launch"} ${plan.name} (${t.name})`, lines, name: budget, ok: "Launch, sign in your wallet", skip: "Cancel" };
}

/** Ce que les soldes disent : ce qui manque, avec l'endroit du robinet ; rien ne bloque (une autorisation ne demande pas le solde). */
export function balanceLines(plan: LaunchPlan, b: Balances | null): string[] {
  if (b === null || b.hbarTinybars === null) return ["Your balances could not be read on Hedera's mirror node now; the launch does not need them, the agent's buys do."];
  const out: string[] = [];
  const needHbar = BigInt(plan.budget.hbarTinybars) + OWNER_FEES_TINYBARS;
  out.push(b.hbarTinybars >= needHbar
    ? `Your HBAR: ${hbar(b.hbarTinybars)}, enough for the agent's ${hbar(plan.budget.hbarTinybars)} and the fees (about ${hbar(OWNER_FEES_TINYBARS)}).`
    : `Your HBAR: ${hbar(b.hbarTinybars)}; the agent's ${hbar(plan.budget.hbarTinybars)} and the fees need about ${hbar(needHbar)}. Get test HBAR at the Hedera portal's faucet (portal.hedera.com) first.`);
  const wants: Array<[string, string, bigint, string]> = [
    [SAUCER_USDC, "SaucerSwap test USDC", BigInt(plan.budget.saucer), "swap test HBAR for it on SaucerSwap's testnet app"],
    [CIRCLE_USDC, "Circle test USDC", BigInt(plan.budget.circle), "get some at Circle's faucet (faucet.circle.com, Hedera testnet)"],
  ];
  for (const [id, label, want, where] of wants) {
    if (want <= 0n) continue;
    const have = b.tokens[id] ?? null;
    if (b.associated?.[id] === false) {
      out.push(`Your account is not associated with ${label} (${id}) yet, so it holds none and cannot allow it: the launch first opens one more wallet window to associate it (HIP-719, a few cents of HBAR), then the allowance. The vault can only spend what your account will hold: ${where}.`);
      continue;
    }
    if (have === null) out.push(`Your ${label} (${id}): not read now.`);
    else if (have >= want) out.push(`Your ${label} (${id}): ${usdc(have)}, enough for the whole allowance.`);
    else out.push(`Your ${label} (${id}): ${usdc(have)}, less than the ${usdc(want)} allowed. The allowance works without it, but the vault can only spend what your account holds: ${where}.`);
  }
  return out;
}

// ---------------------------------------------------------------- l'état gardé

export type KeyStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export const launchKey = (account: string, name: string) => `${BRAND.name}-launch-${account}-${name}`;
export const lastLaunchKey = (account: string) => `${BRAND.name}-launch-last-${account}`;

export function saveLaunch(store: KeyStore | null, s: LaunchState): void {
  try {
    store?.setItem(launchKey(s.owner.account, s.plan.name), JSON.stringify(s));
    store?.setItem(lastLaunchKey(s.owner.account), s.plan.name);
  } catch {
    // plein ou refusé : la reprise ne sera pas possible, le lancement continue
  }
}

/** L'état gardé d'un lancement de ce compte (le dernier sans nom) ; null s'il n'y en a pas ou s'il est mal formé. */
export function loadLaunch(store: KeyStore | null, account: string, name?: string | null): LaunchState | null {
  try {
    const n = name ?? store?.getItem(lastLaunchKey(account)) ?? null;
    if (!n || !NAME.test(n)) return null;
    const raw = store?.getItem(launchKey(account, n));
    if (!raw) return null;
    const s = JSON.parse(raw) as LaunchState;
    if (s?.v !== 1 || s.owner?.account !== account || s.plan?.name !== n || !Array.isArray(s.done) || typeof s.txs !== "object") return null;
    return s;
  } catch {
    return null;
  }
}

/** Le verrou d'un lancement en cours (un onglet à la fois), et sa durée, renouvelée à chaque étape. */
export const launchLockKey = (account: string, name: string) => `${BRAND.name}-launch-lock-${account}-${name}`;
export const LAUNCH_LOCK_MS = 3 * 60_000;

/** L'état d'un agent vivant de ce propriétaire avec ce nom, lu sur notre indexeur (`/api/fleet?owner=`) ; null : aucun, ou pas lu. */
export async function liveAgentNamed(f: FetchLike, account: string, name: string): Promise<string | null> {
  try {
    const r = await f(`/api/fleet?owner=${account}`, { headers: { accept: "application/json" } });
    if (!r.ok) return null;
    const j = (await r.json().catch(() => null)) as { agents?: Array<{ name?: unknown; state?: unknown }> } | null;
    const hit = (j?.agents ?? []).find((a) => a.name === name && a.state !== "stopped");
    return hit ? (typeof hit.state === "string" ? hit.state.slice(0, 20) : "live") : null;
  } catch {
    return null;
  }
}

/** Le stockage local du navigateur, s'il y en a un. */
export function browserLaunchStore(): KeyStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- les lignes des étapes

export type StepRow = { id: StepId; label: string; status: "todo" | "run" | "done" | "failed"; links: Array<{ text: string; href: string }> };
export type LaunchView = { name: string; owner: string; steps: StepRow[]; error?: string; end?: { page: string; journalTopic: string; agentAccount: string; certificate: string } };

const txLink = (tx: string): string | null =>
  /^0x[0-9a-fA-F]{64}$/.test(tx) ? `${HASHSCAN}/transaction/${tx}` : /^0\.0\.\d+-\d+-\d+$/.test(tx) ? `${HASHSCAN}/transaction/${tx}` : null;

/** Les lignes des onze étapes, telles que l'état les dit (et l'étape en cours ou tombée). */
export function launchView(lib: Pick<typeof LaunchLib, "STEPS" | "STEP_LABELS">, s: LaunchState, current: { step: StepId; status: "run" | "failed" } | null = null): LaunchView {
  const steps = lib.STEPS.map((id): StepRow => {
    const done = s.done.includes(id);
    const links = (s.txs[id] ?? []).flatMap((tx, k, all) => {
      const href = txLink(tx);
      return href ? [{ text: all.length > 1 ? `tx ${k + 1}` : "tx", href }] : [];
    });
    if (id === "topic" && s.ordersTopic) links.push({ text: s.ordersTopic, href: `${HASHSCAN}/topic/${s.ordersTopic}` });
    if (id === "vault" && s.vault) links.push({ text: "vault", href: `${HASHSCAN}/contract/${s.vault.address}` });
    if (id === "active" && s.active) links.push({ text: `journal ${s.active.journalTopic}`, href: `${HASHSCAN}/topic/${s.active.journalTopic}` });
    const status = done ? "done" : current?.step === id ? current.status : "todo";
    return { id, label: lib.STEP_LABELS[id], status, links };
  });
  return { name: s.plan.name, owner: s.owner.account, steps };
}

// ---------------------------------------------------------------- l'outil

export type LaunchHost = {
  wallet(): ChatWallet | null;
  provider(): Eip1193 | null;
  fetch: FetchLike;
  /** src/lib/launch.ts, chargé à la demande. */
  lib(): Promise<typeof LaunchLib>;
  /** `readAdmission` de @/ai/sealed (les relais publics de Hedera). */
  readAdmission(registry: string, address: string, role: string): Promise<Admission>;
  registry?: string;
  factory?: string;
  relayBase?: string;
  store: KeyStore | null;
  /** Montre la carte du plan ; true seulement quand le nom tapé correspond et que le visiteur a cliqué le bouton. */
  confirm(card: LaunchCard): Promise<boolean>;
  /** Les lignes des étapes, à chaque changement. */
  progress?(v: LaunchView): void;
  /** Pour les tests : l'horloge, l'attente, le nonce, les essais de reçu. */
  deps?: Partial<Pick<LaunchDeps, "now" | "sleep" | "nonce" | "receiptTries">>;
};

const MAX = 12_000;
const out = (v: unknown) => {
  const s = JSON.stringify(v);
  return s.length > MAX ? `${s.slice(0, MAX)}… (cut)` : s;
};
const fail = (shown: string, message: string, extra: Record<string, unknown> = {}): ToolResult => ({ shown, content: out({ ok: false, message, ...extra }) });

export type LaunchArgs = { resume: boolean; name: string | null; template: LaunchTemplate | null; maxPerOperation: string | null; dailyCap: string | null; days: number | null; thresholdPercent: number | null };

/** Les arguments de l'outil (ou de `/launch`), lus sans rien inventer. */
export function parseLaunchArgs(raw: string): LaunchArgs {
  let j: Record<string, unknown> = {};
  try {
    const v = JSON.parse(raw || "{}") as unknown;
    if (typeof v === "object" && v !== null && !Array.isArray(v)) j = v as Record<string, unknown>;
  } catch {
    j = {};
  }
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : null);
  const t = text(j.template)?.toLowerCase() ?? null;
  const template: LaunchTemplate | null = t === null ? null : /^(smart-?dca|dca)/.test(t) ? "smart-dca-plus" : /^(threshold|order)/.test(t) ? "threshold-order" : null;
  const num = (v: unknown) => {
    const s = text(v);
    return s !== null && /^\d+(?:\.\d+)?$/.test(s) ? Number(s) : null;
  };
  return {
    resume: j.resume === true || text(j.resume) === "true",
    name: text(j.name)?.toLowerCase() ?? null,
    template,
    maxPerOperation: text(j.maxPerOperation),
    dailyCap: text(j.dailyCap),
    days: num(j.days),
    thresholdPercent: num(j.thresholdPercent),
  };
}

/**
 * L'outil `launch_agent` (et `/launch`) : la santé du relais, le wallet, le plan, sa carte et le nom tapé, puis les
 * étapes signées par le wallet du visiteur. Rien n'est signé avant le bouton de la carte.
 */
export async function runLaunchTool(rawArgs: string, host: LaunchHost): Promise<ToolResult> {
  const args = parseLaunchArgs(rawArgs);
  const nowMs = host.deps?.now ?? (() => Date.now());
  const base = host.relayBase ?? LAUNCH_RELAY;
  // 1. le relais d'abord : sans hôte, aucune fenêtre ne s'ouvre
  const health = await relayHealth(host.fetch, base);
  if (!health.open) return fail("browser launches are closed right now: nothing signed", `${LAUNCH_CLOSED} (${health.reason}.)`, { closed: true, terminal: TERMINAL_WAY });
  // 2. le wallet du chat
  const w = host.wallet();
  const p = host.provider();
  if (!p) return fail("this browser has no wallet: nothing signed", NO_BROWSER_WALLET, { noBrowserWallet: true, terminal: TERMINAL_WAY });
  if (!w) return fail("no wallet connected: nothing signed", NO_WALLET, { connectWallet: true });
  if (w.reading) return fail("your Hedera account is still being read", "The wallet's Hedera account is still being read on Hedera's mirror node: ask again in a moment. Nothing was signed.");
  if (w.accountFailed) return fail("your Hedera account could not be read now", "The wallet's Hedera account could not be read on Hedera's mirror node right now (Retry in the chat's header). Nothing was signed.");
  if (!w.account) return fail("the connected address has no Hedera account", `The wallet ${w.address} has no Hedera testnet account yet: get test HBAR at the Hedera portal's faucet (portal.hedera.com), which creates it. Nothing was signed.`);
  if (w.wrongChain) return fail("your wallet is on another network: nothing signed", "The visitor's wallet is on another network: switch it to Hedera testnet with the Switch to Hedera testnet button in the chat's header, then ask again. Nothing was signed.");
  const account = w.account;

  let lib: typeof LaunchLib;
  try {
    lib = await host.lib();
  } catch {
    return fail("could not load the launch part of the page", "This browser could not load the launch part of the page. Nothing was signed.");
  }

  // 3. le plan : un nouveau, ou celui gardé d'un lancement arrêté
  let state: LaunchState;
  let resumeFrom: string | null = null;
  if (args.resume) {
    const kept = loadLaunch(host.store, account, args.name);
    if (!kept) return fail("no stopped launch to resume", `No stopped launch${args.name ? ` of ${args.name}` : ""} is kept in this browser for ${account}. Start one with /launch. Nothing was signed.`);
    const next = lib.nextStep(kept);
    if (next === null) return { shown: `${kept.plan.name} is already launched`, href: `/agents/${kept.plan.name}?owner=${account}`, content: out({ ok: true, alreadyDone: true, message: `${kept.plan.name} was launched already: nothing is left to sign.`, page: `/agents/${kept.plan.name}?owner=${account}` }) };
    if (kept.owner.address.toLowerCase() !== w.address.toLowerCase()) return fail("the stopped launch belongs to another address", `The stopped launch of ${kept.plan.name} was started by ${kept.owner.address}; this wallet signs as ${w.address}. Connect that wallet to resume it. Nothing was signed.`);
    // Review of PR #132 (PR132-5): before the vault, the host and the rules are checked again (a redeployed host, today's
    // floors and an end date counted from now); once the vault exists its rules are fixed, so an end that is near refuses.
    if (!kept.done.includes("vault") && kept.pending?.vault === undefined) {
      kept.done = kept.done.filter((s) => s !== "host" && s !== "rules");
      delete kept.host;
      delete kept.rules;
    } else if (kept.rules && kept.rules.endsAt * 1000 < nowMs() + 10 * 60_000) {
      return fail("this launch's rules end too soon", `The vault of ${kept.plan.name} ends its rules at ${new Date(kept.rules.endsAt * 1000).toISOString()}, in less than 10 minutes: an agent would have nothing to do. Start a new launch with another name. Nothing was signed.`);
    }
    state = kept;
    resumeFrom = lib.STEP_LABELS[lib.nextStep(kept) ?? next];
  } else {
    if (!args.template || !args.name || !args.maxPerOperation) {
      const missing = [!args.template && "the template (smart-dca-plus or threshold-order)", !args.name && "the agent's name (like dca-1)", !args.maxPerOperation && "the USDC per operation"].filter(Boolean).join(", ");
      return fail(`asked to launch without ${missing}`, `To plan a launch, give ${missing}. ${LAUNCH_TEMPLATES.map((t) => `${t.name} (${t.id}) asks ${t.asks}.`).join(" ")} Nothing was signed.`, { templates: LAUNCH_TEMPLATES });
    }
    const kept = loadLaunch(host.store, account, args.name);
    // La ligne du fil est « shown. message » : shown ne répète pas le message (contrôle du lancement, LAUNCH-5).
    if (kept && lib.nextStep(kept) !== null) return fail("name in use by a stopped launch", `A launch of ${args.name} stopped at "${lib.STEP_LABELS[lib.nextStep(kept)!]}": ${RESUME_HINT}, or choose another name. Nothing was signed.`);
    if (kept) return fail("name already used", `${args.name} was launched already from this browser: choose another name. Nothing was signed.`);
    // La place sur l'hôte, avant la carte et toute fenêtre du wallet (revue de la PR n° 130, PR130-2).
    const room = await relayHealth(host.fetch, base, account);
    if (room.open && room.room?.canLaunch === false) {
      return fail("the fleet host cannot take this launch now: nothing signed", `The fleet host cannot take this launch now${room.room.reason ? ` (${room.room.reason})` : ""}. Nothing was signed. Stop one of your agents first, or try again later. ${TERMINAL_WAY}`, { hostFull: true });
    }
    // A live agent of this owner with this name (launched from OpenCode, Claude Code or another browser): the host would refuse
    // it after the paid steps, and the indexer would hide the older one (review of PR #132, PR132-4).
    const live = await liveAgentNamed(host.fetch, account, args.name);
    if (live !== null) return fail("name already live", `You already have an agent named ${args.name} (${live}): choose another name, or stop that one first. Nothing was signed.`, { nameLive: true });
    const input: LaunchPlanInput = {
      template: args.template,
      name: args.name,
      maxPerOperation: args.maxPerOperation,
      ...(args.dailyCap ? { dailyCap: args.dailyCap } : {}),
      ...(args.days !== null ? { days: args.days } : {}),
      ...(args.template === "smart-dca-plus" && health.aiModel ? { aiModel: health.aiModel, aiDecisionPrice: decisionPrice(health.aiModel) } : {}),
      ...(args.template === "threshold-order" && args.thresholdPercent !== null ? { thresholdBps: Math.round(args.thresholdPercent * 100) } : {}),
    };
    let plan: LaunchPlan;
    try {
      plan = lib.planLaunch(input);
    } catch (e) {
      return fail(`could not plan ${args.name}`, `${e instanceof Error ? e.message : "This plan is not valid."} Nothing was signed.`);
    }
    state = lib.newLaunch(plan, { address: w.address.toLowerCase() as `0x${string}`, account });
  }

  // 4. la carte, avec les soldes ; le nom tapé, puis le bouton
  const plan = state.plan;
  const tokens = [BigInt(plan.budget.saucer) > 0n ? SAUCER_USDC : null, BigInt(plan.budget.circle) > 0n ? CIRCLE_USDC : null].filter((x): x is string => x !== null);
  const balances = await readBalances(account, tokens, host.fetch);
  const card = launchCard(plan, {
    balances,
    resumeFrom,
    endsAt: state.rules?.endsAt ?? null,
    bornUntil: state.born && !state.done.includes("funded") ? state.born.activateBefore : null,
  });
  const yes = await host.confirm(card).catch(() => false);
  if (!yes) return { shown: `${args.resume ? "resume of" : "launch of"} ${plan.name}: cancelled by you, nothing signed`, content: out({ ok: false, cancelled: true, message: "The visitor chose Cancel on the plan card: nothing was signed or sent." }) };

  // 5. le propriétaire relu (son compte, une seule clé ECDSA), puis les étapes
  if (!args.resume) {
    try {
      const owner = await lib.ownerOf({ wallet: p, fetch: host.fetch });
      if (owner.account !== account) return fail("the wallet's account changed", `The wallet now signs for ${owner.account}, not ${account}. Nothing was signed.`);
      state.owner = owner;
    } catch (e) {
      return fail("the wallet cannot launch", `${e instanceof Error ? e.message : "The wallet could not be read."} Nothing was signed.`);
    }
  }
  // One tab at a time per launch (review of PR #132, PR132-2): a second tab would send the same transactions again.
  const lock = launchLockKey(account, plan.name);
  const held = Number(host.store?.getItem(lock) ?? 0);
  if (Number.isFinite(held) && held > nowMs()) return fail("this launch is running in another tab", `The launch of ${plan.name} is running in another tab or window of this browser: finish it there (or wait ${Math.ceil((held - nowMs()) / 60_000)} minutes). Nothing was signed.`);
  const hold = () => {
    try {
      host.store?.setItem(lock, String(nowMs() + LAUNCH_LOCK_MS));
    } catch {
      // stockage refusé : pas de verrou
    }
  };
  const release = () => {
    try {
      host.store?.removeItem(lock);
    } catch {
      // idem
    }
  };
  hold();
  saveLaunch(host.store, state);
  const deps: LaunchDeps = {
    wallet: p,
    fetch: host.fetch,
    readAdmission: host.readAdmission,
    registry: host.registry ?? REGISTRY_ADDRESS,
    factory: host.factory ?? FACTORY_ADDRESS,
    relayBase: base,
    ...(host.deps ?? {}),
  };
  host.progress?.(launchView(lib, state));
  try {
    await lib.runLaunch(state, deps, (s, step, status) => {
      saveLaunch(host.store, s);
      hold();
      host.progress?.(launchView(lib, s, status === "start" && !s.done.includes(step) ? { step, status: "run" } : null));
    });
  } catch (e) {
    saveLaunch(host.store, state);
    release();
    const step = e instanceof lib.LaunchError && e.step !== "plan" ? e.step : lib.nextStep(state);
    const rejected = e instanceof lib.LaunchError && e.rejected;
    const why = rejected ? `You refused in your wallet: nothing more is sent; ${RESUME_HINT}.` : `${e instanceof Error ? e.message : "This step failed."} Nothing after it was sent; ${RESUME_HINT}.`;
    const v = launchView(lib, state, step ? { step, status: "failed" } : null);
    host.progress?.({ ...v, error: why });
    return {
      shown: `launch of ${plan.name} stopped at ${step ? `"${lib.STEP_LABELS[step]}"` : "a step"}${rejected ? ": refused in your wallet" : ""}`,
      ...(lastLink(v) ? { href: lastLink(v)! } : {}),
      content: out({ ok: false, stoppedAt: step, rejected, message: why, done: state.done, resume: "/launch resume" }),
    };
  }
  release();
  const page = `/agents/${plan.name}?owner=${account}`;
  const v = launchView(lib, state);
  const end = { page, journalTopic: state.active?.journalTopic ?? "", agentAccount: state.active?.account ?? "", certificate: "signed by the fleet host admitted on Hedera, for your vault and your rules (checked in this browser)" };
  host.progress?.({ ...v, end });
  return {
    shown: `launched ${plan.name}, signed in your wallet`,
    href: page,
    content: out({
      ok: true,
      agent: plan.name,
      template: plan.template,
      page,
      agentAccount: state.active?.account ?? null,
      journalTopic: state.active?.journalTopic ?? null,
      vault: state.vault?.address ?? null,
      birthCertificate: "verified: signed by the admitted fleet host, for this vault and these rules",
      transactions: v.steps.flatMap((r) => r.links.map((l) => ({ step: r.label, link: l.href }))),
      note: "list_my_agents shows it once our indexer reads it (a few seconds).",
    }),
  };
}

const lastLink = (v: LaunchView): string | null => [...v.steps].reverse().flatMap((r) => r.links.filter((l) => l.href.includes("/transaction/"))).at(0)?.href ?? null;
