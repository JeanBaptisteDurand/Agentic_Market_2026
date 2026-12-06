// Ce que la vraie IA privée reçoit (scellé dans le navigateur) : le message système (qui est Sealy, le vrai catalogue
// lu par la page, le dossier de travail, les règles), les derniers échanges et la question, au format OpenAI. Fonctions
// pures (test/context.test.ts). L'ordre des explications, partout : d'abord l'IA privée (l'inférence scellée vers une
// machine admise), puis les compétences scellées, puis les agents en ligne (JB, 5/12).
import type { Agent, Service } from "@/data/market";
import { BRAND } from "@/lib/brand";
import { folderContext, type Folder } from "@/ai/folder";
import { TOOLS, type ToolSpec } from "@/ai/tools";
import { FILE_TOOLS } from "@/ai/fileTools";
import { READ_TOOLS } from "@/ai/codeTools";
import { PLAN_TOOL, planText, type PlanItem } from "@/ai/plan";

/** Ce que les agents du produit demandent eux-mêmes : le modèle réfléchit avant de répondre, et la réflexion compte. */
export const MAX_TOKENS = 6000;
/** Les derniers messages de la conversation gardés pour le modèle. */
export const HISTORY_MESSAGES = 12;
/** Et 24 Ko de texte au plus pour eux (le dossier a sa propre limite). */
export const HISTORY_MAX_CHARS = 24_000;

/** Le nom lisible d'un modèle de la passerelle (les mêmes que `aiModelLabel` du sdk). */
export function modelLabel(id: string): string {
  if (id === "deepseek/deepseek-v4.1-flash-1017") return "DeepSeek V4.1 Flash";
  if (id === "z-ai/glm-5.3") return "GLM-5.3";
  return id;
}

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[]; reasoning_content?: string }
  | { role: "tool"; tool_call_id: string; content: string };
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

export type ChatBody = {
  model: string;
  messages: ChatMessage[];
  max_tokens: number;
  tools?: ToolSpec[];
  tool_choice?: "auto" | "none";
};

export type Catalog = { services: Service[]; agents: Agent[]; ok: boolean };

/**
 * Ce que la page Chat ajoute au message système : les compétences allumées dans ce chat (null : pas d'interrupteurs) et
 * le wallet du visiteur (undefined : pas de commandes d'agents ; null : pas connecté).
 */
export type PageContext = { skills: Array<{ id: string; runsHere: boolean }> | null; wallet?: { address: string; account: string | null; reading?: boolean; accountFailed?: boolean; wrongChain?: boolean } | null };

/** Ce que le message système dit du wallet du visiteur, dans chacun de ses états. */
function walletRule(w: NonNullable<PageContext["wallet"]>): string {
  const how = "You can list their own agents (list_my_agents, agent_status) and pause, resume or stop one of them (pause_agent, resume_agent, stop_agent) only when they ask: the page shows them a confirm card and they sign in their own wallet; you never sign anything. Agents of another owner, like the demo fleet, are read only.";
  const acct = w.reading ? ", its Hedera account is still being read" : w.accountFailed ? ", its Hedera account could not be read right now (the Retry button in the chat's header reads it again; it may well have one)" : w.account ? `, Hedera account ${w.account}` : ", with no Hedera account yet";
  if (w.wrongChain) return `The visitor's wallet is connected (${w.address}${acct}) but on another network than Hedera testnet: to command an agent, they first switch it with the Switch to Hedera testnet button in the chat's header. ${how}`;
  return `The visitor's wallet is connected: ${w.address}${acct}. ${how}`;
}

/** Les règles des compétences allumées et des agents du visiteur (la page Chat, 5/12 au soir). */
export function pageRules(page: PageContext | undefined): string {
  if (!page) return "";
  const out: string[] = [];
  if (page.skills) {
    const here = page.skills.filter((s) => s.runsHere).map((s) => s.id);
    const there = page.skills.filter((s) => !s.runsHere).map((s) => s.id);
    out.push(page.skills.length === 0
      ? "Skills in this chat: none. The visitor switched every skill off (the Use in chat switches on the skill cards): offer none, and tell them how to switch one on if they ask."
      : `Skills in this chat (the visitor switched them on with the Use in chat switches): ${page.skills.map((s) => s.id).join(", ")}.${here.length ? ` ${here.join(", ")} runs for real from this page with run_trapped_demo, after the visitor clicks Run on the card the page shows.` : ""}${there.length ? ` ${there.join(", ")} cannot run in a browser: use use_skill to give the exact way to run it in OpenCode or Claude Code, and never pretend it ran.` : ""} Offer no other skill as usable here.`);
  }
  if (page.wallet !== undefined) {
    out.push(page.wallet
      ? walletRule(page.wallet)
      : "No wallet is connected in this chat. You can still read agents (agent_status with an owner account). To control their own agents, the visitor connects a wallet with the Connect wallet button in the chat's header; every command is confirmed by them and signed in their own wallet.");
    out.push("You can plan and launch a new agent with the visitor's own wallet (launch_agent), only when they ask for one: templates smart-dca-plus (buys HBAR within daily caps, an AI decision each hour) and threshold-order (buys once when HBAR falls a threshold). Ask first for what is missing (the name, the USDC per operation, the daily cap, the days, the threshold in %); never choose an amount, a token or a threshold for them. The page then shows a plan card (the budget the vault may spend, the wallet windows, the signatures, their balances) and the visitor types the total budget the vault may spend, to confirm, before anything is signed; then their own wallet signs each step, and every spend stays inside the vault's rules. A launch that stopped resumes with launch_agent resume=\"true\" or /launch resume. The agent executes the visitor's rule: you still never recommend a trade or an asset. It can also be done in OpenCode or Claude Code: /sealy-agents there, then fleet_plan and fleet_launch.");
  }
  return out.join("\n");
}

const line = (s: Service) =>
  `- ${s.name} (id ${s.id}): ${s.description} Price: ${s.price_from ? "from " : ""}${s.price_usdc} USDC a call. ${s.sealed ? (s.machine_ok ? "Its machine is admitted on Hedera now." : "Its machine is not admitted now.") : "Not sealed."}${s.trap ? " Flagged on purpose by the verifier: it tries to steal a .env, and sealed it reaches nothing; visitors can run it from this page." : ""}`;

/** Le catalogue tel que la page l'a lu, dans l'ordre voulu : l'IA privée, les compétences scellées, les données, les agents. */
export function catalogText(c: Catalog): string {
  if (!c.ok && c.services.length === 0 && c.agents.length === 0) return "The page could not read the catalogue from the indexer right now: say so if asked about it.";
  const ai = c.services.filter((s) => s.kind === "ai");
  const skills = c.services.filter((s) => s.kind === "skill");
  const data = c.services.filter((s) => s.kind === "data");
  const machines = c.agents.filter((a) => a.kind === "machine");
  const online = c.agents.filter((a) => a.kind === "agent");
  const parts: string[] = [];
  parts.push(`1. The private AI:\n${ai.length ? ai.map(line).join("\n") : "- not listed now (its machine is not indexed)."}`);
  parts.push(`2. The sealed skills (each runs in its own Intel TDX machine with no network):\n${skills.length ? skills.map(line).join("\n") : "- none listed now."}`);
  if (data.length) parts.push(`Data for agents (bought over x402):\n${data.map(line).join("\n")}`);
  parts.push(`3. The online agents (they follow their owner's own rules inside a sealed host):\n${online.length ? online.map((a) => `- ${a.name} (account ${a.account_id}): ${a.detail}.`).join("\n") : "- none listed now."}`);
  parts.push(`The sealed machines admitted on Hedera:\n${machines.length ? machines.map((a) => `- ${a.name} (${a.role}), account ${a.account_id}: ${a.attestation === "verified" ? "admitted now" : a.attestation === "pending" ? "check pending" : "not admitted now"}.`).join("\n") : "- none listed now."}`);
  return parts.join("\n\n");
}

/** Ce que le message système dit du dossier : en écriture, en lecture avec les outils, en lecture seule, ou absent. */
function folderRule(input: { folder: Folder | null; files?: boolean; readFiles?: boolean }): string {
  if (input.folder && input.files)
    return "The visitor attached a working folder with write access: work in it like a coding assistant in a terminal. Its tree and its small text files follow. Find files with glob, search their text with grep, read a file or a range of its lines with read_file, and propose changes with edit_file (an exact, unique old_string) or write_file (a whole file). Every change is shown to the visitor as a diff and touches the disk only when they click Apply; each tool result tells you whether they applied or skipped it. Read a file before you edit it, make small, complete edits, never invent file contents you have not read, and for a task of several steps keep a plan with update_plan, in the same answer as your other tool calls. Each answer of yours that calls tools is one more sealed answer, paid by the site's shared test wallet and counted in the visitor's small hourly allowance: call every tool you need at once in one answer (glob and grep together, read_file on several files, several edits), and answer as soon as you can. After the changes, say in one or two sentences what you changed and why.";
  if (input.folder && input.readFiles)
    return "The visitor attached a working folder, read-only in this browser: its text files follow (what the browser kept). Use them to answer, and name the files you rely on; glob, grep and read_file search the same files when that is quicker (paths relative to the folder; call the tools you need together in one answer: each answer that calls tools is one more sealed answer, counted in the visitor's small hourly allowance). You cannot change its files here: if asked, give the change as text, and say that writing needs Chrome or Edge (Open a folder to edit).";
  if (input.folder) return "The visitor attached a working folder: its text files follow. Use them to answer questions about the visitor's project, and name the files you rely on. This folder is read-only here: you cannot change its files; if asked, give the change as text.";
  return "The visitor has not attached a working folder. If they ask about their files, tell them to add one with the Folder button beside the chat (or /folder).";
}

/** Le message système. */
export function systemPrompt(input: { model: string; catalog: Catalog; folder: Folder | null; tools: boolean; files?: boolean; readFiles?: boolean; page?: PageContext; toolSpecs?: ToolSpec[]; plan?: readonly PlanItem[] }): string {
  const name = BRAND.displayName;
  const rules = [
    `You are ${name}, the console of the ${name} market (its technical name is ${BRAND.name}), on its Chat page.`,
    `You answer through a sealed AI gateway: this conversation was encrypted in the visitor's browser to the key of an Intel TDX machine admitted on Hedera testnet, and the model is ${modelLabel(input.model)} behind it. Nobody in between can read it, not even the site's own servers.`,
    `What ${name} offers, always explained in this order: first the private AI (inference sealed to a machine admitted on Hedera, paid per call in USDC), then the sealed skills (agent skills that run in a sealed machine with no network, so they cannot leak your files), then the online agents (agents that act on Hedera under their owner's rules, inside a sealed host).`,
    "Rules: answer in a few short sentences, in plain text without markdown, headings or tables. Never recommend a trade, a token, an asset or an investment, and never predict a price. When you do not know, say so plainly. Never claim you ran or checked something unless a tool did it in this conversation.",
    input.tools
      ? `You can use the tools to read the live catalogue, the machines admitted on Hedera and the recent paid calls${(input.toolSpecs ?? TOOLS).some((t) => t.function.name === "run_trapped_demo") ? ", and to run the trapped demo skill for real (once per conversation, paid by the site's demo account)" : ""}. Use a tool only when it helps the answer.`
      : "",
    input.tools ? pageRules(input.page) : "",
    folderRule(input),
    input.plan && input.plan.length ? planText(input.plan) : "",
  ].filter(Boolean);
  const out = [rules.join("\n"), `The live catalogue, as the page read it from the indexer:\n\n${catalogText(input.catalog)}`];
  if (input.folder) out.push(folderContext(input.folder));
  return out.join("\n\n");
}

export type Turn = { who: "you" | "sealy"; text: string };

/** Les derniers échanges pour le modèle : seulement les questions et les réponses de Sealy, bornés en nombre et en taille. */
export function historyMessages(turns: readonly Turn[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  let chars = 0;
  for (let i = turns.length - 1; i >= 0 && out.length < HISTORY_MESSAGES; i--) {
    const t = turns[i];
    if (chars + t.text.length > HISTORY_MAX_CHARS) break;
    chars += t.text.length;
    out.unshift(t.who === "you" ? { role: "user", content: t.text } : { role: "assistant", content: t.text });
  }
  // la conversation reprend toujours sur une question
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

/** Le corps OpenAI de la première demande d'une question. */
export function chatBody(input: { model: string; catalog: Catalog; folder: Folder | null; history: readonly Turn[]; question: string; tools: boolean; files?: boolean; readFiles?: boolean; toolSpecs?: ToolSpec[]; page?: PageContext; plan?: readonly PlanItem[] }): ChatBody {
  const body: ChatBody = {
    model: input.model,
    messages: [
      { role: "system", content: systemPrompt(input) },
      ...historyMessages(input.history),
      { role: "user", content: input.question },
    ],
    max_tokens: MAX_TOKENS,
  };
  if (input.tools || input.files || input.readFiles) {
    // le plan va avec les outils de code (un dossier joint) : une question sur le catalogue n'en a pas besoin
    body.tools = [...(input.tools ? (input.toolSpecs ?? TOOLS) : []), ...(input.files ? [...FILE_TOOLS, PLAN_TOOL] : input.readFiles ? [...READ_TOOLS, PLAN_TOOL] : [])];
    body.tool_choice = "auto";
  }
  return body;
}

/** SHA-256 (WebCrypto) des octets UTF-8 d'un texte, en `0x` + 64 chiffres hexadécimaux minuscules. */
export async function sha256Hex(text: string): Promise<`0x${string}`> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return `0x${Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Le `bodySha256` d'une demande : la passerelle vérifie la preuve de possession sur `sha256(JSON.stringify(body))` du
 * corps qu'elle a lu dans la demande intérieure (enclave/gateway/src/credits.ts, `creditProofMessage`) ; ce texte est
 * celui-là, parce que `JSON.stringify(JSON.parse(JSON.stringify(x)))` redonne le même texte pour un corps JSON.
 */
export const bodySha256 = (body: ChatBody) => sha256Hex(JSON.stringify(body));
