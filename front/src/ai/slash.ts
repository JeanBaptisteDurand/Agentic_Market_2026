// Les commandes « / » du chat, comme celles de Claude Code et d'OpenCode (JB, 5/12, 23 h) : un petit menu dès que « / »
// est tapé (flèches, Entrée, Tab, Échap), puis la commande, qui répond dans le fil sans rien payer (sauf /run de la
// compétence piégée, payée par notre compte de démo, comme le bouton Run). Les mêmes noms que les commandes d'OpenCode
// quand elles existent (`/sealy-skills`, `/sealy-agents`, `/sealy-run`, `/sealy-proofs`, `/new`, `/models`,
// `/sessions` sont des alias). Ce module ne touche à rien : il lit ce que la page lui donne et rend des lignes et une
// action (la page ouvre le dossier, vide la conversation, allume une compétence, lance la piégée). Tests :
// test/chatcode.test.tsx.
import type { Service } from "@/data/market";
import type { ApiMachines } from "@/data/indexer";
import type { AiHealth, Proof } from "@/ai/chat";
import type { ChatAgent, ChatWallet } from "@/ai/agents";
import type { PlanItem } from "@/ai/plan";
import { chatSkills, isOn, isSkill, skillHowTo, type Switches } from "@/ai/skills";
import { conversationCost } from "@/ai/transcript";
import { modelLabel } from "@/ai/context";
import { BRAND, oneShotCommand } from "@/lib/brand";
import { LAUNCH_TEMPLATES } from "@/ai/launchChat";

export type SlashCommand = { name: string; aliases: string[]; args?: string; /** les arguments en court, pour le menu (sinon `args`) */ hint?: string; description: string };

const D = BRAND.displayName.toLowerCase();
export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: "help", aliases: [D, "?"], description: "The commands and the keys" },
  { name: "clear", aliases: ["new"], description: "Start a new conversation" },
  { name: "folder", aliases: [], description: "The working folder: add one, open one to edit, remove it" },
  { name: "skills", aliases: [`${D}-skills`], args: "[on|off <skill>]", description: "The sealed skills and their Use in chat switches" },
  { name: "run", aliases: [`${D}-run`], args: "<skill>", description: "Run a skill: trapped-demo for real here, the others the way to run them" },
  { name: "agents", aliases: [`${D}-agents`], description: "Your own agents (with your wallet) and the templates" },
  { name: "launch", aliases: [], args: "[resume | dca <name> <usdc> … | threshold <name> <usdc> <%> …]", hint: "[dca | threshold | resume …]", description: "Launch an agent with your own wallet: a plan card, the total budget, typed to confirm, then your wallet signs" },
  { name: "proofs", aliases: [`${D}-proofs`], description: "The machines admitted on Hedera now, with their links" },
  { name: "model", aliases: ["models"], description: "The model that answers and the gateway's prices" },
  { name: "cost", aliases: [], description: "What this conversation cost our shared test wallet" },
  { name: "plan", aliases: ["todos"], description: "The plan Sealy keeps in this conversation" },
  { name: "chats", aliases: ["sessions", "resume"], description: "Your past conversations, kept in this browser" },
];

/** Les commandes qui commencent par ce qui est tapé après « / » (le nom d'abord, puis les alias) ; [] dès un blanc. */
export function matchSlash(input: string): SlashCommand[] {
  if (!input.startsWith("/") || /\s/.test(input)) return [];
  const q = input.slice(1).toLowerCase();
  const byName = SLASH_COMMANDS.filter((c) => c.name.startsWith(q));
  const byAlias = SLASH_COMMANDS.filter((c) => !byName.includes(c) && c.aliases.some((a) => a.startsWith(q)));
  return [...byName, ...byAlias];
}

/**
 * Un texte qui est une commande, connue ou non : son premier mot commence par « / » et n'en a pas d'autre (« / », « /help! »,
 * « / help ») ; « /src/main.ts plante, pourquoi ? » est une question (revue de #128, F9). Jamais envoyé au modèle.
 */
export function isSlashInput(input: string): boolean {
  const first = input.trim().split(/\s+/)[0] ?? "";
  return first.startsWith("/") && !first.slice(1).includes("/");
}

/** Une commande tapée en entier : `/nom arguments` ; null si le texte n'en est pas une (une question pour le modèle). */
export function parseSlash(input: string): { name: string; command: SlashCommand | null; arg: string } | null {
  const m = /^\/([a-z?][a-z0-9?-]{0,31})(?:\s+([\s\S]*))?$/i.exec(input.trim());
  if (!m) {
    if (!isSlashInput(input)) return null;
    // « / », « /help! », « / help » : une commande inconnue, dite comme telle, jamais une question payée
    const t = input.trim();
    const first = t.split(/\s+/)[0];
    return { name: first.slice(1, 33), command: null, arg: t.slice(first.length).trim() };
  }
  const name = m[1].toLowerCase();
  return { name, command: SLASH_COMMANDS.find((c) => c.name === name || c.aliases.includes(name)) ?? null, arg: (m[2] ?? "").trim() };
}

/** Une ligne de la réponse d'une commande. */
export type SlashRow = { text: string; href?: string; /** une commande à copier */ code?: string; tone?: "proof" | "threat" | "money" | "code" };
/** Ce que la page fait après : vider, ouvrir un tiroir ou une colonne, allumer une compétence, lancer la piégée. */
export type SlashAction =
  | { kind: "clear" }
  | { kind: "folder" }
  | { kind: "chats" }
  | { kind: "open"; col: "agents" | "services" }
  | { kind: "switch"; id: string; on: boolean }
  | { kind: "run"; id: string }
  /** un lancement d'agent : les arguments de l'outil `launch_agent` (src/ai/launchChat.ts) */
  | { kind: "launch"; args: Record<string, string> };
export type SlashOut = { title: string; rows: SlashRow[]; action?: SlashAction };

export type Template = { id: string | null; name: string; sentence: string; pricePerAction: string | null; aiModel: string | null; liveAgentUrl: string | null };

/** `GET /api/templates` réduit à ce que /agents montre ; une entrée mal formée est ignorée. */
export function parseTemplates(json: unknown): Template[] {
  const list = typeof json === "object" && json !== null ? (json as { templates?: unknown }).templates : null;
  if (!Array.isArray(list)) throw new Error("templates: not in the expected shape");
  const out: Template[] = [];
  for (const t of list) {
    if (typeof t !== "object" || t === null) continue;
    const { id, name, sentence, pricePerAction, aiModel, liveAgentUrl } = t as Record<string, unknown>;
    if (typeof name !== "string" || typeof sentence !== "string") continue;
    out.push({
      id: typeof id === "string" && /^[a-z0-9-]{1,40}$/.test(id) ? id : null,
      name: name.slice(0, 40), sentence: sentence.slice(0, 160),
      pricePerAction: typeof pricePerAction === "string" && /^\d+(?:\.\d+)?$/.test(pricePerAction) ? pricePerAction : null,
      aiModel: typeof aiModel === "string" ? aiModel.slice(0, 40) : null,
      liveAgentUrl: typeof liveAgentUrl === "string" && /^https:\/\//.test(liveAgentUrl) ? liveAgentUrl : null,
    });
  }
  return out;
}

/** Les prix du modèle à la passerelle, par unité (un appel de 1 Mo ou moins) : ceux de `AI_UNIT_PRICES` du sdk (un test le vérifie). */
export const GATEWAY_UNIT_PRICES: Readonly<Record<string, string>> = {
  "deepseek/deepseek-v4.1-flash-1017": "0.015",
  "z-ai/glm-5.3": "0.05",
};

/** Ce que la page donne aux commandes : des lectures seulement. */
export type SlashHost = {
  demo: boolean;
  services(): Service[];
  switches(): Switches;
  machines(): Promise<ApiMachines>;
  wallet(): ChatWallet | null;
  /** Ce navigateur a-t-il un wallet (une extension EIP-1193) ? false : rien à connecter, les agents en lecture seule ici. */
  hasWallet?(): boolean;
  fleet(owner: string): Promise<{ owner: string; agents: ChatAgent[] }>;
  templates(): Promise<Template[]>;
  health(): AiHealth | null;
  payer(): string | null;
  proofs(): Proof[];
  plan(): PlanItem[];
  folder(): { name: string; files: number; writable: boolean } | null;
  chats(): number;
};

const HASHSCAN = "https://hashscan.io/testnet";
const short = (h: string) => `${h.slice(0, 6)}…${h.slice(-4)}`;
/** Sans wallet dans ce navigateur, il n'y a pas de bouton « Connect wallet » : la phrase le dit (vérification du chat, chat-5). */
export const NO_BROWSER_WALLET = "This browser has no wallet extension (an EVM wallet such as MetaMask or Rabby), so there is no Connect wallet button here and agents are read only";
/** La commande /launch de chaque modèle que le chat sait lancer. */
const LAUNCH_WORD: Readonly<Record<string, string>> = { "smart-dca-plus": "dca", "threshold-order": "threshold" };

/** La réponse d'une commande. */
export async function runSlash(parsed: { name: string; command: SlashCommand | null; arg: string }, host: SlashHost): Promise<SlashOut> {
  const c = parsed.command;
  if (!c) {
    const near = parsed.name ? matchSlash(`/${parsed.name.replace(/[^a-z0-9?-]/gi, "").slice(0, 2).toLowerCase()}`).map((x) => `/${x.name}`) : [];
    return { title: `/${parsed.name}: no such command`, rows: [{ text: `${near.length && near.length < SLASH_COMMANDS.length ? `Did you mean ${near.join(", ")}? ` : ""}Type /help for the list. Nothing was sent to the model.`, tone: "threat" }] };
  }
  switch (c.name) {
    case "help":
      return {
        title: "Commands",
        rows: [
          ...SLASH_COMMANDS.map((x) => ({ text: `/${x.name}${x.args ? ` ${x.args}` : ""}: ${x.description}${x.aliases.length ? ` (also ${x.aliases.map((a) => `/${a}`).join(", ")})` : ""}` })),
          { text: "Keys: Enter sends, Shift+Enter starts a new line, ↑ and ↓ recall your earlier prompts, Esc (or Stop) interrupts the answer and its tool rounds.", tone: "code" },
          { text: `In a terminal, the same with OpenCode or Claude Code: the private AI, the sealed skills and your agents (/${D}, /${D}-skills, /${D}-agents, /${D}-run, /${D}-proofs).`, code: oneShotCommand("opencode") },
        ],
      };
    case "clear":
      return { title: "New conversation", rows: [{ text: "The conversation starts again. The old one stays in /chats, in this browser." }], action: { kind: "clear" } };
    case "folder": {
      const f = host.folder();
      return { title: "Working folder", rows: [{ text: f ? `“${f.name}”, ${f.files} text file${f.files === 1 ? "" : "s"}, ${f.writable ? "open to edit: every change waits for your Apply" : "read-only here"}.` : "No folder yet: add one, or open one to edit (Chrome, Edge). It stays in your browser; only the sealed question carries it." }], action: { kind: "folder" } };
    }
    case "chats":
      return { title: "Conversations", rows: [{ text: host.chats() ? `${host.chats()} conversation${host.chats() === 1 ? "" : "s"} kept in this browser only.` : "No conversation kept yet: they are kept in this browser only." }], action: { kind: "chats" } };
    case "skills":
      return skills(parsed.arg, host);
    case "run":
      return run(parsed.arg, host);
    case "agents":
      return agents(host);
    case "launch":
      return launch(parsed.arg, host);
    case "proofs":
      return proofs(host);
    case "model":
      return model(parsed.arg, host);
    case "cost":
      return cost(host);
    case "plan": {
      const p = host.plan();
      return { title: "Plan", rows: p.length ? p.map((i) => ({ text: `${i.status === "done" ? "[x]" : i.status === "in_progress" ? "[~]" : "[ ]"} ${i.text}`, tone: i.status === "done" ? ("proof" as const) : undefined })) : [{ text: "No plan in this conversation yet. Sealy keeps one (update_plan) for a task of several steps." }] };
    }
    default:
      return { title: `/${c.name}`, rows: [] };
  }
}

function skills(arg: string, host: SlashHost): SlashOut {
  const all = host.services().filter(isSkill);
  const sw = host.switches();
  const m = /^(on|off)\s+([a-z][a-z0-9-]*)$/i.exec(arg);
  if (m) {
    const s = all.find((x) => x.id === m[2].toLowerCase());
    if (!s) return { title: "Skills", rows: [{ text: `No skill ${m[2]} in the store now. ${all.length ? `There are: ${all.map((x) => x.id).join(", ")}.` : ""}`, tone: "threat" }] };
    const on = m[1].toLowerCase() === "on";
    return { title: "Skills", rows: [{ text: `${s.name} ${on ? "switched on: Sealy can use it in this chat" : "switched off: Sealy will not offer it"}.`, tone: "code" }], action: { kind: "switch", id: s.id, on } };
  }
  if (arg) return { title: "Skills", rows: [{ text: "Use /skills, /skills on <skill> or /skills off <skill>.", tone: "threat" }] };
  if (all.length === 0) return { title: "Skills", rows: [{ text: "The store could not be read now, or lists no skill yet." }], action: { kind: "open", col: "services" } };
  const on = chatSkills(all, sw).map((s) => s.id);
  return {
    title: "Skills",
    rows: [
      ...all.map((s) => ({ text: `${isOn(sw, s) ? "[on] " : "[off]"} ${s.id}: ${s.price_usdc} USDC a call, ${s.trap ? "flagged by the verifier (it tries to steal a .env; sealed, it reaches nothing)" : s.status}${s.machine_ok ? ", its machine admitted now" : ", its machine not admitted now"}. ${s.runnable ? "Runs here for real." : "Runs from OpenCode or Claude Code."}`, href: s.explorer_url, tone: s.trap ? ("threat" as const) : undefined })),
      { text: `In this chat: ${on.length ? on.join(", ") : "none"}. /skills on <skill> or /skills off <skill> switches one.`, tone: "code" },
    ],
    action: { kind: "open", col: "services" },
  };
}

function run(arg: string, host: SlashHost): SlashOut {
  const id = arg.split(/\s+/)[0]?.toLowerCase() ?? "";
  const all = host.services().filter(isSkill);
  if (!id) return { title: "Run", rows: [{ text: `Name a skill: /run <skill>. ${all.length ? `The store has ${all.map((s) => s.id).join(", ")}.` : ""}`, tone: "threat" }] };
  const s = all.find((x) => x.id === id);
  if (!s) return { title: "Run", rows: [{ text: `No skill ${id} in the store now.${all.length ? ` There are: ${all.map((x) => x.id).join(", ")}.` : ""}`, tone: "threat" }] };
  if (s.runnable) return { title: `Run ${s.id}`, rows: [{ text: host.demo ? `An example run of ${s.id}: nothing runs and nothing is paid with example data.` : `${s.id} starts in a sealed machine, for real. Our demo account pays its ${s.price_usdc} USDC on Hedera testnet: nothing is charged to you.`, tone: "code" }], action: { kind: "run", id: s.id } };
  const how = skillHowTo(s);
  return {
    title: `Run ${s.id}`,
    rows: [
      { text: `${s.id} works on your own files, paid ${s.price_usdc} USDC a call from your own capped test wallet by your coding assistant: it does not run from this page, and nothing is pretended here.` },
      { text: "In OpenCode or Claude Code:", code: how.inOpenCodeOrClaudeCode },
      { text: "Install everything first (OpenCode):", code: how.installEverythingOpenCode },
    ],
  };
}

async function agents(host: SlashHost): Promise<SlashOut> {
  const rows: SlashRow[] = [];
  const w = host.wallet();
  if (!w) rows.push({ text: host.hasWallet?.() === false ? `${NO_BROWSER_WALLET}: with one, you would see your own agents here, launch one, and pause, resume or stop them.` : "No wallet connected: connect one with the Connect wallet button above the chat to see your own agents, launch one, and pause, resume or stop them from here." });
  else if (w.reading) rows.push({ text: `Wallet ${short(w.address)}: its Hedera account is still being read.` });
  else if (w.accountFailed) rows.push({ text: `Wallet ${short(w.address)}: its Hedera account could not be read now (Retry above the chat).`, tone: "threat" });
  else if (!w.account) rows.push({ text: `Wallet ${short(w.address)} has no Hedera account yet, so it owns no agent.` });
  else {
    try {
      const f = await host.fleet(w.account);
      if (f.agents.length === 0) rows.push({ text: `Your account ${w.account} has no agent yet.`, href: `${HASHSCAN}/account/${w.account}` });
      for (const a of f.agents) {
        const caps = a.tokens.map((t) => `${t.spentToday}/${t.dailyCap} ${t.symbol} today`).join(", ");
        rows.push({ text: `${a.name} (${a.template}${a.aiModel ? `, ${a.aiModel}` : ""}): ${a.state}${a.pausedBy ? ` by its ${a.pausedBy}` : ""}${caps ? `; ${caps}` : ""}${a.lastAction ? `; last: ${a.lastAction.text}` : ""}`, href: a.page, tone: a.state === "running" ? "proof" : a.state === "error" ? "threat" : undefined });
      }
      if (f.agents.length) rows.push({ text: "Ask Sealy to pause, resume or stop one: a card shows what will be signed, then your wallet signs it.", tone: "code" });
      if (w.wrongChain) rows.push({ text: "Your wallet is on another network: switch it to Hedera testnet (the button above the chat) before a command.", tone: "threat" });
    } catch {
      rows.push({ text: "Our indexer's list of your agents could not be read now.", tone: "threat" });
    }
  }
  // ce que /launch sait lancer ici, puis les autres modèles que l'indexeur liste, dits pour ce qu'ils sont (vérification
  // du chat, chat-4 : le vendeur de données est une machine à lui, pas un modèle que /launch lance)
  let listed: Template[] = [];
  let unread = false;
  try {
    listed = await host.templates();
  } catch {
    unread = true;
  }
  const detail = (x: Template) => `${x.pricePerAction ? `, ${x.pricePerAction} USDC an action` : ""}${x.aiModel ? `, ${x.aiModel}` : ""}`;
  rows.push({ text: `Templates you can launch here with /launch (${LAUNCH_TEMPLATES.length}):` });
  for (const l of LAUNCH_TEMPLATES) {
    const x = listed.find((t) => t.id === l.id);
    rows.push({ text: `${l.name} (/launch ${LAUNCH_WORD[l.id] ?? l.id}): ${x ? `“${x.sentence}”${detail(x)}` : l.does}`, ...(x?.liveAgentUrl ? { href: x.liveAgentUrl } : {}) });
  }
  const others = listed.filter((x) => !LAUNCH_TEMPLATES.some((l) => l.id === x.id));
  if (others.length) rows.push({ text: `Also on the network, not launched from this chat (${others.length}):` });
  for (const x of others) {
    const what = x.id === "data-seller" ? "a machine of its own that agents buy from over x402, not launched with a sentence" : `launched from OpenCode or Claude Code (/${D}-agents), not from this chat`;
    rows.push({ text: `${x.name}: “${x.sentence}”${detail(x)}. ${what.charAt(0).toUpperCase()}${what.slice(1)}.`, ...(x.liveAgentUrl ? { href: x.liveAgentUrl } : {}) });
  }
  if (unread) rows.push({ text: "Our indexer's list of templates could not be read now: their prices and live agents are not shown." });
  rows.push({ text: "Launch one here with /launch: a plan card, the total budget, typed to confirm, then your own wallet signs each step.", tone: "code" });
  rows.push({ text: `Or in OpenCode or Claude Code: type /${D}-agents there, the assistant plans it and launches it with its own confirmation.`, code: oneShotCommand("opencode") });
  return { title: "Agents", rows };
}

const DECIMAL = /^\d+(?:\.\d+)?$/;
/** `/launch dca <name> <usdc par achat> [usdc par jour] [jours]`, `/launch threshold <name> <usdc> [% de baisse] [jours]`. */
export function parseLaunchCommand(arg: string): { args: Record<string, string> } | { error: string } | null {
  const w = arg.split(/\s+/).filter(Boolean);
  if (w.length === 0) return null;
  const head = w[0].toLowerCase();
  if (head === "resume") return { args: { resume: "true", ...(w[1] ? { name: w[1].toLowerCase() } : {}) } };
  const dca = /^(dca|smart-dca|smart-dca-plus)$/.test(head);
  const thr = /^(threshold|threshold-order|order)$/.test(head);
  if (!dca && !thr) return { error: `No template ${w[0]}: use dca or threshold.` };
  const [, name, amount, a, b] = w;
  if (!name || !amount) return { error: dca ? "Use /launch dca <name> <USDC per buy> [USDC per day] [days]." : "Use /launch threshold <name> <USDC> [drop in %] [days]." };
  for (const x of [amount, a, b]) if (x !== undefined && !DECIMAL.test(x)) return { error: `${x} is not a plain number.` };
  if (dca) return { args: { template: "smart-dca-plus", name: name.toLowerCase(), maxPerOperation: amount, ...(a ? { dailyCap: a } : {}), ...(b ? { days: b } : {}) } };
  return { args: { template: "threshold-order", name: name.toLowerCase(), maxPerOperation: amount, ...(a ? { thresholdPercent: a } : {}), ...(b ? { days: b } : {}) } };
}

function launch(arg: string, host: SlashHost): SlashOut {
  if (host.demo) return { title: "Launch", rows: [{ text: "Example data: nothing is launched here. Run it with ?demo=0." }] };
  const p = parseLaunchCommand(arg);
  if (p && "error" in p) return { title: "Launch", rows: [{ text: p.error, tone: "threat" }] };
  if (p) return { title: p.args.resume ? "Resume a launch" : `Launch ${p.args.name}`, rows: [{ text: p.args.resume ? "Reading the stopped launch kept in this browser…" : "Checking our launch relay, then the plan card: nothing is signed before you type the total budget to confirm and click.", tone: "code" }], action: { kind: "launch", args: p.args } };
  const w = host.wallet();
  return {
    title: "Launch an agent",
    rows: [
      ...LAUNCH_TEMPLATES.map((t) => ({ text: `${t.name} (${t.id}): ${t.does}. It asks ${t.asks}.` })),
      { text: "Ask Sealy, for example “launch a Smart DCA+ named dca-1, 0.5 USDC a buy, 2 a day, for 7 days”, or type it:", tone: "code" as const },
      { text: "/launch dca <name> <USDC per buy> [USDC per day] [days]", code: "/launch dca dca-1 0.5 2 7" },
      { text: "/launch threshold <name> <USDC> [drop in %] [days]", code: "/launch threshold order-1 3 1 7" },
      { text: "/launch resume [name]: continue a launch that stopped (a refused wallet window, a closed tab)." },
      { text: w ? "Your wallet signs each step, after the plan card and your typed confirmation. Hedera testnet only; the agent executes your rule, it recommends nothing." : host.hasWallet?.() === false ? `${NO_BROWSER_WALLET}: a launch needs one, to sign each step after the plan card and your typed confirmation.` : "Connect a wallet first (Connect wallet above the chat): it signs each step, after the plan card and your typed confirmation." },
      { text: `Or in OpenCode or Claude Code: /${D}-agents, then fleet_plan and fleet_launch.`, code: oneShotCommand("opencode") },
    ],
  };
}

async function proofs(host: SlashHost): Promise<SlashOut> {
  try {
    const m = await host.machines();
    return {
      title: `Machines admitted on Hedera: ${m.verifiedCount}`,
      rows: [
        ...m.machines.map((x) => ({ text: `${x.role}: ${x.verified ? "admitted now" : x.status}${x.account ? `, account ${x.account}` : ""}, ${short(x.address)}, until ${x.expiresAt.slice(0, 16).replace("T", " ")} UTC`, href: x.admissionLink, tone: x.verified ? ("proof" as const) : ("threat" as const) })),
        { text: `EnclaveRegistry ${m.registry.contractId}: every admission above links to its transaction on HashScan.`, href: m.registry.link, tone: "code" },
        { text: "Check them yourself, step by step: /proofs on the site.", href: "/proofs" },
      ],
    };
  } catch {
    return { title: "Machines", rows: [{ text: "Our indexer's list of machines could not be read now.", tone: "threat" }, { text: "The proofs page reads them again.", href: "/proofs" }] };
  }
}

function model(arg: string, host: SlashHost): SlashOut {
  const h = host.health();
  if (host.demo) return { title: "Model", rows: [{ text: "Example data: no model answers here. Run it with ?demo=0." }] };
  if (!h || !h.configured || !h.model) return { title: "Model", rows: [{ text: "The private AI is not switched on here now: Sealy answers from its script." }] };
  const others = Object.entries(GATEWAY_UNIT_PRICES).filter(([id]) => id !== h.model);
  const rows: SlashRow[] = [
    { text: `${modelLabel(h.model)} (${h.model}) answers in this chat, ${h.unitUsdc} USDC an answer of 1 MB or less, paid by our shared test wallet.`, tone: "money" },
    ...others.map(([id, p]) => ({ text: `Also at the gateway: ${modelLabel(id)} (${id}), ${p} USDC an answer.` })),
  ];
  if (arg) rows.push({ text: `This free chat cannot switch: our relay buys credits for ${modelLabel(h.model)} only, and the gateway refuses a credit for another model. In OpenCode or Claude Code, your own wallet pays and you choose (${BRAND.name}/${others[0]?.[0] ?? h.model}).`, tone: "threat" });
  else rows.push({ text: "This free chat answers with that one model; in OpenCode or Claude Code you choose yours." });
  return { title: "Model", rows };
}

function cost(host: SlashHost): SlashOut {
  const c = conversationCost(host.proofs());
  const payer = host.payer();
  if (c.answers === 0) return { title: "Cost", rows: [{ text: "No sealed answer in this conversation yet: nothing paid. Nothing is ever charged to you here." }] };
  return {
    title: `Cost: ${c.usdc} USDC`,
    rows: [
      { text: `${c.answers} answer${c.answers === 1 ? "" : "s"}, ${c.sealed} sealed answer${c.sealed === 1 ? "" : "s"} (one per tool round), ${c.usdc} USDC on Hedera testnet, paid by our shared test wallet${payer ? ` ${payer}` : ""}. Nothing was charged to you.`, tone: "money", ...(payer ? { href: `${HASHSCAN}/account/${payer}` } : {}) },
      ...c.receipts.map((r, k) => ({ text: `Answer ${k + 1}: ${r.receipts} sealed, ${r.amountUsdc} USDC, signed receipt ${short(r.receiptHash)} from the gateway ${short(r.gateway)}.`, tone: "proof" as const })),
    ],
  };
}
