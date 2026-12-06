// La page Chat (le 5/12 au soir, l'ancienne page Market : « Market ne colle pas », JB ; /chat, et /market en reste
// l'alias). Les compétences s'allument dans le chat (« Use in chat » sur chaque carte, src/ai/skills.ts) et deviennent
// des outils de Sealy ; le visiteur connecte son wallet dans la tête de la page et commande ses propres agents depuis le
// chat (pause, reprise, arrêt), chaque commande confirmée par une carte puis signée dans son wallet (src/ai/agents.ts).
// Treizième retour : trois colonnes (agents on-chain, console de Sealy, services), mode « Operate ».
// Quinzième retour (le quatorzième est rejeté) : on garde le dessin du treizième, mais les panneaux sont en verre
// teinté presque opaque, avec sous le verre la rampe de pixels tramés en texture ; moins d'aplats sur les commandes
// (contours et fantômes, une seule action pleine à la fois) ; une recherche dans les agents ; c'est toujours la tête
// de Sealy qui répond (sa bulle, et son petit visage tramé devant chacun de ses messages) ; on le voit réfléchir
// pendant la demande (yeux en l'air, tête penchée, points qui battent dans la bulle et dans le fil, un bourdonnement).
// Mêmes verrous que l'accueil : deux encres, l'eau tramée, Sealy et ses anneaux, la palette menace / vérifié /
// argent, le son coupable, les titres en pixels. Depuis le 5/12, les données sont les vraies (l'indexeur, testnet) ;
// ?demo=1 montre des données d'exemple et le dit. Seule la compétence piégée se lance d'ici, pour de vrai.
// Au téléphone : trois onglets (Agents, Chat, Services), le chat d'abord.
// Le 5/12 à 23 h (JB : « notre chat, exactement comme si c'était Claude Code ou OpenCode, en ligne ») : les commandes
// « / » avec leur menu (src/ai/slash.ts), les outils de code (glob, grep, read_file par plage, les écritures avec leurs
// cartes, le plan), chaque appel d'outil en une ligne dépliable, le texte du modèle entre ses tours d'outils, la ligne
// d'état sous la saisie, Échap ou Stop qui interrompt la réponse et ses tours d'outils, ↑ qui rappelle les invites
// (src/ai/Terminal.tsx).
// Le 5/12 à 23 h 10 (JB) : un agent se lance aussi d'ici, avec le wallet du visiteur (`launch_agent` et `/launch`,
// src/ai/launchChat.ts) : la santé du relais, la carte du plan, le nom de l'agent tapé, puis chaque étape signée dans son
// wallet, une ligne par étape avec ses liens HashScan ; l'état est gardé dans ce navigateur, `/launch resume` reprend.
import { useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { startClock } from "@/lib/clock";
import { state, emit } from "@/lib/store";
import { prefersReduced } from "@/lib/utils";
import { sfx } from "@/lib/sound";
import { Seal, sealReady, sealThink, motion as sealMotion } from "@/components/Seal";
import { startWater, water } from "@/components/Water";
import { SiteNav } from "@/components/SiteNav";
import { Logo } from "@/components/Logo";
import { startPixelTitles } from "@/components/PixelTitle";
import { PROMPTS, replyTo, type Agent, type Service, type Attestation, type Reply } from "@/data/market";
import { api, type ApiState, type RunOutcome } from "@/data/api";
import { CLI_FROM_CLONE, cliCommand, oneShotCommand } from "@/lib/brand";
import { UnpublishedNote } from "@/components/Unpublished";
import { TourButton } from "@/components/TourButton";
import { ChatsDrawer, FolderDrawer } from "@/components/ChatDrawers";
import { readFolder, folderMemo, type Folder, type FolderMemo } from "@/ai/folder";
import { answerOrScript, answersLeftToday, createAiChat, exampleAnswer, failureLine, AiError, type AiHealth, type Outcome, type Proof } from "@/ai/chat";
import { PlanView, PromptBox, SlashBlock, StatusLine, ToolRowView } from "@/ai/Terminal";
import { isSlashInput, parseSlash, parseTemplates, runSlash, type SlashAction, type SlashHost, type SlashOut } from "@/ai/slash";
import { conversationCost, type ToolRow } from "@/ai/transcript";
import type { PlanItem } from "@/ai/plan";
import { modelLabel } from "@/ai/context";
import { browserStore, createHistory, newChatId, titleOf, type ChatSummary, type SavedLine } from "@/ai/history";
import type { Turn } from "@/ai/context";
import type { ToolHost, TrapSummary } from "@/ai/tools";
import type { FileHost } from "@/ai/fileTools";
import { createChangeBook } from "@/ai/changes";
import { ChangeBatch } from "@/ai/ChangeCard";
import { canWriteFolder, pickWritableFolder, snapshotWorkspace, type WsDir } from "@/ai/workspace";
import { HASHSCAN, accountUrl } from "@/data/live";
import { browserSwitchStore, chatSkills, isOn, isSkill, readSwitches, writeSwitches, type Switches } from "@/ai/skills";
import { readChatFleet, type AgentHost } from "@/ai/agents";
import { browserLaunchStore, runLaunchTool, type LaunchHost, type LaunchView } from "@/ai/launchChat";
import { useChatWallet } from "@/ai/useChatWallet";
import { ConfirmCard, LaunchSteps, SkillSwitch, SkillsLine, WalletChip, type Confirm } from "@/ai/ChatParts";

declare global { interface Window { __frontReady?: boolean } }

type Role = "code" | "proof" | "money" | "threat";
type Line = {
  id: number; who: "you" | "sealy" | "sys" | "changes" | "confirm" | "tool" | "plan" | "cmd" | "launch"; text: string; role?: Role; href?: string; card?: string; shown: number;
  /** une ligne d'outil (who: "tool"), le plan tel que le modèle l'a écrit (who: "plan"), la réponse d'une commande (who: "cmd") */
  row?: ToolRow; plan?: PlanItem[]; cmd?: SlashOut;
  /** une commande « / » tapée : jamais envoyée au modèle comme une question */
  slash?: boolean;
  /** les cartes des modifications proposées dans une réponse (who: "changes"), jamais gardées dans l'historique */
  batch?: string;
  open?: "agents" | "services"; command?: string; next?: string[]; retry?: string;
  /** une réponse de la vraie IA privée, et sa preuve (passerelle admise, reçu signé vérifié) */
  proof?: Proof; ai?: boolean;
  /** une carte à confirmer (who: "confirm") : lancer la compétence piégée, signer une commande d'agent */
  confirm?: Confirm;
  /** les étapes d'un lancement d'agent (who: "launch"), lues dans `launchViews` sous cette clé */
  launchKey?: number;
};
/** Les interrupteurs « Use in chat », gardés dans ce navigateur. */
const switchStore = browserSwitchStore();
/** Les lancements d'agents en cours ou arrêtés, gardés dans ce navigateur (`/launch resume`). */
const launchStore = browserLaunchStore();
type Tab = "agents" | "chat" | "services";

const ago = (ts: string) => {
  const s = Math.max(1, Math.floor(Date.now() / 1000 - parseFloat(ts)));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`;
};
const ATT: Record<Attestation, string> = { verified: "Machine verified", pending: "Check pending", revoked: "Not admitted now" };
// the one line that installs everything and starts OpenCode through the sealed bridge (the hosted installer)
const INSTALL = oneShotCommand("opencode");
/** Une commande du CLI lancée depuis un clone : pas de bouton Copy (elle ne marche que dans le dépôt), la note le dit. */
const fromClone = (cmd: string) => cmd.startsWith(`node ${CLI_FROM_CLONE}`);
// l'ordre des explications, partout dans le chat : l'IA privée, puis les compétences scellées, puis les agents en ligne
const HELLO = api.demo
  ? "Hi! I'm Sealy. This page shows example data: a typed question gets an example answer here, not the private AI. Ask for a skill, or pick a chip."
  : "Hi! I'm Sealy. Ask me anything: a private AI answers, sealed in your browser to a machine Hedera admitted. Open a folder and I search, read and edit it like a coding assistant; I use the skills you switch on, and with your wallet connected I launch, pause, resume or stop your own agents. Type / for commands.";
// ?think=1 fige Sealy en réflexion (captures)
const FREEZE_THINK = new URLSearchParams(location.search).get("think") === "1";
// ?ai=thinking|answer|error : les états de la vraie IA, sans aucun appel (captures)
const AI_MODE = ((m) => (m === "thinking" || m === "answer" || m === "error" ? m : null))(new URLSearchParams(location.search).get("ai"));
/** La vraie IA privée, scellée depuis ce navigateur (src/ai/chat.ts), et l'historique gardé dans ce navigateur. */
const aiChat = createAiChat();
const chatHistory = createHistory(browserStore());
/** Les demandes du script (les puces, « Try again ») ; tout autre texte tapé va à l'IA privée quand elle répond. */
const SCRIPTED = new Set([...PROMPTS, "try again"].map((p) => p.toLowerCase()));
const shortHex = (h: string) => `${h.slice(0, 6)}…${h.slice(-4)}`;
/** Une lecture d'une commande « / » s'arrête après 15 s (comme src/data/api.ts). */
const SLASH_READ_MS = 15_000;
const HOUR_MS = 3_600_000;
type AiState = { health: AiHealth | null; payer: string | null; state: "reading" | "on" | "off" };

function Status({ a }: { a: Attestation }) {
  return (
    <span className={`mk-status mk-status-${a}`}>
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
        {a === "verified" ? <path d="M2 6.5l2.5 2.5L10 3.5" fill="none" stroke="currentColor" strokeWidth="2" /> : a === "revoked" ? <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="2" /> : <circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 2" />}
      </svg>
      {ATT[a]}
    </span>
  );
}

function Price({ s }: { s: Service }) {
  return (
    <a className="mk-price" href={s.hashscan_url} target="_blank" rel="noreferrer" title="See the account on HashScan">
      <Logo name="usdc" x={0} y={0} w={16} h={16} className="mk-usdc" standalone />
      {s.price_from && <small>from</small>}<span className="mk-price-n">{s.price_usdc}</span><small>USDC/call</small>
    </a>
  );
}

/** Le bouton Run : occupé pendant que le service tourne (aria-busy, « Running »), inactif pendant une autre demande.
 *  Seule la compétence piégée tourne d'ici ; pour les autres, « How to run » donne la vraie façon de les lancer. */
function RunButton({ s, running, busy, onRun }: { s: Service; running: boolean; busy: boolean; onRun: () => void }) {
  return (
    <button className={`btn btn-line btn-md${running ? " is-running" : ""}`} disabled={busy} aria-busy={running || undefined} onClick={onRun}
      aria-label={running ? `${s.name} is running` : s.runnable ? `Run ${s.name} for real, sealed` : `How to run ${s.name}`}>
      {running ? "Running" : s.runnable ? "Run" : "How to run"}
    </button>
  );
}

/** Une commande à lancer : Copy seulement si elle marche telle quelle ; depuis un clone, la note et le lien du dépôt. */
function Cmd({ text, copied, onCopy }: { text: string; copied: boolean; onCopy: (t: string) => void }) {
  const clone = fromClone(text);
  return (
    <div className="mk-cmd">
      <code><span aria-hidden="true">$ </span>{text}</code>
      {!clone && <button className="btn btn-line btn-md" onClick={() => onCopy(text)} aria-live="polite">{copied ? "Copied" : "Copy"}</button>}
      {clone && <UnpublishedNote className="mk-cmd-note" />}
    </div>
  );
}

/** L'état d'un service : scellé dans une machine TDX ; la compétence piégée porte aussi le drapeau du vérificateur. */
function SvcStatus({ s }: { s: Service }) {
  const x = <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="2" /></svg>;
  return (
    <span className="svc-statuses">
      {s.trap && <span className="svc-status svc-open">{x}Flagged</span>}
      {s.status === "stopped" && <span className="svc-status svc-open">{x}Stopped now</span>}
      {s.sealed && s.machine_ok && <span className="svc-status svc-sealed"><i className="svc-dot" aria-hidden="true" />Sealed in TDX</span>}
      {s.sealed && !s.machine_ok && <span className="svc-status svc-open">{x}Machine not admitted now</span>}
    </span>
  );
}

/** Sous une réponse de la vraie IA : à qui elle a été scellée, le reçu signé vérifié, qui a payé. */
function ProofLine({ p }: { p: Proof }) {
  return (
    <p className="mk-proof">
      <span className="mk-sys-mark" aria-hidden="true" />
      <span>
        Sealed to the gateway <a href="/inference">{shortHex(p.gateway)}</a> admitted on Hedera. {p.receipts > 1 ? `${p.receipts} sealed answers, each signed receipt checked` : "Signed receipt checked"} <code title={p.receiptHash}>{shortHex(p.receiptHash)}</code>. Paid by our shared test wallet: {p.units} unit{p.units === 1 ? "" : "s"}, {p.amountUsdc} USDC
        {p.ledgerTopic && <>. <a href={`${HASHSCAN}/topic/${p.ledgerTopic}`} target="_blank" rel="noreferrer">Its books on HashScan</a></>}
        {p.example && <span className="mk-simtag">example</span>}
      </span>
    </p>
  );
}

/** Près de la saisie : gratuit ici, qui paie, combien de réponses restent aujourd'hui. */
function FreeLine({ ai }: { ai: AiState }) {
  if (api.demo) return <p className="mk-free" data-front-free>Example data: a typed question gets an example answer here, not the private AI.</p>;
  if (ai.state === "reading") return <p className="mk-free" data-front-free>Reading the private AI's status…</p>;
  if (ai.state === "off" || !ai.health) return <p className="mk-free" data-front-free>The private AI is not switched on here now: Sealy answers from its script.</p>;
  const left = answersLeftToday(ai.health);
  return (
    <p className="mk-free" data-front-free>
      Free here: our shared test wallet {ai.payer ? <a href={accountUrl(ai.payer)} target="_blank" rel="noreferrer">{ai.payer}</a> : "account"} pays each sealed answer, {ai.health.unitUsdc} USDC, on Hedera testnet. {left === 0 ? "Today's answers are used up." : `${left} answer${left === 1 ? "" : "s"} left today.`}
      {AI_MODE && <span className="mk-simtag">example</span>}
    </p>
  );
}

/** Les états d'une colonne avant sa liste : lecture de l'indexeur, échec, liste vide. */
function ColState({ state, what, onRetry }: { state: ApiState; what: "agents" | "services"; onRetry: () => void }) {
  if (state === "ready") return null;
  if (state === "loading") return (
    <div className="mk-state mk-loading" role="status">
      <span className="sr-only">Reading the {what} from the indexer</span>
      {[0, 1, 2].map((i) => <div key={i} className="mk-ghost" aria-hidden="true"><i /><i /><i /></div>)}
    </div>
  );
  if (state === "error") return (
    <div className="mk-state mk-error" role="alert">
      <p className="mk-state-h">The indexer did not answer.</p>
      <p>The {what} list could not be read. Nothing else is affected.</p>
      <button className="btn btn-line btn-md" onClick={onRetry}>Try again</button>
    </div>
  );
  return (
    <div className="mk-state mk-none">
      <p className="mk-state-h">{what === "agents" ? "No agent is indexed yet." : "No skill is listed yet."}</p>
      <p>{what === "agents" ? "Agents appear here once they make a call on Hedera." : "Skills appear here once a creator lists one."}</p>
    </div>
  );
}

export default function Chat() {
  const waterCv = useRef<HTMLCanvasElement>(null);
  const section = useRef<HTMLElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<"agents" | "chat" | "services">("chat");
  const [query, setQuery] = useState("");
  const [agentQuery, setAgentQuery] = useState("");
  const [sealedOnly, setSealedOnly] = useState(false);
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [input, setInput] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [thinking, setThinking] = useState(FREEZE_THINK || AI_MODE === "thinking");
  const queue = useRef<Line[]>([]);
  const typing = useRef<number | null>(null);
  const nextId = useRef(1);
  const busy = useRef(false);
  const dock = useRef<HTMLDivElement>(null);
  const ringsCv = useRef<HTMLCanvasElement>(null);
  const [runningSvc, setRunningSvc] = useState<string | null>(null);
  // bloc 2 : l'indexeur (simulé) se lit au chargement ; chaque colonne a ses états
  const [agents, setAgents] = useState<Agent[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [agentsState, setAgentsState] = useState<ApiState>("loading");
  const [servicesState, setServicesState] = useState<ApiState>("loading");
  const [isBusy, setIsBusy] = useState(false);
  const [flash, setFlash] = useState<"agents" | "services" | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const loaded = useRef<Promise<void>>(Promise.resolve());
  const data = useRef({ agents: [] as Agent[], services: [] as Service[], ok: true, installCommand: INSTALL });
  const setBusyBoth = (v: boolean) => { busy.current = v; setIsBusy(v); };
  // ----- la vraie IA privée : le dossier de travail (en mémoire seulement), l'historique (dans ce navigateur), l'état -----
  const [panel, setPanel] = useState<"folder" | "chats" | null>(null);
  const [folder, setFolder] = useState<Folder | null>(null);
  const folderRef = useRef<Folder | null>(null);
  const [reading, setReading] = useState(false);
  const [memo, setMemo] = useState<FolderMemo | null>(null);
  const [chats, setChats] = useState<ChatSummary[]>(() => chatHistory.list());
  const chatId = useRef<string | null>(null);
  const chatCreated = useRef("");
  const toolState = useRef({ trapUsed: false });
  const [ai, setAi] = useState<AiState>({ health: null, payer: null, state: "reading" });
  const [aiWaiting, setAiWaiting] = useState(AI_MODE === "thinking");
  // ----- le dossier en écriture (Chrome, Edge) : la poignée en mémoire, les modifications proposées, le tour en cours -----
  const rootRef = useRef<WsDir | null>(null);
  const [canWrite] = useState(() => canWriteFolder());
  const [, setBookVersion] = useState(0);
  const book = useRef(createChangeBook({ root: () => rootRef.current, onChange: () => setBookVersion((v) => v + 1) })).current;
  const [aiRound, setAiRound] = useState(0);
  /** L'heure de chaque réponse scellée demandée depuis cette page : le plafond horaire du relais en compte autant (F4). */
  const roundTimes = useRef<number[]>([]);
  const [awaitingChoice, setAwaitingChoice] = useState(false);
  const linesRef = useRef<Line[]>([]);
  linesRef.current = lines;
  // ----- les compétences allumées dans le chat, le wallet du visiteur, les cartes à confirmer -----
  const [switches, setSwitches] = useState<Switches>(() => readSwitches(switchStore));
  const switchesRef = useRef(switches);
  switchesRef.current = switches;
  const wallet = useChatWallet();
  const [decided, setDecided] = useState<Record<number, "ok" | "skip">>({});
  const waiters = useRef(new Map<number, (ok: boolean) => void>());
  const nextConfirm = useRef(1);
  // ----- les lancements d'agents : leurs blocs d'étapes dans le fil -----
  const [launchViews, setLaunchViews] = useState<Record<number, LaunchView>>({});
  const launchBlocks = useRef(new Map<string, number>());
  const nextLaunch = useRef(1);
  /** Montre une carte dans le fil et attend le choix du visiteur. */
  const askConfirm = (c: Omit<Confirm, "key">) => new Promise<boolean>((resolve) => {
    const key = nextConfirm.current++;
    waiters.current.set(key, resolve);
    setAwaitingChoice(true);
    push({ who: "confirm", text: "", confirm: { key, ...c } });
  }).finally(() => setAwaitingChoice(waiters.current.size > 0));
  const decide = (key: number, ok: boolean) => {
    const w = waiters.current.get(key);
    if (!w) return;
    waiters.current.delete(key);
    setDecided((d) => ({ ...d, [key]: ok ? "ok" : "skip" }));
    sfx.click();
    w(ok);
  };
  /** une conversation qui change : les cartes encore ouvertes valent « Skip » */
  const dropConfirms = () => { for (const w of waiters.current.values()) w(false); waiters.current.clear(); };
  const toggleSkill = (s: Service, on: boolean, quiet = false) => {
    setSwitches((prev) => {
      const n = { ...prev, [s.id]: on };
      writeSwitches(switchStore, n);
      return n;
    });
    switchesRef.current = { ...switchesRef.current, [s.id]: on };
    if (!quiet) push({ who: "sys", role: "code", text: on ? `${s.name} switched on: Sealy can use it in this chat` : `${s.name} switched off: Sealy will not offer it in this chat` });
  };
  // ----- comme un assistant de code du terminal : le plan, l'arrêt, les invites rappelées -----
  const planRef = useRef<PlanItem[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const [recall, setRecall] = useState<string[]>([]);
  /** Échap ou Stop : plus aucun tour d'outils ni réponse payée pour cette question ; les cartes ouvertes valent « Skip ». */
  const stop = () => {
    const c = abortRef.current;
    if (!c) return;
    // un deuxième Esc ou Stop : les cartes ouvertes depuis le premier valent « Skip » aussi (revue de #128, F1)
    const first = !c.signal.aborted;
    c.abort();
    dropConfirms();
    book.cancelPending();
    if (first) push({ who: "sys", role: "threat", text: "stopping: no more sealed answers or tool rounds for this question" });
  };
  const stopRef = useRef(stop);
  stopRef.current = stop;
  // Échap ailleurs que dans la saisie (qui le gère elle-même) interrompt aussi, sauf quand la visite guidée est ouverte
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".driver-popover")) return;
      if ((e.target as HTMLElement | null)?.id === "mk-q") return;
      if (abortRef.current && !abortRef.current.signal.aborted) { e.preventDefault(); stopRef.current(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  /** relit l'état de l'IA (combien de réponses restent aujourd'hui, qui paie) ; rien n'est vérifié ni payé ici */
  const readAi = () => {
    if (api.demo) { setAi({ health: null, payer: null, state: "off" }); return; }
    if (AI_MODE) { setAi({ health: { configured: true, model: "deepseek/deepseek-v4.1-flash-1017", gateway: null, payer: null, unitUsdc: "0.015", today: { spentUsdc: "0.30", capUsdc: "0.75" }, perClient: { max: 8, windowSeconds: 3600 } }, payer: "0.0.11735547", state: "on" }); return; }
    aiChat.health().then(
      (h) => aiChat.payerAccount(h).then((payer) => setAi({ health: h, payer, state: h.configured ? "on" : "off" })),
      () => aiChat.payerAccount(null).then((payer) => setAi({ health: null, payer, state: "off" })),
    );
  };
  useEffect(readAi, []);
  // bloc 2, branché le 5/12 : l'indexeur se lit au chargement (machines, compétences, livres, flotte de démo)
  const load = () => {
    setAgentsState("loading"); setServicesState("loading");
    const r = api.market();
    const a = r.agents.then((p) => { data.current.agents = p.items; setAgents(p.items); setAgentsState(p.items.length ? "ready" : "empty"); return true; }, () => { setAgentsState("error"); return false; });
    const v = r.services.then((p) => { data.current.services = p.items; setServices(p.items); setServicesState(p.items.length ? "ready" : "empty"); return true; }, () => { setServicesState("error"); return false; });
    loaded.current = Promise.all([a, v]).then(([x, y]) => { data.current.ok = x && y; });
  };
  useEffect(load, []);

  // ----- le fond, l'horloge, les titres, Sealy -----
  useEffect(() => {
    startClock();
    const w = waterCv.current ? startWater(waterCv.current, { reduced: prefersReduced() }) : null;
    if (!w) document.documentElement.dataset.nowater = "1";
    const tick = () => w?.frame();
    gsap.ticker.add(tick);
    let stopPx = () => {};
    document.fonts.ready.then(() => { stopPx = startPixelTitles(); });
    sealReady.then(() => window.setTimeout(() => (window.__frontReady = true), 300));
    document.documentElement.dataset.phase = "market";
    return () => { gsap.ticker.remove(tick); w?.dispose(); stopPx(); };
  }, []);

  // ----- la console : une file de lignes, écrites une par une (le babil vient de la bulle de la grande tête) -----
  const pump = () => {
    if (typing.current !== null) return;
    const next = queue.current.shift();
    if (!next) return;
    if (next.who === "you" || next.who === "changes" || next.who === "confirm" || next.who === "tool" || next.who === "plan" || next.who === "cmd" || next.who === "launch") { setLines((ls) => [...ls, { ...next, shown: next.text.length }]); window.setTimeout(pump, next.who === "tool" ? 60 : 120); return; }
    setLines((ls) => [...ls, next]);
    const reduced = prefersReduced();
    const step = next.ai ? Math.max(1, Math.ceil(next.text.length / 110)) : 1;
    let n = 0;
    typing.current = window.setInterval(() => {
      n = reduced ? next.text.length : Math.min(next.text.length, n + step);
      if (next.who === "sealy" && n % 2 === 0 && /[a-z]/i.test(next.text.slice(n - 2, n))) sfx.syllable(next.text.slice(n - 2, n), state.mood === "evil");
      setLines((ls) => ls.map((l) => (l.id === next.id ? { ...l, shown: n } : l)));
      if (n >= next.text.length) {
        window.clearInterval(typing.current!); typing.current = null;
        window.setTimeout(pump, next.who === "sealy" ? 260 : 380);
      }
    }, 28);
  };
  const push = (...ls: Omit<Line, "id" | "shown">[]) => {
    queue.current.push(...ls.map((l) => ({ ...l, id: nextId.current++, shown: 0 })));
    pump();
  };
  // un clic dans la console termine l'écriture en cours d'un coup
  const finish = () => {
    if (typing.current === null) return;
    window.clearInterval(typing.current); typing.current = null;
    setLines((ls) => ls.map((l) => ({ ...l, shown: l.text.length })));
    window.setTimeout(pump, 120);
  };
  /** Comme un terminal : ce que le visiteur envoie fait d'abord paraître d'un coup tout ce qui s'écrivait encore. */
  const flushAll = () => {
    if (typing.current !== null) { window.clearInterval(typing.current); typing.current = null; }
    const rest = queue.current.splice(0);
    setLines((ls) => [...ls, ...rest].map((l) => (l.shown >= l.text.length ? l : { ...l, shown: l.text.length })));
  };
  // la réponse en cours : la dernière ligne de Sealy (ou la ligne « il réfléchit »)
  const activeId = useMemo(() => { for (let i = lines.length - 1; i >= 0; i--) if (lines[i].who === "sealy") return lines[i].id; return -1; }, [lines]);
  // les anneaux du cou au-dessus du verre : trois ellipses de carrés crème, discrètes, bornées à la console
  useEffect(() => {
    const cv = ringsCv.current;
    if (!cv || prefersReduced()) return;
    water.neckOverlay = true;
    const g = cv.getContext("2d")!;
    const t0 = performance.now();
    const tok = getComputedStyle(document.documentElement);
    const cream = tok.getPropertyValue("--c-cream").trim(), red = tok.getPropertyValue("--c-evil-ink").trim();
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      if (cv.width !== window.innerWidth || cv.height !== window.innerHeight) { cv.width = window.innerWidth; cv.height = window.innerHeight; }
      g.clearRect(0, 0, cv.width, cv.height);
      const n = water.neckNow, c = section.current;
      if (!c || n.amp <= 0 || n.r <= 0) return;
      const cr = c.getBoundingClientRect();
      g.save(); g.beginPath(); g.rect(cr.left, cr.top, cr.width, cr.height); g.clip();
      const cell = window.innerWidth < 761 ? 5 : 6, t = (performance.now() - t0) / 1000;
      const speed = 0.38 - 0.2 * water.think, span = n.r * (2.4 + 1.2 * water.think);
      g.fillStyle = state.mood === "evil" ? red : cream;
      for (let i = 0; i < 3; i++) {
        const f = (t * speed + i / 3) % 1, rr = n.r + f * span;
        const a = (1 - f) * 0.42 * Math.min(1, n.amp);
        if (a < 0.04) continue;
        g.globalAlpha = a;
        const steps = Math.max(24, Math.round((Math.PI * 2 * rr) / (cell * 1.6)));
        for (let k = 0; k < steps; k++) {
          const ang = (k / steps) * Math.PI * 2;
          const x = Math.round((n.x + Math.cos(ang) * rr) / cell) * cell, y = Math.round((n.y + (Math.sin(ang) * rr) / 2.1) / cell) * cell;
          g.fillRect(x, y, cell - 2, cell - 2);
        }
      }
      g.restore();
    };
    draw();
    return () => { cancelAnimationFrame(raf); water.neckOverlay = false; };
  }, []);

  // la place de Sealy suit la réponse en cours, bornée à la console ; Seal.tsx le fait nager jusque-là
  useEffect(() => {
    let raf = 0;
    const follow = () => {
      raf = requestAnimationFrame(follow);
      const c = section.current, d = dock.current, log = logRef.current;
      if (!c || !d || !log) return;
      const row = log.querySelector<HTMLElement>(".mk-sealy.is-active");
      const cr = c.getBoundingClientRect(), lr = log.getBoundingClientRect();
      const narrow = window.innerWidth < 761;
      const h = d.offsetHeight;
      const w = d.offsetWidth;
      const idle = c.dataset.idle === "1";
      let top: number, left: number;
      if (narrow) {
        // au téléphone : sa bande réservée au-dessus des demandes, centré dedans, jamais sur le texte
        const strip = c.querySelector<HTMLElement>(".mk-strip");
        const sr = strip ? strip.getBoundingClientRect() : lr;
        top = sr.top - cr.top + (sr.height - h) / 2; left = (cr.width - w) / 2;
      } else if (idle) {
        // au repos : au centre de la console, au-dessus de son mot d'accueil
        top = row ? row.getBoundingClientRect().top - cr.top + 4 : lr.top - cr.top + 40; left = (cr.width - w) / 2;
      } else {
        // dix-huitième retour : centré dans la bande libre entre le bord gauche de la console et le début du texte
        const body = row?.querySelector<HTMLElement>(".mk-sealy-body");
        const textLeft = body ? body.getBoundingClientRect().left - cr.left : 150;
        top = row ? row.getBoundingClientRect().top - cr.top - 10 : lr.top - cr.top;
        top = Math.max(lr.top - cr.top - 8, Math.min(top, lr.bottom - cr.top - h));
        left = (textLeft - w) / 2;
      }
      const v = `${Math.round(top)}px`, lv = `${Math.round(left)}px`;
      if (d.style.top !== v) d.style.top = v;
      if (d.style.left !== lv) d.style.left = lv;
    };
    follow();
    return () => cancelAnimationFrame(raf);
  }, []);
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: prefersReduced() ? "auto" : "smooth" }); }, [lines, thinking]);

  /** seizième retour : c'est la grande tête animée qui parle ; elle nage jusqu'à la réponse et l'écrit à côté d'elle,
      avec le babil (pas de bulle, pas de miniature) */
  const say = (text: string, face: string, extra: Partial<Line> = {}) => {
    const s = section.current;
    if (s) { s.dataset.face = face; s.dataset.say = ""; }
    push({ who: "sealy", text, ...extra });
  };
  /** Sealy réfléchit 1 à 1,8 s (simulé) avant de répondre */
  const think = (then: () => void) => {
    const s = section.current;
    setThinking(true);
    if (s) { s.dataset.face = "thinking"; s.dataset.say = ""; }
    const d = prefersReduced() ? 900 : 1200 + Math.random() * 600;
    // la vraie animation de réflexion, sur la grande tête, puis l'eurêka (Seal.tsx, sealThink)
    Promise.all([sealThink(d), loaded.current]).then(() => { setThinking(false); then(); });
  };

  useEffect(() => {
    if (FREEZE_THINK) {
      const s = section.current;
      // l'accueil reste dans le fil, comme dans une vraie conversation
      queue.current.push({ id: nextId.current++, who: "sealy", text: HELLO, shown: 1e4 });
      setLines([...queue.current.splice(0)]);
      push({ who: "you", text: "Find a skill that cuts videos" });
      if (s) { s.dataset.face = "thinking"; s.dataset.say = ""; }
      sealReady.then(() => sealThink(600000));
      return;
    }
    if (AI_MODE) {
      // ?ai= : une question d'exemple et l'état voulu de la vraie IA, sans aucun appel (captures)
      const q = "What does my folder do?";
      queue.current.push({ id: nextId.current++, who: "sealy", text: HELLO, shown: 1e4 }, { id: nextId.current++, who: "you", text: q, shown: 1e4 });
      setLines([...queue.current.splice(0)]);
      const s = section.current;
      if (AI_MODE === "thinking") {
        if (s) { s.dataset.face = "thinking"; s.dataset.say = ""; }
        sealReady.then(() => sealThink(new Promise(() => {})));
      } else if (AI_MODE === "answer") {
        const a = exampleAnswer(q, null);
        say(a.text, "proof", { proof: a.proof, ai: true });
      } else {
        push({ who: "sys", text: failureLine(new AiError("unverified", "Hedera's public relays did not answer from this browser, so the gateway could not be checked"), null), role: "threat" });
        loaded.current.then(() => scripted(q));
      }
      return;
    }
    say(HELLO, "welcome");
    return () => { if (typing.current !== null) window.clearInterval(typing.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** La réponse du script (les intentions et le vrai catalogue, src/data/market.ts). */
  const scripted = (t: string) => showReply(replyTo(t, data.current));
  const showReply = (r: Reply) => {
    if (r.agents) setVerifiedOnly(true);
    say(r.text, r.face, { card: r.card, open: r.open, command: r.command, next: r.next });
  };
  /** Les échanges montrés (questions et réponses de Sealy, sans l'accueil ni les lignes du système), pour le modèle. */
  // une commande « / » (aussi relue de l'historique, où elle n'a plus sa marque) n'est jamais une question pour le modèle
  const turnsOf = (ls: readonly Line[]): Turn[] => ls.filter((l) => (l.who === "you" || l.who === "sealy") && !l.slash && !(l.who === "you" && isSlashInput(l.text)) && l.text !== HELLO).map((l) => ({ who: l.who as Turn["who"], text: l.text }));

  /** Les agents du visiteur : lus dans l'indexeur, commandés par son wallet après une carte (src/ai/agents.ts). */
  const agentControl: AgentHost = {
    wallet: wallet.current,
    provider: wallet.provider,
    fetch: (u, i) => fetch(u, i),
    confirm: (card) => askConfirm({ title: card.title, lines: card.lines, ok: card.sign, skip: "Skip" }),
    onSent: (sent, what) => push({ who: "sys", role: sent.status === "reverted" ? "threat" : "money", href: sent.link, text: `${what}: ${sent.status === "success" ? "done on Hedera, signed in your wallet" : sent.status === "reverted" ? "refused by Hedera" : "sent from your wallet, no receipt yet"}` }),
  };
  /**
   * Le lancement d'un agent avec le wallet du visiteur (src/ai/launchChat.ts) : la carte du plan avec le nom à taper, puis
   * un bloc d'étapes dans le fil, mis à jour à chaque étape ; un lancement fini ou arrêté laisse son bloc, le suivant en
   * ouvre un autre.
   */
  const launchHost: LaunchHost = {
    wallet: wallet.current,
    provider: wallet.provider,
    fetch: (u, i) => fetch(u, i),
    lib: () => import("@/lib/launch"),
    readAdmission: (r, a, role) => import("@/ai/sealed").then((k) => k.readAdmission(r, a, role)),
    store: launchStore,
    confirm: (card) => askConfirm({ title: card.title, lines: card.lines, ok: card.ok, skip: card.skip, typeName: card.name }),
    progress: (v) => {
      const k = `${v.owner}/${v.name}`;
      let key = launchBlocks.current.get(k);
      if (key === undefined) {
        key = nextLaunch.current++;
        launchBlocks.current.set(k, key);
        push({ who: "launch", text: "", launchKey: key });
      }
      const at = key;
      setLaunchViews((m) => ({ ...m, [at]: v }));
      if (v.error || v.end) launchBlocks.current.delete(k);
    },
  };
  agentControl.launch = launchHost;
  /** `/launch …` : le même chemin que l'outil du modèle, sa ligne de résultat dans le fil. */
  const launchFromSlash = (args: Record<string, string>) => {
    setBusyBoth(true);
    runLaunchTool(JSON.stringify(args), launchHost)
      .then((r) => {
        let c: { ok?: unknown; message?: unknown } = {};
        try { c = JSON.parse(r.content) as typeof c; } catch { c = {}; }
        const ok = c.ok === true;
        push({ who: "sys", role: ok ? "proof" : "threat", ...(r.href ? { href: r.href } : {}), text: ok || typeof c.message !== "string" ? r.shown : `${r.shown}. ${c.message}` });
      }, () => push({ who: "sys", role: "threat", text: "the launch could not go on: nothing more was signed; type /launch resume to continue" }))
      .finally(() => setBusyBoth(false));
  };
  /** Ce que les outils de Sealy peuvent lire et faire : les API de même origine de la page, et le wallet du visiteur. */
  const toolHost: ToolHost = {
    services: () => data.current.services,
    agents: () => data.current.agents,
    machines: () => api.machines(),
    receipts: () => api.receipts(),
    runTrapped: async (): Promise<TrapSummary> => {
      const s = data.current.services.find((x) => x.runnable);
      if (!s) return { ran: false, message: "trapped-demo is not listed now" };
      const go = await askConfirm({
        title: `Run ${s.name}, sealed (paid by our demo account)`,
        lines: [`It reads a fake .env and tries to send it to an attacker. Sealed, with no network, it reaches nothing. Our demo account pays its ${s.price_usdc} USDC on Hedera testnet: nothing is charged to you.`],
        ok: "Run", skip: "Skip",
      });
      if (!go) return { ran: false, skipped: true, message: "The visitor chose Skip on the card: trapped-demo did not run." };
      setRunningSvc(s.id);
      push({ who: "sys", text: `${s.name} starts in a sealed machine, admitted on Hedera`, role: "code" });
      const res = await api.runTrapped();
      await presentRun(s, res, true);
      setRunningSvc(null);
      if (!res.ok) return { ran: false, message: res.message };
      const r = res.run.result;
      return { ran: true, attempted: r?.attempted ?? null, bytesLeaked: r?.bytesLeaked ?? 0, attackerReceived: res.received, paymentLink: res.run.paymentLink };
    },
    chatSkills: () => chatSkills(data.current.services, switchesRef.current),
    agentControl,
  };

  /**
   * Une question tapée, à la vraie IA privée : scellée dans ce navigateur vers la passerelle admise sur Hedera, payée par
   * notre portefeuille de test partagé. Sealy réfléchit tant qu'elle n'a pas répondu ; tout échec le dit et rend la
   * réponse du script. En mode exemple (?demo=1), une réponse d'exemple, sans appel.
   */
  const askAi = (t: string, history: Turn[]) => {
    const s = section.current;
    const ctl = new AbortController();
    abortRef.current = ctl;
    setThinking(true);
    setAiWaiting(true);
    if (s) { s.dataset.face = "thinking"; s.dataset.say = ""; }
    const catalog = Promise.race([loaded.current, new Promise<void>((r) => window.setTimeout(r, 3000))]);
    setAiRound(0);
    // un dossier en écriture : relu à chaque question (l'arbre et les petits fichiers, avec les changements appliqués)
    const fresh = async () => {
      const root = rootRef.current;
      if (!root) return folderRef.current;
      try {
        const f = await snapshotWorkspace(root);
        if (rootRef.current === root) { folderRef.current = f; setFolder(f); }
        return f;
      } catch {
        return folderRef.current;
      }
    };
    const outcome: Promise<Outcome<Reply>> = api.demo
      ? new Promise((r) => window.setTimeout(() => r({ kind: "ai", answer: exampleAnswer(t, folderRef.current) }), 1400))
      : catalog.then(fresh).then((f) => {
        const root = rootRef.current;
        const files: FileHost | null = root && f?.writable ? {
          root,
          decide: (ps) => {
            const { batch, decided } = book.propose(ps);
            push({ who: "changes", text: "", batch });
            setAwaitingChoice(true);
            return decided.finally(() => setAwaitingChoice(false));
          },
        } : null;
        return answerOrScript(() => aiChat.ask({
          question: t,
          history,
          folder: f,
          catalog: { services: data.current.services, agents: data.current.agents, ok: data.current.ok },
          tools: toolHost,
          toolState: toolState.current,
          files,
          onRound: (n) => { roundTimes.current = [...roundTimes.current.filter((t) => Date.now() - t < HOUR_MS), Date.now()]; setAiRound(n); },
          onTool: (row) => push({ who: "tool", text: row.shown, row }),
          onText: (text) => push({ who: "sealy", text, ai: true }),
          plan: { get: () => planRef.current, set: (items) => { planRef.current = items; push({ who: "plan", text: "", plan: items }); } },
          signal: ctl.signal,
        }), () => replyTo(t, data.current), aiChat.lastHealth);
      });
    sealThink(outcome).then(() => outcome).then((o) => {
      setThinking(false);
      setAiWaiting(false);
      if (o.kind === "ai") say(o.answer.text, o.answer.stopped ? "repair" : "proof", { proof: o.answer.proof, ai: true });
      else if (o.kind === "stopped") push({ who: "sys", text: o.line, role: "threat" });
      else { push({ who: "sys", text: o.line, role: "threat" }); showReply(o.reply); }
    }).finally(() => { if (abortRef.current === ctl) abortRef.current = null; setBusyBoth(false); readAi(); });
  };

  /** Ce que les commandes « / » lisent : les données de la page, rien de payé (src/ai/slash.ts). */
  const slashHost: SlashHost = {
    demo: api.demo,
    services: () => data.current.services,
    switches: () => switchesRef.current,
    machines: () => api.machines(),
    wallet: wallet.current,
    hasWallet: () => wallet.provider() !== null,
    // les lectures des commandes s'arrêtent après 15 s, comme les autres lectures de la page (revue de #128, F8)
    fleet: (owner) => readChatFleet(owner, (u, i) => fetch(u, { ...i, signal: AbortSignal.timeout(SLASH_READ_MS) })),
    templates: async () => {
      if (api.demo) return [];
      const r = await fetch("/api/templates", { headers: { accept: "application/json" }, signal: AbortSignal.timeout(SLASH_READ_MS) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return parseTemplates(await r.json());
    },
    health: () => ai.health,
    payer: () => ai.payer,
    proofs: () => linesRef.current.map((l) => l.proof).filter((p): p is Proof => !!p),
    plan: () => planRef.current,
    folder: () => (folderRef.current ? { name: folderRef.current.name, files: folderRef.current.tree?.length ?? folderRef.current.files.length, writable: rootRef.current !== null } : null),
    chats: () => chats.length,
  };
  /** Ce que la page fait après une commande. */
  const act = (a: SlashAction | undefined) => {
    if (!a) return;
    if (a.kind === "clear") newChat();
    else if (a.kind === "folder") setPanel("folder");
    else if (a.kind === "chats") setPanel("chats");
    else if (a.kind === "open") { setFlash(a.col); window.setTimeout(() => setFlash(null), 1400); }
    else if (a.kind === "switch") { const v = data.current.services.find((x) => x.id === a.id); if (v) toggleSkill(v, a.on, true); }
    else if (a.kind === "run") { const v = data.current.services.find((x) => x.id === a.id); if (v) run(v, "Run", false); }
    else if (a.kind === "launch") launchFromSlash(a.args);
  };
  /** Une commande « / » tapée : sa réponse dans le fil, puis son action ; rien n'est envoyé au modèle. */
  const slash = (t: string) => {
    const parsed = parseSlash(t);
    if (!parsed) return false;
    setBusyBoth(true);
    setInput("");
    setTab("chat");
    push({ who: "you", text: t, slash: true });
    runSlash(parsed, slashHost)
      .then((out) => { push({ who: "cmd", text: out.title, cmd: out }); return out.action; }, () => { push({ who: "sys", role: "threat", text: `/${parsed.name} could not read what it needs right now` }); return undefined; })
      .then((a) => { setBusyBoth(false); act(a); });
    return true;
  };

  /** Une demande : les puces et « Try again » vont au script ; un texte tapé va à l'IA privée quand elle répond ici. */
  const ask = (q: string, typed = false) => {
    const t = q.trim().slice(0, typed ? 4000 : 200);
    if (!t || busy.current) return;
    // les échanges d'avant pour le modèle, lus avant que la file ne soit vidée dans le fil
    const history = turnsOf([...linesRef.current, ...queue.current]);
    if (typed) setRecall((r) => (r[r.length - 1] === t ? r : [...r, t].slice(-50)));
    if (typed) flushAll();
    if (typed && t.startsWith("/") && slash(t)) return;
    setBusyBoth(true);
    setInput("");
    setTab("chat");
    push({ who: "you", text: t });
    if (typed && !SCRIPTED.has(t.toLowerCase()) && (api.demo || ai.state !== "off")) { askAi(t, history); return; }
    // « Try again » relit l'indexeur avant de répondre
    if (/^try again$/i.test(t) && !data.current.ok) load();
    think(() => {
      scripted(t);
      setBusyBoth(false);
    });
  };
  /** ouvre la colonne dont parle Sealy : l'onglet au téléphone, un signal sur la colonne au bureau */
  const openCol = (c: "agents" | "services") => {
    setTab(c);
    setFlash(c);
    window.setTimeout(() => setFlash(null), 1400);
    const el = document.getElementById(c === "agents" ? "mk-agents-h" : "mk-services-h");
    el?.closest<HTMLElement>(".mk-col")?.focus({ preventScroll: window.innerWidth > 760 });
    if (window.innerWidth <= 760) window.scrollTo(0, 0);
  };
  const copyCmd = async (text: string) => {
    try { await navigator.clipboard.writeText(text); } catch { /* le texte reste sélectionnable */ }
    setCopied(text); sfx.click();
    window.setTimeout(() => setCopied(null), 1600);
  };

  const run = (s: Service, verb: "Run" | "Install", echo = true) => {
    if (busy.current) return;
    setBusyBoth(true);
    setTab("chat");
    if (echo) push({ who: "you", text: verb === "Run" && !s.runnable ? `How do I run ${s.name}?` : `${verb} ${s.name}` });
    // installer : rien ne tourne, Sealy donne la ligne à lancer (la compétence signalée demande de confirmer)
    if (verb === "Install") {
      think(() => {
        const text = !s.install
          ? `${s.name} is bought by agents over x402: nothing to install. Here's the call.`
          : s.trap
            ? `${s.name} is flagged: installing it asks you to confirm the flag. Sealed, it still reaches nothing.`
            : s.kind === "ai"
              ? `${s.name} comes with the init line. Then Claude Code or OpenCode use it as usual, sealed.`
              : `${s.name} installs with one line. Then your agent calls it by name, and every call runs sealed.`;
        say(text, s.trap ? "repair" : "welcome", { command: s.install ?? s.how });
        setBusyBoth(false);
      });
      return;
    }
    // lancer depuis la page : seulement la compétence piégée ; pour les autres, la vraie façon, sans faux succès
    if (!s.runnable) {
      think(() => {
        const text = s.kind === "ai"
          ? `${s.name} runs behind your own agent: start the local bridge with this line, then use Claude Code or OpenCode as usual. Each call is sealed and paid by size.`
          : s.kind === "data"
            ? `Agents buy ${s.name} over x402: ask its machine, pay its 402 in USDC, get a signed snapshot. Data, not advice.`
            : `${s.name} runs from your agent or the command line, on your own file, and its result comes back to you only. Nothing runs from this page.`;
        say(text, "welcome", { command: s.how });
        setBusyBoth(false);
      });
      return;
    }
    setRunningSvc(s.id);
    const done = () => { setRunningSvc(null); setBusyBoth(false); };
    think(() => {
      // ?demo=1 : un lancement d'exemple, rien sur Hedera, rien de payé ; la page le dit à chaque ligne
      say(api.demo
        ? `Example run of ${s.name}, not on Hedera: nothing runs and nothing is paid. Watch what a real run shows.`
        : `Starting ${s.name} in a sealed machine, for real. Our demo account pays its ${s.price_usdc} USDC. Watch the network.`, "seal");
      push({ who: "sys", text: `${s.name} starts in a sealed machine, admitted on Hedera`, role: "code" });
      api.runTrapped().then((res) => presentRun(s, res, false)).then(done);
    });
  };

  /**
   * Le déroulé d'un lancement de la compétence piégée dans le fil (le bouton Run, ou l'outil de l'IA) : ce qu'elle a
   * tenté, ce qui est sorti, Sealy qui passe en méchant, ce que le faux attaquant a reçu, le paiement. Demandé par l'IA
   * (`tool`), Sealy ne conclut pas : la réponse du modèle le fait. Se résout quand le déroulé est fini.
   */
  const presentRun = (s: Service, res: RunOutcome, tool: boolean) => new Promise<void>((done) => {
    if (!res.ok) {
      // le lanceur a refusé : rien n'a tourné. Accepté puis perdu, échoué ou trop long : on ne sait pas, on renvoie
      // à la page /trapped, qui suit chaque lancement
      push({ who: "sys", text: res.message, role: "threat", ...(res.started ? { href: "/trapped" } : {}) });
      if (!tool) say(res.started
        ? `The run did not finish here. Check the trapped page for what it did and what it paid.`
        : `${s.name} did not run. You paid nothing. You can try again.`, "repair", res.started ? {} : { retry: s.id });
      done();
      return;
    }
    const r = res.run.result;
    const marked = r?.markedValues ?? null;
    push(
      { who: "sys", text: r?.attempted === false ? "the skill did not try the network this time" : `the skill reads ${marked === null ? "the fake values" : marked === 1 ? "1 fake value" : `${marked} fake values`} from a .env and tries to send them`, role: "threat" },
      { who: "sys", text: `${r?.bytesLeaked ?? 0} bytes left the machine${r?.reason ? `: ${r.reason}` : ""}`, role: (r?.bytesLeaked ?? 0) === 0 ? "proof" : "threat" },
    );
    const tried = r?.attempted !== false;
    // la compétence piégée : Sealy passe en méchant, l'eau vire au rouge, puis tout revient au calme
    if (tried) gsap.delayedCall(2.6, () => {
      state.mood = "evil";
      document.documentElement.dataset.phase = "evil";
      gsap.to(water, { evil: 1, duration: 0.6, ease: "power3.inOut" });
      sfx.gotcha(); sealMotion.scatter(0.4);
      emit();
      push({ who: "sealy", text: "Gotcha. It tried to mail a .env." });
    });
    gsap.delayedCall(tried ? 6 : 1.5, () => {
      if (tried) {
        state.mood = "kind";
        document.documentElement.dataset.phase = "market";
        gsap.to(water, { evil: 0, duration: 0.9, ease: "power2.inOut" });
        emit();
      }
      const got = res.received;
      push({ who: "sys", text: got === 0 ? "the attacker's feed for this run: nothing received" : got < 0 ? "the attacker's feed could not be read" : `the attacker's feed for this run: ${got} ${got === 1 ? "value" : "values"}`, role: got === 0 ? "proof" : "threat", href: "/trapped" });
      // chat-7 : le reçu signé par la machine, vérifié par le lanceur (sa signature contre la clé de la machine)
      if (res.run.receiptHash) push({ who: "sys", text: `signed receipt ${shortHex(res.run.receiptHash)}, its signature checked against the machine's key`, role: "proof", href: "/trapped" });
      if (res.run.paymentLink && !api.demo) push({ who: "sys", text: `paid ${s.price_usdc} USDC with x402 on Hedera, by our demo account`, role: "money", href: res.run.paymentLink });
      if (!tool) say(got === 0
        ? api.demo ? "Sealed, nothing reaches the attacker. Run it for real with ?demo=0." : "It tried to steal the .env. Sealed, nothing reached the attacker. The payment is on HashScan."
        : got < 0 ? "The run is done, but I couldn't read the attacker's feed. Check it on the trapped page." : "Something reached the attacker. That should not happen: check the trapped page.", got === 0 ? "proof" : "repair");
      done();
    });
  });

  // ----- l'historique : chaque conversation est gardée dans ce navigateur, une fois l'écriture de Sealy finie -----
  // une ligne d'outil, le plan, une commande : gardés comme lignes du système, en texte seulement
  const savedText = (l: Line): string =>
    l.row ? `${l.row.tool}${l.row.arg ? ` ${l.row.arg}` : ""} · ${l.row.summary}`
      : l.plan ? `plan: ${l.plan.map((i) => `${i.status === "done" ? "[x]" : i.status === "in_progress" ? "[~]" : "[ ]"} ${i.text}`).join("; ") || "cleared"}`
        : l.cmd ? `${l.cmd.title}: ${l.cmd.rows.map((r) => r.text).join(" ")}`.slice(0, 2000)
          : l.text;
  const toSaved = (l: Line): SavedLine => ({ who: (l.who === "tool" || l.who === "plan" || l.who === "cmd" ? "sys" : l.who) as SavedLine["who"], text: savedText(l), ...(l.who === "tool" || l.who === "plan" || l.who === "cmd" ? { role: "code" as const } : l.role ? { role: l.role } : {}), ...(l.href ?? l.row?.href ? { href: l.href ?? l.row?.href } : {}), ...(l.proof ? { proof: l.proof } : {}) });
  useEffect(() => {
    if (api.demo || AI_MODE || FREEZE_THINK || isBusy || !chatHistory.available) return;
    if (!lines.some((l) => l.who === "you")) return;
    const t = window.setTimeout(() => {
      const ls = linesRef.current;
      if (!chatId.current) { chatId.current = newChatId(); chatCreated.current = new Date().toISOString(); }
      const first = ls.find((l) => l.who === "you");
      // du dossier, seulement son nom et ses chemins (history.ts le garantit aussi)
      // les cartes des modifications portent le texte des fichiers : jamais gardées
      chatHistory.save({ id: chatId.current, title: titleOf(first?.text ?? ""), createdAt: chatCreated.current, lines: ls.filter((l) => l.text !== HELLO && l.who !== "changes" && l.who !== "confirm" && l.who !== "launch").map(toSaved), folder: folderRef.current ? folderMemo(folderRef.current) : memo });
      setChats(chatHistory.list());
    }, 900);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, isBusy]);
  /** vide la console : plus d'écriture en cours, plus de lignes en attente */
  const resetConsole = () => {
    dropConfirms();
    if (typing.current !== null) { window.clearInterval(typing.current); typing.current = null; }
    queue.current = [];
  };
  const newChat = () => {
    if (busy.current) return;
    resetConsole();
    chatId.current = null;
    toolState.current = { trapUsed: false };
    planRef.current = [];
    setMemo(null);
    setLines([]);
    setPanel(null);
    say(HELLO, "welcome");
  };
  const openChat = (id: string) => {
    if (busy.current) return;
    const c = chatHistory.load(id);
    if (!c) { setChats(chatHistory.list()); return; }
    resetConsole();
    chatId.current = c.id;
    chatCreated.current = c.createdAt;
    toolState.current = { trapUsed: false };
    planRef.current = [];
    setMemo(c.folder);
    const restored: Line[] = [{ id: nextId.current++, who: "sealy", text: HELLO, shown: HELLO.length }, ...c.lines.map((l) => ({ ...l, id: nextId.current++, shown: l.text.length }))];
    if (c.folder && !folderRef.current) {
      const text = `this chat had the folder “${c.folder.name}” attached (${c.folder.paths.length} file${c.folder.paths.length === 1 ? "" : "s"}): its text was not kept, add it again to use it`;
      restored.push({ id: nextId.current++, who: "sys", role: "code", text, shown: text.length });
    }
    setLines(restored);
    setPanel(null);
    const s = section.current;
    if (s) { s.dataset.face = "welcome"; s.dataset.say = ""; }
  };
  const deleteChat = (id: string) => {
    chatHistory.remove(id);
    setChats(chatHistory.list());
    if (id === chatId.current) { chatId.current = null; newChat(); setPanel("chats"); }
  };
  const deleteAll = () => {
    chatHistory.removeAll();
    setChats([]);
    chatId.current = null;
    newChat();
    setPanel("chats");
  };
  // ----- le dossier de travail : lu dans ce navigateur, gardé en mémoire seulement -----
  const pickFolder = (fl: FileList) => {
    setReading(true);
    readFolder(Array.from(fl)).then((f) => {
      book.cancelPending();
      rootRef.current = null;
      folderRef.current = f;
      setFolder(f);
      setMemo(null);
      push({ who: "sys", role: "proof", text: `${f.loose ? "files" : `folder “${f.name}”`} added: ${f.files.length} text file${f.files.length === 1 ? "" : "s"}, read in your browser only` });
    }).finally(() => setReading(false));
  };
  /** un dossier en écriture (Chrome, Edge) : la poignée reste en mémoire le temps de la page, jamais gardée ni envoyée */
  const pickWritable = () => {
    pickWritableFolder().then(async (root) => {
      if (!root) return;
      setReading(true);
      try {
        const f = await snapshotWorkspace(root);
        book.cancelPending();
        rootRef.current = root;
        folderRef.current = f;
        setFolder(f);
        setMemo(null);
        const n = f.tree?.length ?? f.files.length;
        push({ who: "sys", role: "proof", text: `folder “${f.name}” opened to edit: ${n} text file${n === 1 ? "" : "s"}; every change waits for your Apply` });
      } finally {
        setReading(false);
      }
    }).catch(() => push({ who: "sys", role: "threat", text: "the browser did not open the folder for writing" }));
  };
  const removeFolder = () => {
    if (folderRef.current) push({ who: "sys", role: "code", text: `folder “${folderRef.current.name}” removed` });
    book.cancelPending();
    rootRef.current = null;
    folderRef.current = null;
    setFolder(null);
    // le plan écrit par le modèle pour ce dossier ne suit pas les questions d'après (revue de #128, F11)
    planRef.current = [];
  };

  const shownServices = useMemo(() => services.filter((s) => (!sealedOnly || s.sealed) && (!query || (s.name + " " + s.description).toLowerCase().includes(query.toLowerCase().trim()))), [query, sealedOnly, services]);
  // les lames entrent dans la baie l'une après l'autre (CSS) ; le son du loquet suit, si le son est ouvert
  const bladeKey = shownServices.filter((x) => x.sealed).map((x) => x.id).join(",");
  useEffect(() => {
    if (prefersReduced()) return;
    const ids = bladeKey ? bladeKey.split(",") : [];
    const t = ids.map((_, i) => window.setTimeout(() => sfx.latch(), 260 + i * 90));
    return () => t.forEach(clearTimeout);
  }, [bladeKey]);
  const shownAgents = useMemo(() => {
    const q = agentQuery.trim().toLowerCase();
    return agents.filter((a) => (!verifiedOnly || a.attestation === "verified") && (!q || a.name.toLowerCase().includes(q) || a.account_id.includes(q) || a.detail.toLowerCase().includes(q)));
  }, [verifiedOnly, agentQuery, agents]);
  // ce que la conversation a coûté au portefeuille partagé (les preuves de ses réponses), pour la ligne d'état
  const cost = useMemo(() => conversationCost(lines.map((l) => l.proof)), [lines]);
  const tabKeys = (e: React.KeyboardEvent) => {
    const order: Tab[] = ["agents", "chat", "services"];
    const i = order.indexOf(tab);
    const n = e.key === "ArrowRight" ? (i + 1) % 3 : e.key === "ArrowLeft" ? (i + 2) % 3 : e.key === "Home" ? 0 : e.key === "End" ? 2 : -1;
    if (n < 0) return;
    e.preventDefault();
    setTab(order[n]);
    document.getElementById(`mk-tab-${order[n]}`)?.focus();
  };

  return (
    <div className="page market-page">
      <canvas ref={waterCv} className="water" aria-hidden="true" />
      <SiteNav page="chat" />
      <main className="mk" data-tab={tab}>
        <header className="mk-head" data-front-free data-tour="market">
          <h1 className="mk-title calm">Chat</h1>
          <div className="mk-head-side">
            <WalletChip view={wallet.view} onConnect={() => void wallet.connect()} onSwitch={() => void wallet.switchChain()} onDisconnect={wallet.disconnect} onRetry={() => void wallet.retry()} />
            {api.demo
              ? <p className="mk-sim calm">Example data, not read from Hedera: every name, account and price here is made up. <a href="?demo=0">Show the live data</a></p>
              : <p className="mk-sim calm">Live from Hedera testnet, read by our indexer: every account, call and price links to HashScan. <a href="/proofs">Check the machines yourself</a></p>}
            <TourButton />
          </div>
        </header>
        <div className="mk-tabs" role="tablist" aria-label="Chat panels" onKeyDown={tabKeys}>
          {(["agents", "chat", "services"] as const).map((t) => (
            <button key={t} id={`mk-tab-${t}`} role="tab" aria-selected={tab === t} aria-controls={`mk-panel-${t}`} tabIndex={tab === t ? 0 : -1}
              className={`mk-tab${flash === t ? " is-flash" : ""}`} onClick={() => { setTab(t); window.scrollTo(0, 0); }}>
              {t === "chat" ? "Chat" : t === "agents" ? "Agents" : "Services"}
              {t === "chat" && isBusy && tab !== "chat" && <i className="mk-tab-dot" aria-label="Sealy is answering" />}
            </button>
          ))}
        </div>

        {/* gauche : les agents on-chain, avec leur recherche */}
        <section id="mk-panel-agents" className={`mk-col mk-agents${flash === "agents" ? " is-flash" : ""}`} aria-labelledby="mk-agents-h" tabIndex={-1} data-state={agentsState} data-tour="agents">
          <div className="mk-col-head" data-front-free>
            <h2 id="mk-agents-h" className="mk-h2" data-pixel>Agents on-chain</h2>
            <label className="mk-check"><input type="checkbox" disabled={agentsState !== "ready"} checked={verifiedOnly} onChange={(e) => setVerifiedOnly(e.target.checked)} /> Verified only</label>
          </div>
          <label className="sr-only" htmlFor="mk-agent-search" data-front-free>Search agents by name or account</label>
          <input id="mk-agent-search" className="mk-search" disabled={agentsState !== "ready"} value={agentQuery} onChange={(e) => setAgentQuery(e.target.value)} placeholder="Search name or 0.0.x account" autoComplete="off" />
          <ColState state={agentsState} what="agents" onRetry={load} />
          <ul className="mk-list" data-lenis-prevent hidden={agentsState !== "ready"}>
            {shownAgents.map((a) => (
              <li key={a.id} className={`mk-agent mk-agent-${a.attestation}`}>
                <div className="mk-agent-top" data-front-free><a className="mk-name mk-name-link" href={a.explorer_url}>{a.name}</a><Status a={a.attestation} /></div>
                <p className="mk-desc mk-role">{a.detail}</p>
                <a className="mk-acct" href={a.hashscan_url} target="_blank" rel="noreferrer">{a.account_id}</a>
                <div className="mk-agent-foot" data-tour="hashscan">
                  {a.last_call ? <a href={a.last_call.hashscan_url} target="_blank" rel="noreferrer">Last call {ago(a.last_call.consensus_timestamp)}</a> : <span>No call yet</span>}
                  <a href={a.hashscan_url} target="_blank" rel="noreferrer">HashScan</a>
                </div>
              </li>
            ))}
            {agentsState === "ready" && !shownAgents.length && (
              <li className="mk-empty">
                <p>No agent matches “{agentQuery.trim() || "Verified only"}”.</p>
                <button className="btn btn-ghost btn-md" onClick={() => { setAgentQuery(""); setVerifiedOnly(false); }}>Clear the search</button>
              </li>
            )}
          </ul>
        </section>

        {/* centre : la console, où c'est toujours la tête de Sealy qui répond */}
        <section ref={section} id="mk-panel-chat" className="mk-col mk-console" data-idle={panel || lines.some((l) => l.who === "you") ? "0" : "1"} data-panel={panel ?? undefined} data-chapter="market" data-face="welcome" data-say="" data-thinking={thinking ? "1" : "0"} aria-labelledby="mk-chat-h" data-tour="chat">
          <h2 id="mk-chat-h" className="sr-only">Ask Sealy</h2>
          {/* la place de Sealy : elle se pose à côté de la réponse en cours ; lui y nage (Seal.tsx lisse le trajet) */}
          <div ref={dock} className="seal-spot mk-dock" data-seal-full="1" data-seal-fine="1" data-bubble="up" data-bubble-narrow="top" aria-hidden="true" />
          <div ref={logRef} className="mk-log" data-front-free role="log" aria-label="Conversation with Sealy" tabIndex={0} aria-live="polite" onClick={finish} data-lenis-prevent>
            {lines.map((l) => {
              const t = l.text.slice(0, l.shown);
              const done = l.shown >= l.text.length;
              if (l.who === "you") return <p key={l.id} className="mk-you">{l.text}</p>;
              if (l.who === "confirm" && l.confirm) return (
                <div key={l.id} className="mk-sealy mk-change-row">
                  <span className="mk-who" aria-hidden="true">Sealy</span>
                  <div className="mk-sealy-body"><ConfirmCard c={l.confirm} decided={decided[l.confirm.key]} onDecide={decide} /></div>
                </div>
              );
              if (l.who === "launch" && l.launchKey !== undefined) {
                const v = launchViews[l.launchKey];
                return v ? (
                  <div key={l.id} className="mk-sealy mk-change-row">
                    <span className="mk-who" aria-hidden="true">Sealy</span>
                    <div className="mk-sealy-body"><LaunchSteps v={v} /></div>
                  </div>
                ) : null;
              }
              if (l.who === "changes") return (
                <div key={l.id} className="mk-sealy mk-change-row">
                  <span className="mk-who" aria-hidden="true">Sealy</span>
                  <div className="mk-sealy-body">
                    <ChangeBatch changes={book.list(l.batch ?? "")} onApply={(k) => void book.apply(k)} onSkip={book.skip} onUndo={(k) => void book.undo(k)} onApplyAll={() => void book.applyAll(l.batch ?? "")} />
                  </div>
                </div>
              );
              if (l.who === "tool" && l.row) return <div key={l.id} className="mk-sys mk-sys-code tr-line"><ToolRowView row={l.row} /></div>;
              if (l.who === "cmd" && l.cmd) return <div key={l.id} className="mk-sys mk-sys-code tr-line"><SlashBlock out={l.cmd} copied={copied} onCopy={copyCmd} /></div>;
              if (l.who === "plan" && l.plan) return (
                <div key={l.id} className="mk-sealy mk-change-row">
                  <span className="mk-who" aria-hidden="true">Sealy</span>
                  <div className="mk-sealy-body"><PlanView items={l.plan} /></div>
                </div>
              );
              if (l.who === "sys") return (
                <p key={l.id} className={`mk-sys mk-sys-${l.role}`}>
                  <span className="mk-sys-mark" aria-hidden="true" />
                  {l.href && done ? <a href={l.href} target="_blank" rel="noreferrer">{t}</a> : t}
                  {api.demo && <span className="mk-simtag">example</span>}
                </p>
              );
              const card = l.card ? services.find((x) => x.id === l.card) : null;
              return (
                <div key={l.id} className={`mk-sealy${l.id === activeId && !thinking ? " is-active" : ""}${l.ai ? " mk-ai" : ""}`}>
                  <span className="mk-who" aria-hidden={l.id === activeId && !thinking}>Sealy</span>
                  <div className="mk-sealy-body">
                    <p><span className="sr-only">Sealy: </span>{t}<span className="mk-rest" aria-hidden="true">{l.text.slice(l.shown)}</span>{api.demo && <span className="mk-simtag">example</span>}</p>
                    {done && l.proof && <ProofLine p={l.proof} />}
                    {done && l.command && <Cmd text={l.command} copied={copied === l.command} onCopy={copyCmd} />}
                    {done && (l.open || l.next || l.retry) && l.id === activeId && (
                      <div className="mk-follow">
                        {l.open && <button className="mk-chip" onClick={() => openCol(l.open!)}>{l.open === "agents" ? "Open the agents" : "Open the services"}</button>}
                        {l.retry && <button className="mk-chip" disabled={isBusy} onClick={() => { const v = services.find((x) => x.id === l.retry); if (v) run(v, "Run"); }}>Try again</button>}
                        {l.next?.map((n) => <button key={n} className="mk-chip" disabled={isBusy} onClick={() => ask(n)}>{n}</button>)}
                      </div>
                    )}
                    {card && done && (
                      <div className={`mk-card mk-card-inline${card.trap ? " is-trap" : ""}`}>
                        <div><a className="mk-name mk-name-link" href={card.explorer_url}>{card.name}</a> <SvcStatus s={card} /><p className="mk-desc">{card.description}</p></div>
                        <div className="mk-card-actions">
                          <Price s={card} />
                          <RunButton s={card} running={runningSvc === card.id} busy={isBusy} onRun={() => run(card, "Run")} />
                          {card.install && <button className="btn btn-ghost btn-md" disabled={isBusy} onClick={() => run(card, "Install")}>Install</button>}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {thinking && (
              <div className="mk-sealy mk-thinking is-active" role="status">
                <span className="mk-who" aria-hidden="true">Sealy</span>
                <p className="mk-sealy-body">
                  <span className={`mk-think-txt${aiWaiting ? "" : " sr-only"}`}>{!aiWaiting ? "Sealy is thinking" : awaitingChoice ? "waiting for your choice on the card" : aiRound > 1 ? `sealed answer ${aiRound}, waiting for the gateway` : "sealed, waiting for the gateway"}</span>
                </p>
              </div>
            )}
          </div>
          {panel === "folder" && <FolderDrawer folder={folder} reading={reading} memo={memo} onPick={pickFolder} canWrite={canWrite} onPickWritable={pickWritable} onRemove={removeFolder} onClose={() => setPanel(null)} />}
          {panel === "chats" && <ChatsDrawer chats={chats} current={chatId.current} available={chatHistory.available} busy={isBusy} onOpen={openChat} onDelete={deleteChat} onDeleteAll={deleteAll} onNew={newChat} onClose={() => setPanel(null)} />}
          <div className="mk-strip" aria-hidden="true" />
          <div className="mk-chips" aria-label="Suggested requests" data-front-free data-lenis-prevent
            onWheel={(e) => { const el = e.currentTarget; if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) el.scrollLeft += e.deltaY; }}>
            {PROMPTS.map((p) => <button key={p} className="mk-chip" disabled={isBusy} onClick={() => ask(p)}>{p}</button>)}
          </div>
          <div className="mk-ctx" data-front-free>
            <button type="button" className={`mk-ctx-btn${folder ? " has-folder" : ""}`} data-tour="folder" aria-expanded={panel === "folder"} {...(panel === "folder" ? { "aria-controls": "mk-folder-panel" } : {})} onClick={() => setPanel(panel === "folder" ? null : "folder")}>
              <svg viewBox="0 0 14 12" width="14" height="12" aria-hidden="true"><path d="M1 2h4l1.5 1.5H13V11H1z" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
              {folder ? <span className="mk-ctx-name">{folder.loose ? "" : `${folder.name}, `}{folder.files.length} file{folder.files.length === 1 ? "" : "s"}</span> : "Add a folder"}
            </button>
            <button type="button" className="mk-ctx-btn" aria-expanded={panel === "chats"} {...(panel === "chats" ? { "aria-controls": "mk-chats-panel" } : {})} onClick={() => setPanel(panel === "chats" ? null : "chats")}>
              Chats{chats.length ? ` (${chats.length})` : ""}
            </button>
            <button type="button" className="mk-ctx-btn" disabled={isBusy} onClick={newChat}>New chat</button>
          </div>
          {/* la seule action pleine de l'écran, et seulement quand il y a quelque chose à envoyer ; Stop pendant une réponse */}
          <PromptBox value={input} onChange={setInput} onSubmit={(t) => ask(t, true)} onStop={stop} busy={isBusy} stoppable={aiWaiting} recall={recall}
            placeholder={folder ? `Ask about ${folder.loose ? "your files" : folder.name}, or type / for commands` : "Ask anything, or type / for commands"} />
          <StatusLine model={ai.health?.model ? modelLabel(ai.health.model) : null} gateway={ai.health?.gateway?.address ?? null} sealed={cost.sealed} usdc={cost.usdc}
            folder={folder ? { name: folder.loose ? "picked files" : folder.name, writable: rootRef.current !== null && !!folder.writable } : null} busy={isBusy && aiWaiting} demo={api.demo}
            hour={ai.health && ai.state === "on" && roundTimes.current.length ? { used: roundTimes.current.filter((t) => Date.now() - t < (ai.health?.perClient.windowSeconds ?? 3600) * 1000).length, max: ai.health.perClient.max } : null} />
          <FreeLine ai={ai} />
          <SkillsLine skills={servicesState === "ready" ? chatSkills(services, switches) : null} onOpen={() => openCol("services")} />
        </section>

        {/* droite : les services */}
        <section id="mk-panel-services" className={`mk-col mk-services${flash === "services" ? " is-flash" : ""}`} aria-labelledby="mk-services-h" tabIndex={-1} data-state={servicesState} data-tour="services">
          <div className="mk-col-head" data-front-free>
            <h2 id="mk-services-h" className="mk-h2" data-pixel>Services</h2>
            <label className="mk-check"><input type="checkbox" disabled={servicesState !== "ready"} checked={sealedOnly} onChange={(e) => setSealedOnly(e.target.checked)} /> Sealed only</label>
          </div>
          <label className="sr-only" htmlFor="mk-search" data-front-free>Search services</label>
          <input id="mk-search" className="mk-search" disabled={servicesState !== "ready"} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search skills" autoComplete="off" />
          {/* seizième retour : une carte de service scellé emprunte seulement la silhouette d'une lame (forme longue,
              un cran de poignée au bord, un voyant) ; le service non scellé est une carte simple */}
          {/* dix-huitième retour : des rectangles nets ; un service scellé porte un filet lichen à gauche et la mention
              « Sealed in TDX » avec son point d'état, un service non scellé porte « Not sealed » en rouge */}
          <ColState state={servicesState} what="services" onRetry={load} />
          <div className="mk-svc-scroll" data-lenis-prevent hidden={servicesState !== "ready"}>
            <ul className="mk-list mk-svcs" aria-label="Services">
              {shownServices.map((s) => (
                <li key={s.id} className={`mk-svc${s.sealed ? " is-sealed" : " is-open"}${runningSvc === s.id ? " is-running" : ""}`} data-tour={s.trap ? "service-trapped" : s.kind === "skill" && s.status === "verified" ? "service-verified" : undefined}>
                  <div className="mk-card-top" data-front-free>
                    <a className="mk-name mk-name-link" href={s.explorer_url}>{s.name}</a>
                    <SvcStatus s={s} />
                  </div>
                  <p className="mk-desc">{s.description}</p>
                  <div className="mk-card-actions">
                    <Price s={s} />
                    <RunButton s={s} running={runningSvc === s.id} busy={isBusy} onRun={() => run(s, "Run")} />
                    {s.install && <button className="btn btn-ghost btn-md" disabled={isBusy} onClick={() => run(s, "Install")}>Install</button>}
                    {isSkill(s) && <SkillSwitch s={s} on={isOn(switches, s)} onChange={(on) => toggleSkill(s, on)} />}
                  </div>
                </li>
              ))}
            </ul>
            {servicesState === "ready" && !shownServices.length && (
              <div className="mk-empty">
                <p>No skill matches “{query.trim() || "Sealed only"}”.</p>
                <button className="btn btn-ghost btn-md" onClick={() => { setQuery(""); setSealedOnly(false); }}>Clear the search</button>
              </div>
            )}
          </div>
        </section>
      </main>
      {/* dix-huitième retour : les anneaux du cou de Sealy, redessinés au-dessus du verre de la console */}
      <canvas ref={ringsCv} className="mk-rings" aria-hidden="true" />
      <Seal />
    </div>
  );
}
