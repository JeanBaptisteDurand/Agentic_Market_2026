// Les agents du visiteur, commandés depuis le chat de Sealy avec son propre wallet (5/12 au soir, JB : « les agents
// contrôlables directement depuis le chat de Sealy »). Des outils du modèle : `list_my_agents` et `agent_status`
// (lectures de l'indexeur, `/api/fleet?owner=<0.0.x>`), puis `pause_agent`, `resume_agent` et `stop_agent`, signés par le
// wallet du visiteur, jamais par nous :
// - pause et reprise sont `pause()` et `unpause()` du coffre de l'agent (contracts/src/AgentVault.sol : `pause` par le
//   propriétaire ou la Sentinelle, `unpause` et `kill` par le propriétaire seulement) ;
// - l'arrêt est `kill()`, puis les deux autorisations HIP-336 du propriétaire au coffre remises à 0 par un `approve(vault,
//   0)` ERC-20 sur l'adresse EVM de chaque jeton (la façade des jetons de Hedera, HIP-218/376). Le `spender` est
//   l'adresse EVM propre du coffre, lue sur le mirror node (`evm_address` du contrat) : un coffre naît d'un CREATE de la
//   fabrique, son adresse n'est pas la forme « longue en zéros » de son 0.0.x, que le service des jetons refuse comme
//   spender (INVALID_ALLOWANCE_SPENDER_ID ; docs/how-its-made.md). Le coffre ne garde jamais d'argent : celui du
//   propriétaire reste sur son compte, sous les autorisations HIP-336. C'est ce que fait
//   `fleet_stop` (packages/cli/src/mcp/fleet/tools.ts), puis l'ordre `stop` sur HCS (LAUNCH-4, 6/12) : pour un agent
//   lancé depuis le navigateur, son sujet d'ordres est un sujet de notre relais (son mémo, lu sur le mirror node), le
//   wallet signe l'ordre (EIP-191, sans frais) et le relais le poste (`sendOrder` de src/lib/launch.ts) : l'hôte arrête
//   l'agent tout de suite. Pour un agent lancé d'OpenCode ou de Claude Code, l'ordre se poste de là (`fleet_stop`) ;
//   le coffre tué suffit de toute façon à tout arrêter (I8), l'hôte le lit à son tour suivant.
// Chaque commande montre d'abord une carte dans le chat (l'agent, l'action, ce qu'elle change, « Sign in your wallet »),
// puis la fenêtre du wallet lui-même. Un agent qu'un autre compte possède (la flotte de démo de 0.0.11735548) reste en
// lecture seule. Depuis le 5/12 (23 h 10), un agent se lance aussi d'ici, avec le wallet du visiteur : l'outil
// `launch_agent` (src/ai/launchChat.ts : la carte du plan, le nom tapé, puis les étapes de src/lib/launch.ts) ; OpenCode
// et Claude Code le font toujours (`/sealy-agents`). Tests : test/chatpage.test.ts (un faux wallet EIP-1193, un faux
// indexeur) et test/chatlaunch.test.tsx.
import type { ToolResult, ToolSpec } from "@/ai/tools";
import { LAUNCH_TOOL, runLaunchTool, type LaunchHost } from "@/ai/launchChat";
import { BRAND } from "@/lib/brand";
import { MIRROR_NODE, isUserRejection, sendCall, walletRead, type Eip1193, type SentCall, type WalletCall } from "@/lib/wallet";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const ENTITY = /^0\.0\.\d{1,12}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const AMOUNT = /^\d+(?:\.\d{1,18})?$/;
const STATES = ["starting", "running", "paused", "stopped", "error", "offline"] as const;
type RunState = (typeof STATES)[number];

/** L'adresse EVM « longue en zéros » d'une entité `0.0.n` (COMMON.md). */
export const longZero = (entity: string): string => `0x${BigInt(entity.split(".")[2] ?? "0").toString(16).padStart(40, "0")}`;

export type AgentToken = { tokenId: string; symbol: string; address: string; spentToday: string; dailyCap: string; maxPerOperation: string; allowanceLeft: string | null };
export type ChatAgent = {
  name: string;
  template: string;
  aiModel: string | null;
  state: RunState;
  account: string;
  /**
   * L'adresse du coffre telle que l'indexeur la donne (son 0.0.x en forme longue, ou son adresse) ; null pour un agent
   * sans coffre. Avant de signer, `runAgentTool` la remplace par l'adresse EVM propre du coffre, lue sur le mirror node.
   */
  vault: string | null;
  vaultId: string | null;
  /** `isStopped` de l'indexeur : le coffre est tué ou passé sa date de fin ; null si l'indexeur ne le dit pas. */
  vaultStopped: boolean | null;
  tokens: AgentToken[];
  lastAction: { text: string; at: string; link: string | null } | null;
  pausedBy: "owner" | "sentinel" | null;
  owner: string;
  page: string;
  /** Le sujet HCS des ordres de l'agent (`ordersTopic` de l'indexeur) ; null s'il ne le dit pas. */
  ordersTopic: string | null;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 200): string | null => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);

/** `GET /api/fleet?owner=<0.0.x>` réduit à ce que le chat montre et signe ; un agent mal formé est ignoré, jamais inventé. */
export function parseChatFleet(json: unknown): { owner: string; agents: ChatAgent[] } {
  if (!isObj(json) || typeof json.owner !== "string" || !ENTITY.test(json.owner) || !Array.isArray(json.agents)) throw new Error("fleet: not in the expected shape");
  const owner = json.owner;
  const agents: ChatAgent[] = [];
  for (const a of json.agents) {
    if (!isObj(a)) continue;
    const name = str(a.name, 32);
    const state = STATES.find((s) => s === a.state);
    const account = typeof a.account === "string" && ENTITY.test(a.account) ? a.account : null;
    if (!name || !NAME.test(name) || !state || !account) continue;
    const v = a.vault;
    const vault = typeof v === "string" && ENTITY.test(v) ? longZero(v) : typeof v === "string" && ADDRESS.test(v) ? v.toLowerCase() : null;
    const tokens: AgentToken[] = [];
    const budget = isObj(a.budget) && Array.isArray(a.budget.tokens) ? a.budget.tokens : [];
    for (const t of budget) {
      if (!isObj(t) || typeof t.tokenId !== "string" || !ENTITY.test(t.tokenId)) continue;
      const amt = (x: unknown) => (typeof x === "string" && AMOUNT.test(x) ? x : "0");
      tokens.push({ tokenId: t.tokenId, symbol: str(t.symbol, 24) ?? t.tokenId, address: longZero(t.tokenId), spentToday: amt(t.spentToday), dailyCap: amt(t.dailyCap), maxPerOperation: amt(t.maxPerOperation), allowanceLeft: typeof t.allowanceLeft === "string" && AMOUNT.test(t.allowanceLeft) ? t.allowanceLeft : null });
    }
    const last = isObj(a.lastAction) && str(a.lastAction.text, 80) && str(a.lastAction.at, 40) ? { text: a.lastAction.text as string, at: a.lastAction.at as string, link: typeof a.lastAction.link === "string" && a.lastAction.link.startsWith("https://hashscan.io/") ? a.lastAction.link : null } : null;
    agents.push({
      name,
      template: str(a.template, 40) ?? "agent",
      aiModel: str(a.aiModel, 40),
      state,
      account,
      vault,
      vaultId: typeof v === "string" && ENTITY.test(v) ? v : null,
      vaultStopped: typeof a.isStopped === "boolean" ? a.isStopped : null,
      tokens,
      lastAction: last,
      pausedBy: a.pausedBy === "owner" || a.pausedBy === "sentinel" ? a.pausedBy : null,
      owner,
      page: `/agents/${name}?owner=${owner}`,
      ordersTopic: typeof a.ordersTopic === "string" && ENTITY.test(a.ordersTopic) ? a.ordersTopic : null,
    });
  }
  return { owner, agents };
}

export async function readChatFleet(owner: string, f: FetchLike): Promise<{ owner: string; agents: ChatAgent[] }> {
  if (!ENTITY.test(owner)) throw new Error("not a Hedera account");
  const r = await f(`/api/fleet?owner=${owner}`, { headers: { accept: "application/json" } });
  if (!r.ok) throw new Error(`our indexer answered HTTP ${r.status}`);
  return parseChatFleet(await r.json());
}

// ---------------------------------------------------------------- les appels signés

/** Les sélecteurs (les quatre premiers octets de keccak256 de la signature ; vérifiés contre viem dans le test). */
export const SELECTOR = { pause: "0x8456cb59", unpause: "0x3f4ba83a", kill: "0x41c0e1b5", owner: "0x8da5cb5b", approve: "0x095ea7b3", isStopped: "0x3f683b6a" } as const;
const word = (hexNo0x: string) => hexNo0x.toLowerCase().padStart(64, "0");
/** `approve(spender, 0)` d'ERC-20. */
export const approveZero = (spender: string): `0x${string}` => `${SELECTOR.approve}${word(spender.slice(2))}${word("0")}`;

export type Control = "pause" | "resume" | "stop";
/** Les jetons dont l'arrêt remet l'autorisation à 0 quand l'indexeur n'en montre aucun : l'USDC de SaucerSwap, puis celui de Circle. */
export const DEFAULT_TOKENS = [{ tokenId: "0.0.5449", symbol: "USDC (SaucerSwap)" }, { tokenId: "0.0.429274", symbol: "USDC (Circle)" }] as const;

export type PlannedCall = WalletCall & { what: string };

/**
 * L'adresse EVM propre d'un coffre, lue sur le mirror node public (`/api/v1/contracts/<0.0.x ou adresse>`, son
 * `evm_address`) ; null si la lecture échoue ou si la réponse n'a pas la forme attendue.
 */
export async function vaultEvmAddress(a: Pick<ChatAgent, "vault" | "vaultId">, f: FetchLike): Promise<string | null> {
  const id = a.vaultId ?? a.vault;
  if (!id || !(ENTITY.test(id) || ADDRESS.test(id))) return null;
  try {
    const r = await f(`${MIRROR_NODE}/api/v1/contracts/${id}`, { headers: { accept: "application/json" } });
    if (!r.ok) return null;
    const j = (await r.json()) as unknown;
    const evm = isObj(j) ? j.evm_address : null;
    if (typeof evm !== "string" || !ADDRESS.test(evm)) return null;
    // le mirror node nomme le même contrat : son 0.0.x, quand on l'a demandé par son 0.0.x
    if (a.vaultId && typeof (j as Record<string, unknown>).contract_id === "string" && (j as Record<string, unknown>).contract_id !== a.vaultId) return null;
    return evm.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Les transactions d'une commande, dans l'ordre : le coffre d'abord (la vraie barrière), puis les autorisations.
 * `a.vault` doit être l'adresse EVM propre du coffre (`vaultEvmAddress`) : c'est le `spender` des autorisations.
 * `killed` : le coffre est déjà arrêté ; l'arrêt ne remet alors que les autorisations à 0 (aucune si `allowancesZero`).
 */
export function controlCalls(action: Control, a: ChatAgent, killed = false, allowancesZero = false): PlannedCall[] {
  if (!a.vault) return [];
  if (action === "stop" && killed && allowancesZero) return [];
  if (action === "pause") return [{ to: a.vault, data: SELECTOR.pause, what: `pause() on the vault of ${a.name}` }];
  if (action === "resume") return [{ to: a.vault, data: SELECTOR.unpause, what: `unpause() on the vault of ${a.name}` }];
  const tokens = a.tokens.length ? a.tokens.map((t) => ({ tokenId: t.tokenId, symbol: t.symbol })) : DEFAULT_TOKENS.map((t) => ({ ...t }));
  const seen = new Set<string>();
  const approvals = tokens.filter((t) => !seen.has(t.tokenId) && (seen.add(t.tokenId), true)).map((t) => ({ to: longZero(t.tokenId), data: approveZero(a.vault!), what: `approve(vault, 0) on ${t.symbol} ${t.tokenId}: your allowance to the vault set to 0` }));
  return [...(killed ? [] : [{ to: a.vault, data: SELECTOR.kill, what: `kill() on the vault of ${a.name}: stopped for good` }]), ...approvals];
}

/** Le mémo d'un sujet d'ordres que notre relais de lancement crée (services/demo-runner/src/launch.ts, `ordersTopicMemo`). */
export const relayTopicMemo = (ownerAccount: string): string => `${BRAND.name} orders ${ownerAccount}`;

/**
 * Ce sujet d'ordres est-il un sujet de notre relais pour ce propriétaire (un agent lancé depuis le navigateur) ? Son mémo,
 * lu sur le mirror node public ; le relais vérifie en plus sa clé d'envoi. null : la lecture a échoué.
 */
export async function isRelayTopic(topic: string, owner: string, f: FetchLike): Promise<boolean | null> {
  if (!ENTITY.test(topic) || !ENTITY.test(owner)) return false;
  try {
    const r = await f(`${MIRROR_NODE}/api/v1/topics/${topic}`, { headers: { accept: "application/json" } });
    if (r.status === 404) return false;
    if (!r.ok) return null;
    const j = (await r.json()) as unknown;
    return isObj(j) && j.deleted !== true && j.memo === relayTopicMemo(owner);
  } catch {
    return null;
  }
}

/**
 * Un ordre `stop` est-il déjà sur ce sujet d'ordres (ses 25 messages les plus récents, sur le mirror node public) ?
 * LAUNCH2-3 : un coffre tué sans ordre (signature refusée, ou arrêt d'avant #153) laisse l'hôte garder sa place
 * jusqu'à son prochain tour ; on offre alors l'ordre, une fois. null : la lecture a échoué.
 */
export async function stopOrderOnTopic(topic: string, f: FetchLike): Promise<boolean | null> {
  if (!ENTITY.test(topic)) return false;
  try {
    const r = await f(`${MIRROR_NODE}/api/v1/topics/${topic}/messages?order=desc&limit=25`, { headers: { accept: "application/json" } });
    if (!r.ok) return null;
    const j = (await r.json()) as unknown;
    if (!isObj(j) || !Array.isArray(j.messages)) return null;
    return j.messages.some((m) => {
      try {
        const o = isObj(m) && typeof m.message === "string" ? (JSON.parse(atob(m.message)) as unknown) : null;
        return isObj(o) && o.type === "stop";
      } catch {
        return false;
      }
    });
  } catch {
    return null;
  }
}

/** La carte montrée avant la fenêtre du wallet. */
export type ControlCard = { action: Control; agent: string; title: string; lines: string[]; sign: string };

/**
 * `orderTopic` : l'arrêt signe aussi l'ordre `stop` posté par notre relais sur ce sujet (une signature de plus, sans
 * frais), y compris pour un coffre déjà tué (LAUNCH2-3) ; `allowancesZero` : ses autorisations sont déjà à 0.
 */
export function controlCard(action: Control, a: ChatAgent, killed = false, orderTopic: string | null = null, allowancesZero = false): ControlCard {
  const calls = controlCalls(action, a, killed, allowancesZero);
  const order = action === "stop" && orderTopic !== null;
  const windows = calls.length + (order ? 1 : 0);
  const verb = { pause: "Pause", resume: "Resume", stop: "Stop" }[action];
  const what =
    action === "pause"
      ? `${a.name} stops spending at once: its vault refuses every spend until you resume it. Your USDC stays on your own account; the vault holds none.`
      : action === "resume"
        ? `${a.name} may spend again, within the rules and daily caps you accepted at launch.${a.pausedBy === "sentinel" ? " Its Sentinel paused it: look at why first." : ""}`
        : killed
          ? `The vault of ${a.name} is already stopped for good. Left to do: ${[
              ...(calls.length ? ["your allowances to the vault, on your own account, set to 0"] : []),
              ...(order ? ["the stop order, so its host frees the agent now instead of at its next turn (up to an hour)"] : []),
            ].join("; then ")}. The vault holds none of your money.`
          : `${a.name} is stopped for good: its vault is killed (no spend ever again), then your allowances to the vault, on your own account, are set to 0. The vault holds none of your money: it never left your account. A new agent is a new launch.`;
  return {
    action,
    agent: a.name,
    title: `${verb} ${a.name} (${a.template})`,
    lines: [
      what,
      ...(calls.length ? [`${calls.length} transaction${calls.length === 1 ? "" : "s"} on Hedera testnet, signed by your wallet, paid in HBAR by you: ${calls.map((c) => c.what).join("; ")}.`] : []),
      ...(order ? [`${calls.length ? "Then one" : "One"} signed message, not a transaction (no fee): the stop order on its orders topic ${orderTopic}, which our launch relay posts on Hedera, so its host stops it at once.`] : []),
    ],
    sign: windows === 1 ? "Sign in your wallet" : `Sign ${windows} in your wallet`,
  };
}

/** L'ordre `stop` d'un arrêt, posté ou pas, et pourquoi. */
export type StopOrder =
  | { posted: true; topic: string; txId: string | null; hashscan: string }
  | { posted: false; topic: string | null; why: string; declined?: true };

const HASHSCAN = "https://hashscan.io/testnet";

/** Signe l'ordre `stop` dans le wallet du visiteur et le fait poster par notre relais (LAUNCH-4). */
async function postStopOrder(host: AgentHost, p: Eip1193, from: string, topic: string): Promise<StopOrder> {
  try {
    const lib = host.launch ? await host.launch.lib() : await import("@/lib/launch");
    const deps: Parameters<typeof lib.sendOrder>[0] = { wallet: p, fetch: host.fetch };
    if (host.launch?.relayBase) deps.relayBase = host.launch.relayBase;
    if (host.launch?.deps?.now) deps.now = host.launch.deps.now;
    if (host.launch?.deps?.nonce) deps.nonce = host.launch.deps.nonce;
    const txId = await lib.sendOrder(deps, from.toLowerCase() as `0x${string}`, topic, { v: 1, type: "stop", zeroAllowances: true });
    return { posted: true, topic, txId, hashscan: txId && /^0\.0\.\d+-\d+-\d+$/.test(txId) ? `${HASHSCAN}/transaction/${txId}` : `${HASHSCAN}/topic/${topic}` };
  } catch (e) {
    if (isUserRejection(e)) return { posted: false, topic, declined: true, why: "declined in the wallet" };
    return { posted: false, topic, why: e instanceof Error ? e.message.slice(0, 200) : "no answer" };
  }
}

/** La phrase sur l'ordre `stop`, pour le modèle. */
function stopOrderNote(o: StopOrder): string {
  const after = "The killed vault already refuses every spend, and the host reads it on its next turn";
  if (o.posted) return `The stop order, signed in the visitor's wallet, was posted by our launch relay on the agent's orders topic ${o.topic}: its host stops the agent at once.`;
  if (o.declined) return `The visitor declined to sign the stop order: the killed vault already refuses every spend, and the host reads it on its next turn.`;
  if (o.topic === null || o.why === "not a relay topic") return `This agent was launched from OpenCode or Claude Code (its orders topic${o.topic ? ` ${o.topic}` : ""} is not one our launch relay made), so its HCS stop order is posted from there: /sealy-agents, then fleet_stop. ${after}.`;
  return `Our launch relay did not post the stop order (${o.why.replace(/\.$/, "")}). ${after}; the stop order can also be posted from OpenCode or Claude Code (/sealy-agents, then fleet_stop).`;
}

// ---------------------------------------------------------------- les outils

const P = (description: string) => ({ type: "string", description });
const agentTool = (name: string, description: string, withOwner = false): ToolSpec => ({
  type: "function",
  function: {
    name,
    description,
    parameters: { type: "object", properties: { agent: P("The agent's short name, e.g. dca-1"), ...(withOwner ? { owner: P("Optional: the owner's Hedera account 0.0.x, to read another owner's agent (read only), e.g. the demo fleet's") } : {}) }, required: ["agent"], additionalProperties: false },
  },
});

export const AGENT_TOOL_NAMES = ["list_my_agents", "agent_status", "pause_agent", "resume_agent", "stop_agent", "launch_agent"] as const;
export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number];
export const isAgentTool = (n: string): n is AgentToolName => (AGENT_TOOL_NAMES as readonly string[]).includes(n);

export const AGENT_TOOLS: ToolSpec[] = [
  { type: "function", function: { name: "list_my_agents", description: "The connected visitor's own online agents (their wallet's Hedera account), from our indexer: state, template, daily caps and spent today, last decision, page link. Without a connected wallet, says so.", parameters: { type: "object", properties: {}, additionalProperties: false } } },
  agentTool("agent_status", "One agent's state, caps, spent today and last decision. By default an agent of the connected wallet; with owner, any owner's agent, read only.", true),
  agentTool("pause_agent", "Pause one of the visitor's own agents: its vault's pause(). The page shows a confirm card, then the visitor signs in their own wallet. Never call it unless the visitor asked to pause this agent."),
  agentTool("resume_agent", "Resume one of the visitor's own paused agents: its vault's unpause(). The page shows a confirm card, then the visitor signs in their own wallet. Never call it unless the visitor asked."),
  agentTool("stop_agent", "Stop one of the visitor's own agents for good: its vault's kill(), then the owner's allowances to the vault set to 0, then, for an agent launched from this site, the stop order its host acts on at once (one signed message, no fee). Confirm card, then the visitor signs each one in their own wallet. Never call it unless the visitor asked."),
  LAUNCH_TOOL,
];

/**
 * Le wallet du visiteur tel que le chat le voit : son adresse, son compte 0.0.x (null : aucun compte, ou pas encore lu),
 * la lecture du compte en cours ou échouée, et un wallet sur un autre réseau que Hedera testnet.
 */
export type ChatWallet = { address: string; account: string | null; reading?: boolean; accountFailed?: boolean; wrongChain?: boolean };

/** Ce que la page fournit aux outils des agents. */
export type AgentHost = {
  /** Le wallet connecté (adresse en minuscules, compte 0.0.x lu sur le mirror node, l'état de cette lecture), ou null. */
  wallet(): ChatWallet | null;
  provider(): Eip1193 | null;
  fetch: FetchLike;
  /** Montre la carte et attend le choix du visiteur (true : il signe). */
  confirm(card: ControlCard): Promise<boolean>;
  /** Chaque transaction envoyée, pour sa ligne dans le chat. */
  onSent?(sent: SentCall, what: string): void;
  sendOptions?: Parameters<typeof sendCall>[3];
  /** Le lancement d'un agent avec ce wallet (src/ai/launchChat.ts) ; absent : `launch_agent` donne la voie du terminal. */
  launch?: LaunchHost;
};

const MAX = 12_000;
const out = (v: unknown) => {
  const s = JSON.stringify(v);
  return s.length > MAX ? `${s.slice(0, MAX)}… (cut)` : s;
};
const view = (a: ChatAgent, controllable: boolean, why?: string) => ({
  name: a.name, template: a.template, aiModel: a.aiModel, state: a.state, pausedBy: a.pausedBy, account: a.account, owner: a.owner, vault: a.vaultId ?? a.vault,
  budget: a.tokens.map((t) => ({ token: t.symbol, tokenId: t.tokenId, spentToday: t.spentToday, dailyCap: t.dailyCap, maxPerOperation: t.maxPerOperation, allowanceLeft: t.allowanceLeft })),
  lastDecision: a.lastAction, page: a.page, controllableFromThisChat: controllable, ...(why ? { why } : {}),
});
const NO_WALLET = "No wallet is connected in this chat: the visitor can connect one with the Connect wallet button in the chat's header (read only until they sign a command there).";
/** Sans extension de wallet dans ce navigateur, le bouton n'existe pas (vérification du chat, chat-5). */
const NO_BROWSER_WALLET = "This visitor's browser has no wallet extension (an EVM wallet such as MetaMask or Rabby), so there is no Connect wallet button on the page and their agents are read only here: to launch, pause, resume or stop one, they need a browser with such a wallet, or OpenCode or Claude Code.";
const noWallet = (host: Pick<AgentHost, "provider">) => (host.provider() === null ? NO_BROWSER_WALLET : NO_WALLET);
const READING = "The wallet's Hedera account is still being read on Hedera's mirror node: ask again in a moment.";
const UNREAD = "The wallet's Hedera account could not be read on Hedera's mirror node right now (the Retry button in the chat's header reads it again); this does not mean it has none.";
const WRONG_CHAIN = "The visitor's wallet is on another network: switch it to Hedera testnet with the Switch to Hedera testnet button in the chat's header, then ask again.";
/** Le compte du wallet ne peut pas servir maintenant : la raison, ou null s'il est là. */
const accountProblem = (w: ChatWallet): { shown: string; message: string } | null =>
  w.reading ? { shown: "your Hedera account is still being read", message: READING }
    : w.accountFailed ? { shown: "your Hedera account could not be read now", message: UNREAD }
      : !w.account ? { shown: "the connected address has no Hedera account", message: `The wallet ${w.address} has no Hedera account yet, so it owns no agent.` }
        : null;
const LAUNCH = "A new agent can be launched here with the visitor's own wallet (/launch, or ask Sealy): a plan card, the total budget, typed to confirm, then the wallet signs each step. Or in OpenCode or Claude Code: type /sealy-agents, then the assistant plans it (fleet_plan) and launches it (fleet_launch) with its own confirmation.";
const argsOf = (raw: string): Record<string, unknown> => {
  try {
    const j = JSON.parse(raw || "{}") as unknown;
    return isObj(j) ? j : {};
  } catch {
    return {};
  }
};
const fail = (shown: string, message: string, extra: Record<string, unknown> = {}): ToolResult => ({ shown, content: out({ ok: false, message, ...extra }) });

/** Exécute un outil des agents. */
export async function runAgentTool(name: AgentToolName, rawArgs: string, host: AgentHost): Promise<ToolResult> {
  if (name === "launch_agent") {
    return host.launch ? runLaunchTool(rawArgs, host.launch) : fail("did not launch: browser launches are not available on this page", `Launching from this page is not available here. In OpenCode or Claude Code, type /sealy-agents: the assistant plans the agent (fleet_plan) and launches it (fleet_launch) with its own confirmation. Nothing was signed.`);
  }
  const args = argsOf(rawArgs);
  const w = host.wallet();
  if (name === "list_my_agents") {
    if (!w) return fail("no wallet connected: no agents of yours to list", noWallet(host), { launch: LAUNCH });
    const why = accountProblem(w);
    if (why || !w.account) return fail(why?.shown ?? "no Hedera account", `${why?.message ?? ""} ${LAUNCH}`.trim());
    try {
      const f = await readChatFleet(w.account, host.fetch);
      return { shown: `read your ${f.agents.length} agent${f.agents.length === 1 ? "" : "s"} (${w.account})`, href: `/agents?owner=${w.account}`, content: out({ owner: w.account, agents: f.agents.map((a) => view(a, !!a.vault)), launch: LAUNCH }) };
    } catch {
      return fail("could not read your agents", "Our indexer's list of agents could not be read right now.");
    }
  }
  const agent = typeof args.agent === "string" ? args.agent.trim().toLowerCase() : "";
  if (!NAME.test(agent)) return fail("asked for an agent without a valid name", "Give the agent's short name, like dca-1.");
  if (name === "agent_status") {
    const asked = typeof args.owner === "string" && ENTITY.test(args.owner.trim()) ? args.owner.trim() : null;
    const owner = asked ?? w?.account ?? null;
    if (!owner) return fail(`no owner to read ${agent} for`, `${noWallet(host)} To read another owner's agent, give its owner account.`);
    try {
      const f = await readChatFleet(owner, host.fetch);
      const a = f.agents.find((x) => x.name === agent);
      if (!a) return fail(`${agent} is not an agent of ${owner}`, `${agent} is not in the fleet of ${owner}, as our indexer reads it.`);
      const mine = !!w?.account && w.account === owner;
      return { shown: `read ${agent} of ${owner}: ${a.state}`, href: a.page, content: out(view(a, mine && !!a.vault, mine ? undefined : `This agent belongs to ${owner}, not to the connected wallet${w?.account ? ` (${w.account})` : ""}: it is read only here; only its owner's wallet can pause, resume or stop it.`)) };
    } catch {
      return fail(`could not read ${agent}`, "Our indexer's list of agents could not be read right now.");
    }
  }
  // les commandes : seulement un agent du wallet connecté, signées par lui
  const action: Control = name === "pause_agent" ? "pause" : name === "resume_agent" ? "resume" : "stop";
  const p = host.provider();
  if (!w || !p) return fail(`did not ${action} ${agent}: no wallet connected`, `${noWallet(host)} Nothing was sent.`);
  const why = accountProblem(w);
  if (why || !w.account) return fail(`did not ${action} ${agent}: ${why?.shown ?? "no Hedera account"}`, `${why?.message ?? ""} Nothing was sent.`.trim());
  if (w.wrongChain) return fail(`did not ${action} ${agent}: your wallet is on another network`, `${WRONG_CHAIN} Nothing was sent.`);
  let f: { owner: string; agents: ChatAgent[] };
  try {
    f = await readChatFleet(w.account, host.fetch);
  } catch {
    return fail(`did not ${action} ${agent}: the agents could not be read`, "Our indexer's list of agents could not be read right now. Nothing was sent.");
  }
  const a = f.agents.find((x) => x.name === agent);
  if (!a) return fail(`did not ${action} ${agent}: not one of your agents`, `${agent} is not an agent of the connected wallet's account ${w.account}. An agent of another owner (like the demo fleet) stays read only here: only its owner's wallet can command it. Nothing was sent.`);
  if (!a.vault) return fail(`did not ${action} ${agent}: it has no vault`, `${agent} has no vault (a Sentinel only watches): there is nothing to sign from here. In OpenCode or Claude Code, /sealy-agents can pause or stop it. Nothing was sent.`);
  // l'adresse EVM propre du coffre (le spender des autorisations, et la destination des appels)
  const evm = await vaultEvmAddress(a, host.fetch);
  if (!evm) return fail(`did not ${action} ${agent}: its vault's address could not be read`, `The EVM address of the vault of ${agent} could not be read on Hedera's mirror node right now, and the allowances need it. Ask again in a moment. Nothing was sent.`);
  const live: ChatAgent = { ...a, vault: evm };
  // « stopped » dans l'indexeur : le coffre est tué ou fini, ou bien l'hôte a seulement arrêté l'agent (un ordre exécuté
  // une fois) et le coffre vit encore. On demande au coffre lui-même quand l'indexeur ne le dit pas.
  let vaultStopped = a.vaultStopped;
  let allowancesZero = false;
  let lateOrderTopic: string | null = null;
  if (a.state === "stopped" && vaultStopped === null) {
    const r = await walletRead(p, evm, SELECTOR.isStopped);
    vaultStopped = r && r.length >= 66 ? BigInt(r.slice(0, 66)) !== 0n : null;
  }
  if (a.state === "stopped" && vaultStopped !== false) {
    if (action !== "stop") return fail(`did not ${action} ${agent}: its vault is stopped for good`, `${agent} is stopped for good: ${vaultStopped ? "its vault is killed or past its end date" : "its vault could not be read now"}. ${LAUNCH}`);
    allowancesZero = a.tokens.length > 0 && a.tokens.every((t) => t.allowanceLeft !== null && Number(t.allowanceLeft) === 0);
    if (vaultStopped === null) return fail(`did not stop ${agent}: its vault could not be read`, `${agent} shows as stopped, and its vault could not be read now to tell whether it is killed. Ask again in a moment. Nothing was sent.`);
    // LAUNCH2-3 : un coffre tué sans ordre `stop` sur le sujet de notre relais (signature refusée, ou arrêt d'avant #153) :
    // l'hôte garde la place de l'agent jusqu'à son prochain tour (jusqu'à une heure) ; l'ordre reste à offrir. Une
    // lecture du mirror node qui échoue n'empêche pas de l'offrir : le relais refuse un sujet qui n'est pas à lui.
    let orderThere: boolean | null = null;
    if (a.ordersTopic !== null && (await isRelayTopic(a.ordersTopic, w.account, host.fetch)) !== false) {
      orderThere = await stopOrderOnTopic(a.ordersTopic, host.fetch);
      if (orderThere !== true) lateOrderTopic = a.ordersTopic;
    }
    if (allowancesZero && lateOrderTopic === null) return fail(`did not stop ${agent}: already stopped, allowances at 0`, `${agent} is already stopped for good and your allowances to its vault are 0, as our indexer reads them${orderThere === true ? ", and its stop order is on its orders topic" : ""}: nothing is left to do. ${LAUNCH}`);
  }
  if (action === "pause" && a.state === "paused") return fail(`did not pause ${agent}: already paused`, `${agent} is already paused${a.pausedBy ? ` (by its ${a.pausedBy})` : ""}. Nothing was sent.`);
  if (action === "resume" && a.state !== "paused") return fail(`did not resume ${agent}: it is not paused`, `${agent} is ${a.state}, not paused.${a.state === "stopped" ? " Its host stopped it; its vault is still live, and resuming the vault would not restart the host." : ""} Nothing was sent.`);
  // le coffre doit appartenir à l'adresse qui va signer, sinon Hedera refuserait : on le dit avant toute fenêtre
  const owner = await walletRead(p, evm, SELECTOR.owner);
  if (owner && owner.length >= 42) {
    const vaultOwner = `0x${owner.slice(-40).toLowerCase()}`;
    if (vaultOwner !== w.address) return fail(`did not ${action} ${agent}: its vault's owner is another address`, `The vault of ${agent} belongs to ${vaultOwner}, and this wallet signs as ${w.address}: the vault would refuse. Connect the wallet that launched it (or use /sealy-agents in OpenCode or Claude Code). Nothing was sent.`);
  }
  const killed = action === "stop" && vaultStopped === true;
  // LAUNCH-4 : l'arrêt d'un agent lancé depuis le navigateur poste aussi l'ordre `stop` sur son sujet (celui de notre
  // relais) ; une lecture du mirror node qui échoue n'empêche pas d'essayer, le relais refuse un sujet qui n'est pas à lui.
  const relayTopic = action === "stop" && !killed && a.ordersTopic !== null ? await isRelayTopic(a.ordersTopic, w.account, host.fetch) : false;
  const orderTopic = killed ? lateOrderTopic : relayTopic !== false ? a.ordersTopic : null;
  const zeroed = killed && allowancesZero;
  const card = controlCard(action, live, killed, orderTopic, zeroed);
  if (a.state === "stopped" && !killed) card.lines.unshift(`Its host stopped ${agent} (it no longer acts), but its vault is still live: its key could still spend within the caps until its end date.`);
  const yes = await host.confirm(card).catch(() => false);
  if (!yes) return { shown: `${action} ${agent}: skipped by you, nothing signed`, content: out({ ok: false, skipped: true, message: "The visitor chose Skip on the confirm card: nothing was signed or sent." }) };
  const sent: Array<SentCall & { what: string }> = [];
  for (const c of controlCalls(action, live, killed, zeroed)) {
    let s: SentCall;
    try {
      s = await sendCall(p, w.address, c, host.sendOptions);
    } catch (e) {
      const declined = isUserRejection(e);
      const msg = declined ? "You declined in your wallet" : `Your wallet did not send it (${e instanceof Error ? e.message.slice(0, 120) : "no answer"})`;
      return { shown: `${action} ${agent}: ${declined ? "declined in your wallet" : "not sent"}${sent.length ? ` after ${sent.length} transaction${sent.length === 1 ? "" : "s"}` : ""}`, ...(sent.length ? { href: sent[sent.length - 1].link } : {}), content: out({ ok: false, message: `${msg} at: ${c.what}.${sent.length ? " The transactions before it were sent." : " Nothing was sent."}`, sent }) };
    }
    sent.push({ ...s, what: c.what });
    host.onSent?.(s, c.what);
    // le coffre refuse : rien après lui n'a de sens ; une autorisation refusée : on envoie quand même les suivantes
    if (s.status === "reverted" && c.to === evm) return { shown: `${action} ${agent}: the vault refused (${c.what})`, href: s.link, content: out({ ok: false, message: `Hedera refused: ${c.what}. See the transaction on HashScan. Nothing after it was sent.`, sent }) };
  }
  // After kill() (LAUNCH-4): the owner signs the stop order, our relay posts it on the agent's orders topic.
  let stopOrder: StopOrder | null = null;
  if (action === "stop" && (!killed || orderTopic !== null)) {
    stopOrder = orderTopic !== null ? await postStopOrder(host, p, w.address, orderTopic) : { posted: false, topic: a.ordersTopic, why: "not a relay topic" };
    if (stopOrder.posted) host.onSent?.({ hash: stopOrder.txId ?? stopOrder.topic, status: "success", link: stopOrder.hashscan }, `the stop order on the orders topic ${stopOrder.topic}`);
  }
  // a killed vault whose allowances were already 0: the stop order was the whole command
  if (sent.length === 0 && stopOrder !== null) {
    const o = stopOrder;
    return o.posted
      ? { shown: `posted the stop order of ${agent} to its host, signed in your wallet`, href: o.hashscan, content: out({ ok: true, action, agent, sent: [], stopOrder: o, note: stopOrderNote(o) }) }
      : { shown: `the stop order of ${agent}: ${o.declined ? "declined in your wallet" : "not posted"}`, content: out({ ok: false, action, agent, sent: [], stopOrder: o, message: `${o.declined ? "The visitor declined to sign the stop order" : `Our launch relay did not post the stop order (${o.why.replace(/\.$/, "")})`}: nothing was sent. The killed vault already refuses every spend, and the host reads it on its next turn.` }) };
  }
  const withOrder = stopOrder ? { stopOrder } : {};
  const orderNote = stopOrder ? ` ${stopOrderNote(stopOrder)}` : "";
  const refused = sent.filter((s) => s.status === "reverted");
  const unknown = sent.filter((s) => s.status === "unknown");
  if (refused.length > 0) {
    return { shown: `${action} ${agent}: Hedera's token service refused ${refused.length} of ${sent.length}`, href: refused[0].link, content: out({ ok: false, message: `Hedera's token service refused: ${refused.map((s) => s.what).join("; ")}. The other transactions went through. See them on HashScan.${orderNote}`, sent, ...withOrder }) };
  }
  if (unknown.length > 0) {
    return { shown: `${action} of ${agent} sent, not confirmed yet`, href: unknown[0].link, content: out({ ok: false, confirmed: false, message: `Sent from the visitor's wallet, but no receipt was read for: ${unknown.map((s) => s.what).join("; ")}. It is not confirmed yet: check it on HashScan before saying it is done.${orderNote}`, sent: sent.map((s) => ({ what: s.what, status: s.status, hashscan: s.link })), ...withOrder }) };
  }
  // l'agent relu : l'indexeur suit Hedera en quelques secondes, il peut encore montrer l'ancien état
  let after: ChatAgent | null = null;
  try { after = (await readChatFleet(w.account, host.fetch)).agents.find((x) => x.name === agent) ?? null; } catch { after = null; }
  const words = { pause: "paused", resume: "resumed", stop: "stopped" }[action];
  return {
    shown: `${words} ${agent}, signed in your wallet${stopOrder?.posted ? "; stop order posted to its host" : ""}`,
    href: sent[sent.length - 1]?.link,
    content: out({ ok: true, action, agent, sent: sent.map((s) => ({ what: s.what, status: s.status, hashscan: s.link })), stateNowAsTheIndexerReadsIt: after?.state ?? null, ...withOrder, note: `The indexer may still show the old state for a few seconds.${orderNote}` }),
  };
}
