// Les agents du visiteur, commandés depuis le chat de Sealy avec son propre wallet (5/12 au soir, JB : « les agents
// contrôlables directement depuis le chat de Sealy »). Des outils du modèle : `list_my_agents` et `agent_status`
// (lectures de l'indexeur, `/api/fleet?owner=<0.0.x>`), puis `pause_agent`, `resume_agent` et `stop_agent`, signés par le
// wallet du visiteur, jamais par nous :
// - pause et reprise sont `pause()` et `unpause()` du coffre de l'agent (contracts/src/AgentVault.sol : `pause` par le
//   propriétaire ou la Sentinelle, `unpause` et `kill` par le propriétaire seulement) ;
// - l'arrêt est `kill()`, puis les deux autorisations HIP-336 du propriétaire au coffre remises à 0 par un `approve(vault,
//   0)` ERC-20 sur l'adresse EVM de chaque jeton (la façade des jetons de Hedera, HIP-218/376). C'est ce que fait
//   `fleet_stop` (packages/cli/src/mcp/fleet/tools.ts), moins l'ordre `stop` sur HCS, qu'un navigateur ne peut pas
//   poster : le coffre tué suffit à tout arrêter (I8), l'hôte le lit à son tour suivant.
// Chaque commande montre d'abord une carte dans le chat (l'agent, l'action, ce qu'elle change, « Sign in your wallet »),
// puis la fenêtre du wallet lui-même. Un agent qu'un autre compte possède (la flotte de démo de 0.0.11735548) reste en
// lecture seule. Lancer un agent depuis le navigateur n'est pas prévu : OpenCode ou Claude Code le font, avec leur propre
// confirmation. Tests : test/chatpage.test.ts (un faux wallet EIP-1193, un faux indexeur).
import type { ToolResult, ToolSpec } from "@/ai/tools";
import { isUserRejection, sendCall, walletRead, type Eip1193, type SentCall, type WalletCall } from "@/lib/wallet";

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
  /** L'adresse EVM du coffre (l'entité `0.0.x` de l'indexeur en adresse longue) ; null pour un agent sans coffre. */
  vault: string | null;
  vaultId: string | null;
  tokens: AgentToken[];
  lastAction: { text: string; at: string; link: string | null } | null;
  pausedBy: "owner" | "sentinel" | null;
  owner: string;
  page: string;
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
      tokens,
      lastAction: last,
      pausedBy: a.pausedBy === "owner" || a.pausedBy === "sentinel" ? a.pausedBy : null,
      owner,
      page: `/agents/${name}?owner=${owner}`,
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
export const SELECTOR = { pause: "0x8456cb59", unpause: "0x3f4ba83a", kill: "0x41c0e1b5", owner: "0x8da5cb5b", approve: "0x095ea7b3" } as const;
const word = (hexNo0x: string) => hexNo0x.toLowerCase().padStart(64, "0");
/** `approve(spender, 0)` d'ERC-20. */
export const approveZero = (spender: string): `0x${string}` => `${SELECTOR.approve}${word(spender.slice(2))}${word("0")}`;

export type Control = "pause" | "resume" | "stop";
/** Les jetons dont l'arrêt remet l'autorisation à 0 quand l'indexeur n'en montre aucun : l'USDC de SaucerSwap, puis celui de Circle. */
export const DEFAULT_TOKENS = [{ tokenId: "0.0.5449", symbol: "USDC (SaucerSwap)" }, { tokenId: "0.0.429274", symbol: "USDC (Circle)" }] as const;

export type PlannedCall = WalletCall & { what: string };

/** Les transactions d'une commande, dans l'ordre : le coffre d'abord (la vraie barrière), puis les autorisations. */
export function controlCalls(action: Control, a: ChatAgent): PlannedCall[] {
  if (!a.vault) return [];
  if (action === "pause") return [{ to: a.vault, data: SELECTOR.pause, what: `pause() on the vault of ${a.name}` }];
  if (action === "resume") return [{ to: a.vault, data: SELECTOR.unpause, what: `unpause() on the vault of ${a.name}` }];
  const tokens = a.tokens.length ? a.tokens.map((t) => ({ tokenId: t.tokenId, symbol: t.symbol })) : DEFAULT_TOKENS.map((t) => ({ ...t }));
  const seen = new Set<string>();
  const approvals = tokens.filter((t) => !seen.has(t.tokenId) && (seen.add(t.tokenId), true)).map((t) => ({ to: longZero(t.tokenId), data: approveZero(a.vault!), what: `approve(vault, 0) on ${t.symbol} ${t.tokenId}: your allowance to the vault set to 0` }));
  return [{ to: a.vault, data: SELECTOR.kill, what: `kill() on the vault of ${a.name}: stopped for good` }, ...approvals];
}

/** La carte montrée avant la fenêtre du wallet. */
export type ControlCard = { action: Control; agent: string; title: string; lines: string[]; sign: string };

export function controlCard(action: Control, a: ChatAgent): ControlCard {
  const calls = controlCalls(action, a);
  const verb = { pause: "Pause", resume: "Resume", stop: "Stop" }[action];
  const what =
    action === "pause"
      ? `${a.name} stops spending at once: its vault refuses every spend until you resume it. Its funds stay in the vault.`
      : action === "resume"
        ? `${a.name} may spend again, within the rules and daily caps you accepted at launch.${a.pausedBy === "sentinel" ? " Its Sentinel paused it: look at why first." : ""}`
        : `${a.name} is stopped for good: its vault is killed (no spend ever again, you can still withdraw), and your allowances to the vault are set to 0. A new agent is a new launch.`;
  return {
    action,
    agent: a.name,
    title: `${verb} ${a.name} (${a.template})`,
    lines: [what, `${calls.length} transaction${calls.length === 1 ? "" : "s"} on Hedera testnet, signed by your wallet, paid in HBAR by you: ${calls.map((c) => c.what).join("; ")}.`],
    sign: calls.length === 1 ? "Sign in your wallet" : `Sign ${calls.length} in your wallet`,
  };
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

export const AGENT_TOOL_NAMES = ["list_my_agents", "agent_status", "pause_agent", "resume_agent", "stop_agent"] as const;
export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number];
export const isAgentTool = (n: string): n is AgentToolName => (AGENT_TOOL_NAMES as readonly string[]).includes(n);

export const AGENT_TOOLS: ToolSpec[] = [
  { type: "function", function: { name: "list_my_agents", description: "The connected visitor's own online agents (their wallet's Hedera account), from our indexer: state, template, daily caps and spent today, last decision, page link. Without a connected wallet, says so.", parameters: { type: "object", properties: {}, additionalProperties: false } } },
  agentTool("agent_status", "One agent's state, caps, spent today and last decision. By default an agent of the connected wallet; with owner, any owner's agent, read only.", true),
  agentTool("pause_agent", "Pause one of the visitor's own agents: its vault's pause(). The page shows a confirm card, then the visitor signs in their own wallet. Never call it unless the visitor asked to pause this agent."),
  agentTool("resume_agent", "Resume one of the visitor's own paused agents: its vault's unpause(). The page shows a confirm card, then the visitor signs in their own wallet. Never call it unless the visitor asked."),
  agentTool("stop_agent", "Stop one of the visitor's own agents for good: its vault's kill(), then the owner's allowances to the vault set to 0. Confirm card, then the visitor signs each transaction in their own wallet. Never call it unless the visitor asked."),
];

/** Ce que la page fournit aux outils des agents. */
export type AgentHost = {
  /** Le wallet connecté (adresse en minuscules, compte 0.0.x lu sur le mirror node), ou null. */
  wallet(): { address: string; account: string | null } | null;
  provider(): Eip1193 | null;
  fetch: FetchLike;
  /** Montre la carte et attend le choix du visiteur (true : il signe). */
  confirm(card: ControlCard): Promise<boolean>;
  /** Chaque transaction envoyée, pour sa ligne dans le chat. */
  onSent?(sent: SentCall, what: string): void;
  sendOptions?: Parameters<typeof sendCall>[3];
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
const LAUNCH = "Launching a new agent is not done from the browser: in OpenCode or Claude Code, type /sealy-agents, then the assistant plans it (fleet_plan) and launches it (fleet_launch) with its own confirmation.";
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
  const args = argsOf(rawArgs);
  const w = host.wallet();
  if (name === "list_my_agents") {
    if (!w) return fail("no wallet connected: no agents of yours to list", NO_WALLET, { launch: LAUNCH });
    if (!w.account) return fail("the connected address has no Hedera account", `The wallet ${w.address} has no Hedera account yet, so it owns no agent. ${LAUNCH}`);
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
    if (!owner) return fail(`no owner to read ${agent} for`, `${NO_WALLET} To read another owner's agent, give its owner account.`);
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
  if (!w || !p) return fail(`did not ${action} ${agent}: no wallet connected`, `${NO_WALLET} Nothing was sent.`);
  if (!w.account) return fail(`did not ${action} ${agent}: the wallet has no Hedera account`, `The wallet ${w.address} has no Hedera account, so it owns no agent. Nothing was sent.`);
  let f: { owner: string; agents: ChatAgent[] };
  try {
    f = await readChatFleet(w.account, host.fetch);
  } catch {
    return fail(`did not ${action} ${agent}: the agents could not be read`, "Our indexer's list of agents could not be read right now. Nothing was sent.");
  }
  const a = f.agents.find((x) => x.name === agent);
  if (!a) return fail(`did not ${action} ${agent}: not one of your agents`, `${agent} is not an agent of the connected wallet's account ${w.account}. An agent of another owner (like the demo fleet) stays read only here: only its owner's wallet can command it. Nothing was sent.`);
  if (!a.vault) return fail(`did not ${action} ${agent}: it has no vault`, `${agent} has no vault (a Sentinel only watches): there is nothing to sign from here. In OpenCode or Claude Code, /sealy-agents can pause or stop it. Nothing was sent.`);
  if (a.state === "stopped") return fail(`did not ${action} ${agent}: it is stopped for good`, `${agent} is already stopped for good (its vault is killed or past its end date). ${LAUNCH}`);
  if (action === "pause" && a.state === "paused") return fail(`did not pause ${agent}: already paused`, `${agent} is already paused${a.pausedBy ? ` (by its ${a.pausedBy})` : ""}. Nothing was sent.`);
  if (action === "resume" && a.state !== "paused") return fail(`did not resume ${agent}: it is not paused`, `${agent} is ${a.state}, not paused. Nothing was sent.`);
  // le coffre doit appartenir à l'adresse qui va signer, sinon Hedera refuserait : on le dit avant toute fenêtre
  const owner = await walletRead(p, a.vault, SELECTOR.owner);
  if (owner && owner.length >= 42) {
    const vaultOwner = `0x${owner.slice(-40).toLowerCase()}`;
    if (vaultOwner !== w.address) return fail(`did not ${action} ${agent}: its vault's owner is another address`, `The vault of ${agent} belongs to ${vaultOwner}, and this wallet signs as ${w.address}: the vault would refuse. Connect the wallet that launched it (or use /sealy-agents in OpenCode or Claude Code). Nothing was sent.`);
  }
  const card = controlCard(action, a);
  const yes = await host.confirm(card).catch(() => false);
  if (!yes) return { shown: `${action} ${agent}: skipped by you, nothing signed`, content: out({ ok: false, skipped: true, message: "The visitor chose Skip on the confirm card: nothing was signed or sent." }) };
  const sent: Array<SentCall & { what: string }> = [];
  for (const c of controlCalls(action, a)) {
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
    if (s.status === "reverted") return { shown: `${action} ${agent}: the vault refused (${c.what})`, href: s.link, content: out({ ok: false, message: `Hedera refused: ${c.what}. See the transaction on HashScan.`, sent }) };
  }
  // l'agent relu : l'indexeur suit Hedera en quelques secondes, il peut encore montrer l'ancien état
  let after: ChatAgent | null = null;
  try { after = (await readChatFleet(w.account, host.fetch)).agents.find((x) => x.name === agent) ?? null; } catch { after = null; }
  const words = { pause: "paused", resume: "resumed", stop: "stopped" }[action];
  return {
    shown: `${words} ${agent}, signed in your wallet`,
    href: sent[sent.length - 1]?.link,
    content: out({ ok: true, action, agent, sent: sent.map((s) => ({ what: s.what, status: s.status, hashscan: s.link })), stateNowAsTheIndexerReadsIt: after?.state ?? null, note: `The indexer may still show the old state for a few seconds.${action === "stop" ? " The browser cannot post the HCS stop order; the killed vault refuses every spend, and the host reads it on its next turn." : ""}` }),
  };
}
