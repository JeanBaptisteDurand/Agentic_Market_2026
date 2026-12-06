// La vraie IA privée dans le chat du Market, scellée depuis le navigateur (JB, 5/12). Le contrat avec le lanceur de
// démo (lane « airelay », services/demo-runner/src/ai.ts), même origine :
//   GET  /demo-runner/ai/health  → { ok, configured, model, gateway: {address, role}, payer?, unitUsdc?, today, perClient }
//   POST /demo-runner/ai/credit  { bodySha256, sealedBytes, enc } → { token, proof, packId, payer, model, units, gateway: {address} }
//   POST /demo-runner/ai/sealed  octets scellés → la réponse de la passerelle telle quelle
// La preuve du crédit est la v2 (6/12) : elle nomme l'`enc` HPKE de la question (le contexte est ouvert avant le crédit,
// et la question est scellée avec lui) et ses unités ; la passerelle ne sert qu'un message par `enc`, donc une fois.
// Le lanceur ne voit qu'un hachage, un `enc` et du chiffré : la question, le dossier et la réponse sont scellés ici, vers la clé
// HPKE que la passerelle a fait admettre sur Hedera, lue par les relais publics (jamais celle de la machine ni celle de
// notre indexeur). Toute lecture qui échoue ou qui ne concorde pas : rien n'est scellé, Sealy le dit et répond avec son
// script. Tests : test/chat.test.ts.
import deployments from "../../../deployments/hedera-testnet.json";
import { parseMachines, type ApiMachines } from "@/data/indexer";
import { bodySha256, chatBody, type Catalog, type ChatBody, type ChatMessage, type ToolCall, type Turn } from "@/ai/context";
import type { Folder } from "@/ai/folder";
import { runTool, toolsFor, type ToolHost } from "@/ai/tools";
import type { PageContext } from "@/ai/context";
import { decisionResult, isWriteTool, prepareProposal, type FileHost, type Proposal } from "@/ai/fileTools";
import { dirSource, folderSource, isReadTool, runCodeTool, type FileSource } from "@/ai/codeTools";
import { parsePlan, planSummary, type PlanItem } from "@/ai/plan";
import { toolRow, type ToolRow } from "@/ai/transcript";
import type * as Sealed from "@/ai/sealed";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
type SealedKit = typeof Sealed;

/** L'adresse d'`EnclaveRegistry` sur Hedera testnet, prise au fichier des déploiements à la construction du site. */
export const REGISTRY_ADDRESS = deployments.contracts.EnclaveRegistry.address.toLowerCase();
/** Le chemin intérieur des questions (format OpenAI). */
export const CHAT_PATH = "/v1/chat/completions";
/** La plus grande demande scellée que le lanceur relaie : 1 Mo + 64 Kio (son README). */
export const SEALED_MAX = 1_000_000 + 64 * 1024;
/** La place gardée pour le jeton de crédit et la preuve dans la demande intérieure (≈ 800 octets mesurés). */
export const CREDIT_HEADROOM = 2048;
/**
 * Des tours d'outils par question : chacun est une réponse payée de plus, comptée dans le plafond horaire du visiteur et
 * du site (revue de #128, F4). 6 : une question de code cherche, lit, modifie et répond, les outils groupés par tour.
 */
export const MAX_TOOL_ROUNDS = 6;
/** Le message d'un arrêt alors qu'une réponse scellée était en route : son crédit est déjà donné, elle peut être payée. */
export const STOPPED_IN_FLIGHT = "stopped by you while a sealed answer was on its way";
/** L'attente d'une réponse (le lanceur coupe à 100 s, la passerelle à 90 s). */
export const ANSWER_TIMEOUT_MS = 110_000;
/** L'admission lue sur Hedera reste bonne 5 minutes (et jamais au-delà de sa date de fin). */
export const VERIFY_TTL_MS = 5 * 60_000;

export type AiFailureKind = "off" | "unverified" | "rate" | "budget" | "refused" | "gateway" | "timeout" | "relay" | "receipt" | "too-large" | "stopped";

/** Un refus dit en mots simples ; `kind` choisit la phrase, `retryAfter` en secondes quand on le sait. */
export class AiError extends Error {
  override name = "AiError";
  readonly kind: AiFailureKind;
  readonly retryAfter: number | null;
  constructor(kind: AiFailureKind, message: string, retryAfter: number | null = null) {
    super(message);
    this.kind = kind;
    this.retryAfter = retryAfter;
  }
}

// ---------------------------------------------------------------- /demo-runner/ai/health

export type AiHealth = {
  configured: boolean;
  model: string | null;
  gateway: { address: string; role: string } | null;
  /** Le portefeuille de test partagé qui paie (quand le lanceur le donne). */
  payer: { account: string; address: string | null } | null;
  /** Le prix d'une unité, `"0.015"` (sinon celui de DeepSeek V4.1 Flash). */
  unitUsdc: string;
  today: { spentUsdc: string; capUsdc: string };
  perClient: { max: number; windowSeconds: number };
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const AMOUNT = /^\d{1,12}(?:\.\d{1,6})?$/;
const ENTITY = /^0\.0\.\d{1,12}$/;

/** Lit la réponse de `/demo-runner/ai/health` ; null si elle n'a pas la forme convenue. */
export function parseAiHealth(json: unknown): AiHealth | null {
  if (!isObj(json) || json.ok !== true || typeof json.configured !== "boolean") return null;
  const gw = isObj(json.gateway) && typeof json.gateway.address === "string" && ADDRESS.test(json.gateway.address) ? { address: json.gateway.address.toLowerCase(), role: String(json.gateway.role ?? "") } : null;
  const today = isObj(json.today) && typeof json.today.spentUsdc === "string" && AMOUNT.test(json.today.spentUsdc) && typeof json.today.capUsdc === "string" && AMOUNT.test(json.today.capUsdc) ? { spentUsdc: json.today.spentUsdc, capUsdc: json.today.capUsdc } : { spentUsdc: "0", capUsdc: "0" };
  const per = isObj(json.perClient) && Number.isInteger(json.perClient.max) && Number.isInteger(json.perClient.windowSeconds) ? { max: json.perClient.max as number, windowSeconds: json.perClient.windowSeconds as number } : { max: 8, windowSeconds: 3600 };
  const payer = isObj(json.payer) && typeof json.payer.account === "string" && ENTITY.test(json.payer.account) ? { account: json.payer.account, address: typeof json.payer.address === "string" && ADDRESS.test(json.payer.address) ? json.payer.address.toLowerCase() : null } : null;
  const unit = typeof json.unitUsdc === "string" && AMOUNT.test(json.unitUsdc) && Number(json.unitUsdc) > 0 ? json.unitUsdc : "0.015";
  return { configured: json.configured, model: typeof json.model === "string" && json.model.length > 0 && json.model.length <= 120 ? json.model : null, gateway: gw, payer, unitUsdc: unit, today, perClient: per };
}

/** L'adresse EVM « longue en zéros » d'un compte `0.0.n` (COMMON.md). */
export const longZeroAddress = (account: string) => `0x${BigInt(account.split(".")[2] ?? "0").toString(16).padStart(40, "0")}`;

const micro = (usdc: string) => {
  const [i, f = ""] = usdc.split(".");
  return BigInt(i) * 1_000_000n + BigInt((f + "000000").slice(0, 6));
};

/** Les réponses payées qui restent aujourd'hui : (plafond − dépensé) / prix d'une unité. */
export function answersLeftToday(h: AiHealth): number {
  const left = micro(h.today.capUsdc) - micro(h.today.spentUsdc);
  const unit = micro(h.unitUsdc);
  return left <= 0n || unit <= 0n ? 0 : Number(left / unit);
}

// ---------------------------------------------------------------- la passerelle, vérifiée sur Hedera depuis le navigateur

export type Gateway = { address: `0x${string}`; hpkeKey: `0x${string}`; expiresAt: number; model: string; ledgerTopic: string | null; account: string | null; verifiedAt: number };
export type ChainRead = (registry: string, address: string, role: string) => Promise<Sealed.Admission>;

/**
 * La passerelle d'IA à qui sceller : la machine `inference` admise que l'indexeur liste (la plus récente), qui doit être
 * celle que le lanceur nomme, puis son admission lue sur Hedera (admise maintenant, avec sa clé HPKE, pas expirée).
 * Le registre est celui des déploiements du site ; si l'indexeur en nomme un autre, on refuse.
 */
export async function checkGateway(input: { machines: ApiMachines; health: AiHealth; registry: string; read: ChainRead; now: number }): Promise<Gateway> {
  const { machines, health } = input;
  if (!health.configured || health.gateway === null || health.model === null) throw new AiError("off", "the private AI is not switched on for this site now");
  if (machines.registry.address !== null && machines.registry.address !== input.registry.toLowerCase()) throw new AiError("unverified", "our indexer names another EnclaveRegistry than the site's deployment");
  const listed = machines.machines.filter((m) => m.role === "inference" && m.verified).sort((a, b) => Date.parse(b.admittedAt) - Date.parse(a.admittedAt))[0];
  if (!listed) throw new AiError("unverified", "no AI gateway is admitted now, as our indexer reads Hedera");
  if (listed.address !== health.gateway.address) throw new AiError("unverified", "the gateway our relay pays is not the admitted one our indexer lists");
  let a: Sealed.Admission;
  try {
    a = await input.read(input.registry, listed.address, "inference");
  } catch {
    throw new AiError("unverified", "Hedera's public relays did not answer from this browser, so the gateway could not be checked");
  }
  if (!a.admitted) throw new AiError("unverified", "EnclaveRegistry on Hedera says this gateway is not admitted now");
  if (a.hpkeKey === null) throw new AiError("unverified", "EnclaveRegistry holds no encryption key for this gateway");
  if (a.expiresAt * 1000 <= input.now) throw new AiError("unverified", "this gateway's admission on Hedera has expired");
  return { address: listed.address as `0x${string}`, hpkeKey: a.hpkeKey, expiresAt: a.expiresAt, model: health.model, ledgerTopic: listed.ledgerTopic, account: listed.account, verifiedAt: input.now };
}

// ---------------------------------------------------------------- les réponses

/** Ce qui se montre sous une réponse : la preuve. */
export type Proof = {
  gateway: string;
  /** Le hachage du dernier reçu signé (EIP-712). */
  receiptHash: string;
  /** Combien de réponses payées pour cette question (une par tour d'outils). */
  receipts: number;
  units: number;
  amountUsdc: string;
  model: string;
  ledgerTopic: string | null;
  example?: boolean;
};
export type AiAnswer = { text: string; proof: Proof; /** Arrêtée par le visiteur (Esc, Stop) après au moins une réponse payée. */ stopped?: boolean };

type Credit = { token: string; proof: string; packId: string; payer: string; model: string; units: number; gateway: { address: string } };

function parseCredit(json: unknown): Credit | null {
  if (!isObj(json) || !isObj(json.gateway)) return null;
  const { token, proof, packId, payer, model, units } = json;
  if (typeof token !== "string" || token.length < 8 || token.length > 8192 || !/^[A-Za-z0-9_\-.]+$/.test(token)) return null;
  if (typeof proof !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(proof)) return null;
  if (typeof packId !== "string" || typeof payer !== "string" || !ADDRESS.test(payer) || typeof model !== "string" || typeof units !== "number" || !Number.isInteger(units) || units < 1) return null;
  const address = json.gateway.address;
  if (typeof address !== "string" || !ADDRESS.test(address)) return null;
  return { token, proof, packId, payer: payer.toLowerCase(), model, units, gateway: { address: address.toLowerCase() } };
}

const errorText = async (res: Response): Promise<string | null> => {
  try {
    const j = (await res.json()) as unknown;
    if (isObj(j) && typeof j.error === "string") return j.error.slice(0, 200);
    if (isObj(j) && isObj(j.error) && typeof j.error.message === "string") return j.error.message.slice(0, 200);
  } catch {
    // pas de JSON : on garde la phrase générique
  }
  return null;
};
const retryOf = (res: Response): number | null => {
  const v = Number(res.headers.get("retry-after"));
  return Number.isFinite(v) && v > 0 ? Math.min(Math.round(v), 86_400) : null;
};
/** « 12 min », « 40 s », « 2 h ». */
export const waitText = (s: number) => (s < 60 ? `${s} s` : s < 5400 ? `${Math.ceil(s / 60)} min` : `${Math.round(s / 3600)} h`);

/** Le texte d'une réponse OpenAI (`choices[0].message`). */
function messageOf(body: unknown): { content: string | null; tool_calls: ToolCall[]; reasoning: string | null } {
  const choice = isObj(body) && Array.isArray(body.choices) ? body.choices[0] : null;
  const m = isObj(choice) && isObj(choice.message) ? choice.message : null;
  if (!m) throw new AiError("gateway", "the gateway answered without a message");
  const calls = Array.isArray(m.tool_calls)
    ? m.tool_calls.filter((c): c is ToolCall => isObj(c) && typeof c.id === "string" && isObj(c.function) && typeof c.function.name === "string").map((c) => ({ id: c.id, type: "function" as const, function: { name: c.function.name, arguments: typeof c.function.arguments === "string" ? c.function.arguments : "{}" } }))
    : [];
  return { content: typeof m.content === "string" ? m.content : null, tool_calls: calls, reasoning: typeof m.reasoning_content === "string" ? m.reasoning_content : null };
}

/** Une réponse en texte simple : sans la mise en forme markdown la plus courante, sans les blancs de trop. */
export function plainText(s: string): string {
  return s
    .replace(/```[a-z]*\n?/gi, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/^\s*[-*]\s+/gm, "- ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Des unités de base USDC (6 décimales) en texte : 15000 → "0.015", 30000 → "0.03". */
export const formatUsdc = (base: bigint) => `${base / 1_000_000n}.${(base % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "").padEnd(2, "0")}`;

/** Ce que le message système dit des compétences allumées et du wallet (les hôtes de la page Chat seulement). */
function pageContext(t: ToolHost): PageContext | undefined {
  if (!t.chatSkills && !t.agentControl) return undefined;
  const w = t.agentControl?.wallet() ?? null;
  return { skills: t.chatSkills ? t.chatSkills().map((s) => ({ id: s.id, runsHere: s.runnable })) : null, wallet: t.agentControl ? (w ? { address: w.address, account: w.account, ...(w.reading ? { reading: true } : {}), ...(w.accountFailed ? { accountFailed: true } : {}), ...(w.wrongChain ? { wrongChain: true } : {}) } : null) : undefined };
}

export type AskInput = {
  question: string;
  history: readonly Turn[];
  folder: Folder | null;
  catalog: Catalog;
  /** Les outils de la page ; null : une réponse sans outils. */
  tools: ToolHost | null;
  /** L'état des outils pour cette conversation (la compétence piégée une fois). */
  toolState?: { trapUsed: boolean };
  /** La ligne de chaque outil exécuté : l'outil, son argument, un résultat court, sa sortie entière. */
  onTool?: (row: ToolRow) => void;
  /** Le texte que le modèle écrit entre deux tours d'outils (montré tel quel, comme dans un terminal). */
  onText?: (text: string) => void;
  /** Le dossier en écriture (src/ai/fileTools.ts) ; absent : les outils de lecture sur le dossier lu, s'il y en a un. */
  files?: FileHost | null;
  /** Chaque réponse scellée demandée pour cette question : 1, 2, 3… */
  onRound?: (n: number) => void;
  /** La liste du plan de la conversation (`update_plan`) : lue pour le message système, remplacée par l'outil. */
  plan?: { get(): PlanItem[]; set(items: PlanItem[]): void };
  /** Esc ou Stop : plus aucun tour d'outils ni réponse payée après lui. */
  signal?: AbortSignal;
};

export type AiChatDeps = {
  fetch?: FetchLike;
  /** Le `fetch` des relais publics (tests) ; celui du navigateur sinon. */
  relayFetch?: FetchLike;
  /** La partie chiffrée ; chargée à la première question. */
  loadSealed?: () => Promise<SealedKit>;
  registry?: string;
  now?: () => number;
};

export function createAiChat(deps: AiChatDeps = {}) {
  const fetchFn: FetchLike = deps.fetch ?? ((u, i) => fetch(u, i));
  const now = deps.now ?? (() => Date.now());
  const registry = deps.registry ?? REGISTRY_ADDRESS;
  let kit: Promise<SealedKit> | null = null;
  const sealed = () => (kit ??= (deps.loadSealed ?? (() => import("@/ai/sealed")))());
  let verified: Gateway | null = null;
  let lastHealth: AiHealth | null = null;

  async function getJson(path: string): Promise<unknown> {
    let res: Response;
    try {
      res = await fetchFn(path, { headers: { accept: "application/json" } });
    } catch {
      throw new AiError("relay", "our site's relay cannot be reached right now");
    }
    if (res.status === 404) throw new AiError("off", "the private AI is not switched on for this site yet");
    if (!res.ok) throw new AiError("relay", `our site answered HTTP ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw new AiError("relay", "our site answered without JSON");
    }
  }

  /** `/demo-runner/ai/health`, lu à nouveau à chaque appel. */
  async function health(): Promise<AiHealth> {
    const h = parseAiHealth(await getJson("/demo-runner/ai/health"));
    if (!h) throw new AiError("off", "the AI relay's status is not in the expected shape");
    lastHealth = h;
    return h;
  }

  /** Le compte qui paie : celui de `/ai/health`, sinon celui du lanceur de démo (`/demo-runner/health`). */
  async function payerAccount(h: AiHealth | null): Promise<string | null> {
    if (h?.payer) return h.payer.account;
    try {
      const j = await getJson("/demo-runner/health");
      return isObj(j) && typeof j.account === "string" && ENTITY.test(j.account) ? j.account : null;
    } catch {
      return null;
    }
  }

  /** La passerelle vérifiée (gardée 5 minutes). */
  async function gateway(h: AiHealth): Promise<Gateway> {
    const t = now();
    if (verified && t - verified.verifiedAt < VERIFY_TTL_MS && verified.expiresAt * 1000 > t && h.gateway?.address === verified.address && h.model === verified.model) return verified;
    verified = null;
    let machines: ApiMachines;
    try {
      machines = parseMachines(await getJson("/api/machines"));
    } catch (e) {
      throw e instanceof AiError ? new AiError("unverified", "our indexer's list of machines could not be read") : new AiError("unverified", "our indexer's list of machines is not in the expected shape");
    }
    const k = await sealed().catch(() => {
      throw new AiError("unverified", "this browser could not load the encryption part of the page");
    });
    verified = await checkGateway({ machines, health: h, registry, read: (r, a, role) => k.readAdmission(r, a, role, deps.relayFetch), now: t });
    return verified;
  }

  /** Une réponse payée : un crédit pour ce corps, la demande scellée, la réponse ouverte, le reçu vérifié. */
  async function paidCall(body: ChatBody, gw: Gateway, h: AiHealth, signal?: AbortSignal) {
    const stopped = () => new AiError("stopped", "stopped by you");
    const k = await sealed();
    const hash = await bodySha256(body);
    const bare = new TextEncoder().encode(JSON.stringify({ v: 1, method: "POST", path: CHAT_PATH, headers: {}, body })).length;
    const sealedBytes = bare + k.SEALED_REQUEST_OVERHEAD_BYTES + CREDIT_HEADROOM;
    if (sealedBytes > SEALED_MAX) throw new AiError("too-large", `this question with its folder is ${Math.ceil(sealedBytes / 1024)} KB sealed, above the ${Math.floor(SEALED_MAX / 1024)} KB the demo relays`);
    // le contexte HPKE de cette réponse d'abord : son `enc` part avec la demande de crédit, et la preuve v2 le nomme
    const sealer = await k.prepareSeal(gw.hpkeKey);

    let res: Response;
    try {
      if (signal?.aborted) throw stopped();
      res = await fetchFn("/demo-runner/ai/credit", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ bodySha256: hash, sealedBytes, enc: sealer.enc }), ...(signal ? { signal } : {}) });
    } catch (e) {
      if (signal?.aborted || e instanceof AiError) throw stopped();
      throw new AiError("relay", "our site's relay cannot be reached right now");
    }
    if (res.status === 429) {
      const said = await errorText(res);
      const wait = retryOf(res);
      const when = wait ? `try again in ${waitText(wait)}` : "try again later";
      throw new AiError("rate", said && /per visitor/.test(said) ? `${h.perClient.max} sealed answers an hour from here (one per tool round), and this hour's are used: ${when}` : `${(said ?? "too many questions right now").replace(/: try again later$/, "")}: ${when}`, wait);
    }
    if (res.status === 503) {
      const said = await errorText(res);
      const spent = /budget|spent|cap/i.test(said ?? "") || answersLeftToday(h) === 0;
      throw new AiError(spent ? "budget" : "off", spent ? "today's demo budget for the private AI is spent" : (said ?? "the private AI cannot answer from here now"));
    }
    if (res.status === 413) throw new AiError("too-large", (await errorText(res)) ?? "this question is too large for the demo relay");
    if (!res.ok) throw new AiError("relay", (await errorText(res)) ?? `our relay answered HTTP ${res.status}`);
    const credit = parseCredit(await res.json().catch(() => null));
    if (!credit) throw new AiError("refused", "our relay's credit is not in the expected shape");
    // les unités que le lanceur compte pour cette taille, rien d'autre : avant tout remplissage (d'autres unités feraient
    // allouer et sceller ici autant de Mo, ou lever une RangeError)
    const units = k.aiSizeUnits(sealedBytes);
    if (credit.units !== units) throw new AiError("refused", `our relay's credit is for ${credit.units} size unit${credit.units === 1 ? "" : "s"}, this question takes ${units}: nothing was sealed or sent`);
    if (credit.gateway.address !== gw.address) throw new AiError("unverified", "the credit is for another gateway than the one admitted on Hedera");
    if (credit.model !== body.model) throw new AiError("refused", "the credit is for another model");

    const inner: Sealed.InnerRequest = { v: 1, method: "POST", path: CHAT_PATH, headers: { "x-credit-token": credit.token, "x-credit-proof": credit.proof }, body };
    // scellée avec CE contexte (la passerelle vérifie la preuve contre l'`enc` du message qu'elle ouvre), à la taille des unités du crédit
    const message = await sealer.seal(inner, credit.units);
    if (message.sealed.message.length > sealedBytes) throw new AiError("too-large", "the sealed question is larger than its credit");
    if (k.aiSizeUnits(message.sealed.message.length) !== credit.units) throw new AiError("refused", "our relay's credit is for another size than this question");

    // le crédit est donné : un arrêt d'ici la fin peut laisser la passerelle servir (et faire payer) cette réponse
    const stoppedInFlight = () => new AiError("stopped", STOPPED_IN_FLIGHT);
    if (signal?.aborted) throw stoppedInFlight();
    const post = async (): Promise<Response> => {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), ANSWER_TIMEOUT_MS);
      const onStop = () => ctl.abort();
      signal?.addEventListener("abort", onStop);
      try {
        return await fetchFn("/demo-runner/ai/sealed", { method: "POST", headers: { "content-type": "application/octet-stream" }, body: message.sealed.message as Uint8Array<ArrayBuffer>, signal: ctl.signal });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onStop);
      }
    };
    let out: Response;
    try {
      out = await post();
    } catch (e) {
      if (signal?.aborted) throw stoppedInFlight();
      if (e instanceof DOMException && e.name === "AbortError") throw new AiError("timeout", "the gateway took more than 100 seconds");
      // une coupure réseau : les mêmes octets une fois encore (le lanceur en relaie deux par crédit ; rien de plus n'est payé)
      try {
        out = await post();
      } catch {
        if (signal?.aborted) throw stoppedInFlight();
        throw new AiError("relay", "the line to our relay broke, also on a second try");
      }
    }
    if (out.status === 504) throw new AiError("timeout", "the gateway took more than 100 seconds");
    if (out.status === 402) {
      const why = out.headers.get("x-credit-refused");
      throw new AiError("refused", `the gateway refused our demo account's credit${why ? ` (${why.slice(0, 120)})` : ""}; nothing was charged to you`);
    }
    if (out.status === 429) {
      const wait = retryOf(out);
      throw new AiError("rate", `${(await errorText(out)) ?? "too many questions right now"}${wait ? `: try again in ${waitText(wait)}` : ""}`, wait);
    }
    if (out.status === 503) throw new AiError("gateway", (await errorText(out)) ?? "the gateway refuses to serve now (its model provider is not verified)");
    if (out.status !== 200) throw new AiError("gateway", (await errorText(out)) ?? `the gateway answered HTTP ${out.status}`);
    const bytes = new Uint8Array(await out.arrayBuffer());
    let answer: Sealed.InnerResponse;
    try {
      answer = await k.openInner(message, bytes);
    } catch (e) {
      throw new AiError("gateway", e instanceof Error ? e.message : "the gateway's answer cannot be read");
    }
    if (answer.status >= 400) {
      const b = answer.body;
      const said = isObj(b) && isObj(b.error) && typeof b.error.message === "string" ? b.error.message.slice(0, 200) : null;
      throw new AiError(answer.status === 503 ? "gateway" : answer.status === 429 ? "rate" : "gateway", `the gateway answered ${answer.status}${said ? `: ${said}` : ""}`);
    }
    const payers = [credit.payer, ...(h.payer?.address ? [h.payer.address] : []), ...(h.payer ? [longZeroAddress(h.payer.account)] : [])];
    const receipt = await k.checkReceipt(answer.receipt, { signer: gw.address, payer: payers, sent: message, sentBody: body });
    if (!receipt.ok) throw new AiError("receipt", `the gateway's signed receipt did not check (${receipt.reason}), so this answer is not shown`);
    return { body: answer.body, receipt, units: credit.units };
  }

  return {
    health,
    payerAccount,
    /** La dernière lecture de `/ai/health`. */
    lastHealth: () => lastHealth,
    /** Vérifie la passerelle sans rien payer (le panneau, les tests). */
    async verify(): Promise<Gateway> {
      return gateway(await health());
    },
    /**
     * Une question : la passerelle vérifiée, puis `MAX_TOOL_ROUNDS` réponses payées au plus (des tours d'outils, la
     * dernière sans outil ; les propositions d'écriture attendent le choix du visiteur),
     * puis la réponse en texte simple et sa preuve. Lance `AiError` à la première chose qui ne va pas.
     */
    async ask(input: AskInput): Promise<AiAnswer> {
      const signal = input.signal;
      if (signal?.aborted) throw new AiError("stopped", "stopped by you");
      const h = await health();
      const gw = await gateway(h);
      const files = input.files ?? null;
      // ce que lisent glob, grep, read_file et list_files : la poignée en écriture, sinon le dossier lu en mémoire
      const src: FileSource | null = files ? dirSource(files.root) : input.folder ? folderSource(input.folder) : null;
      let plan: PlanItem[] = input.plan?.get() ?? [];
      const body = chatBody({ model: gw.model, catalog: input.catalog, folder: input.folder, history: input.history, question: input.question, tools: input.tools !== null, files: files !== null, readFiles: files === null && src !== null, plan, ...(input.tools ? { toolSpecs: toolsFor(input.tools), page: pageContext(input.tools) } : {}) });
      const state = input.toolState ?? { trapUsed: false };
      let receipts = 0;
      let units = 0;
      let paid = 0n;
      let last = "";
      const proof = () => ({ gateway: gw.address, receiptHash: last, receipts, units, amountUsdc: formatUsdc(paid), model: gw.model, ledgerTopic: gw.ledgerTopic });
      const stoppedAnswer = (inFlight = false): AiAnswer => ({ text: `Stopped by you after ${receipts} sealed answer${receipts === 1 ? "" : "s"}: ${inFlight ? "the next one was already on its way, so it may still be paid by our shared test wallet; its answer is dropped and nothing more is asked" : "nothing more was asked or paid"}. What you applied stays in your folder; ask me again to go on.`, proof: proof(), stopped: true });
      for (let round = 0; ; round++) {
        if (signal?.aborted) {
          if (receipts > 0) return stoppedAnswer();
          throw new AiError("stopped", "stopped by you");
        }
        input.onRound?.(round + 1);
        let r: Awaited<ReturnType<typeof paidCall>>;
        try {
          r = await paidCall(body, gw, h, signal);
        } catch (e) {
          if (receipts > 0 && e instanceof AiError && e.kind === "stopped") return stoppedAnswer(e.message === STOPPED_IN_FLIGHT);
          // après au moins une réponse payée (des changements ont pu être appliqués) : on s'arrête là et on le dit
          if (receipts > 0 && e instanceof AiError && (e.kind === "rate" || e.kind === "budget" || e.kind === "too-large")) {
            return { text: `I stopped after ${receipts} sealed answer${receipts === 1 ? "" : "s"}: ${e.message}. What you applied stays in your folder; ask me again to go on.`, proof: proof() };
          }
          throw e;
        }
        receipts += 1;
        units += r.units;
        paid += BigInt(r.receipt.amount);
        last = r.receipt.receiptHash;
        const m = messageOf(r.body);
        if (m.tool_calls.length > 0 && (input.tools || src) && round + 1 < MAX_TOOL_ROUNDS) {
          if (signal?.aborted) return stoppedAnswer();
          // le texte du modèle entre deux tours d'outils : montré tel quel, comme dans un terminal
          const between = plainText(m.content ?? "");
          if (between) input.onText?.(between);
          // la réflexion du modèle reste dans le tour d'outils de cette question seulement (jamais dans l'historique)
          const said: ChatMessage = { role: "assistant", content: m.content, tool_calls: m.tool_calls, ...(m.reasoning ? { reasoning_content: m.reasoning } : {}) };
          body.messages.push(said);
          type Done = { shown: string; content: string; href?: string; summary?: string };
          const results: Array<Done | null> = [];
          // les propositions d'écriture de cette réponse : montrées ensemble au visiteur, qui choisit pour chacune
          const proposals: Array<{ at: number; p: Proposal }> = [];
          const overlay = new Map<string, string | null>();
          const failed = (name: string): Done => ({ shown: `could not run ${name.slice(0, 40)}`, summary: "failed", content: JSON.stringify({ error: "the page could not run this tool now" }) });
          // la ligne de chaque outil paraît dès qu'il a rendu ; celle d'une écriture, après le choix du visiteur
          const shown = new Set<number>();
          const show = (k: number) => {
            const r = results[k];
            if (!r || shown.has(k)) return;
            shown.add(k);
            input.onTool?.(toolRow(m.tool_calls[k].function.name, m.tool_calls[k].function.arguments, r));
          };
          for (const call of m.tool_calls) {
            if (results.length > 0) show(results.length - 1);
            const name = call.function.name;
            if (signal?.aborted) { results.push({ shown: `did not run ${name.slice(0, 40)}: stopped by you`, summary: "stopped by you", content: JSON.stringify({ error: "stopped by the visitor before this tool ran" }) }); continue; }
            if (name === "update_plan") {
              const pl = parsePlan(call.function.arguments);
              if (!pl.ok) { results.push({ shown: "could not update the plan", summary: pl.error, content: JSON.stringify({ error: pl.error }) }); continue; }
              plan = pl.items;
              input.plan?.set(plan);
              results.push({ shown: `updated the plan: ${planSummary(plan)}`, summary: planSummary(plan), content: JSON.stringify({ ok: true, steps: plan.length, done: plan.filter((x) => x.status === "done").length }) });
              continue;
            }
            if (isReadTool(name)) {
              if (!src) { results.push({ shown: `asked for ${name} without a folder`, summary: "no folder attached", content: JSON.stringify({ error: "no working folder is attached: the visitor can add one with /folder" }) }); continue; }
              results.push(await runCodeTool(name, call.function.arguments, src).catch(() => failed(name)));
              continue;
            }
            if (isWriteTool(name)) {
              if (!files) { results.push({ shown: `asked for ${name} without a writable folder`, summary: "the folder is read-only", content: JSON.stringify({ error: "no writable folder is attached" }) }); continue; }
              const prep = await prepareProposal(name, call.id, call.function.arguments, files.root, overlay).catch(() => ({ ok: false as const, result: failed(name) }));
              if (prep.ok) { proposals.push({ at: results.length, p: prep.proposal }); results.push(null); } else results.push(prep.result);
              continue;
            }
            if (!input.tools) { results.push({ shown: `asked for an unknown tool (${name.slice(0, 40)})`, summary: "unknown tool", content: JSON.stringify({ error: `unknown tool ${name.slice(0, 40)}` }) }); continue; }
            results.push(await runTool(name, input.tools, state, call.function.arguments).catch(() => ({ shown: `could not read ${name}`, summary: "failed", content: JSON.stringify({ error: "the page could not run this tool now" }) } as Done)));
          }
          if (results.length > 0) show(results.length - 1);
          if (proposals.length > 0 && files) {
            // Esc ou Stop pendant un outil de cette même réponse : les écritures proposées avant valent « Skip », sans
            // carte (revue de #128, F1) ; sinon le visiteur choisit pour chacune
            const decided = signal?.aborted
              ? proposals.map(() => ({ choice: "skipped" as const }))
              : await files.decide(proposals.map((x) => x.p)).catch(() => proposals.map(() => ({ choice: "failed" as const, error: "the page could not show the change" })));
            proposals.forEach((x, k) => { results[x.at] = decisionResult(x.p, decided[k] ?? { choice: "skipped" }); });
          }
          m.tool_calls.forEach((call, k) => {
            const t = results[k] ?? failed(call.function.name);
            results[k] = t;
            show(k);
            body.messages.push({ role: "tool", tool_call_id: call.id, content: t.content });
          });
          if (signal?.aborted) return stoppedAnswer();
          // le dernier tour permis : le modèle doit répondre, sans outil
          if (round + 2 >= MAX_TOOL_ROUNDS) body.tool_choice = "none";
          continue;
        }
        const text = plainText(m.content ?? "");
        return {
          text: text.length > 0 ? text : m.tool_calls.length > 0 ? "I needed more steps than I may take for one question. Ask me again, more precisely." : "The model gave an empty answer. Ask me again?",
          proof: proof(),
        };
      }
    },
  };
}

export type AiChat = ReturnType<typeof createAiChat>;

/** La phrase que Sealy dit quand l'IA privée ne peut pas répondre (puis il répond avec son script). */
export function failureLine(e: unknown, h: AiHealth | null): string {
  if (!(e instanceof AiError)) return "The private AI could not answer: something went wrong in this page. I answer from my script.";
  switch (e.kind) {
    case "rate":
      return `${/sealed answers an hour from here/.test(e.message) ? `Sealy can give ${h?.perClient.max ?? 8} sealed answers an hour from here (one per tool round, so a coding question can take several), and this hour's are used` : `The private AI is busy: ${e.message.replace(/: try again in .*$/, "")}`}: try again ${e.retryAfter ? `in ${waitText(e.retryAfter)}` : "later"}. I answer from my script.`;
    case "budget":
      return "Today's demo budget for the private AI is spent: it comes back tomorrow (UTC). I answer from my script.";
    case "off":
      return `The private AI is not switched on here now (${e.message}). I answer from my script.`;
    case "unverified":
      return `I did not seal your question: ${e.message}. Nothing was sent or paid. I answer from my script.`;
    case "refused":
      return `The private AI did not answer: ${e.message}. I answer from my script.`;
    case "timeout":
      return `The gateway took too long (${e.message.replace(/^the gateway took /, "")}). I answer from my script.`;
    case "receipt":
      return `${e.message.charAt(0).toUpperCase()}${e.message.slice(1)}. I answer from my script.`;
    case "too-large":
      return `${e.message.charAt(0).toUpperCase()}${e.message.slice(1)}: remove some files from the folder. I answer from my script.`;
    case "stopped":
      return e.message === STOPPED_IN_FLIGHT
        ? "Stopped by you before any sealed answer came back: nothing is shown. The answer on its way may still be paid by our shared test wallet."
        : "Stopped by you before any sealed answer came back: nothing is shown.";
    default:
      return `The private AI did not answer: ${e.message}. I answer from my script.`;
  }
}

/** Ce que Sealy montre pour une question tapée : la réponse de l'IA, ou la phrase d'échec et la réponse du script. */
export type Outcome<T> = { kind: "ai"; answer: AiAnswer } | { kind: "script"; line: string; reply: T } | { kind: "stopped"; line: string };

/** Demande à l'IA ; au premier échec, la phrase honnête et la réponse du script (jamais d'erreur qui remonte). */
export async function answerOrScript<T>(ask: () => Promise<AiAnswer>, script: () => T, health: () => AiHealth | null = () => null): Promise<Outcome<T>> {
  try {
    return { kind: "ai", answer: await ask() };
  } catch (e) {
    // arrêtée par le visiteur : ni la phrase d'échec ni le script, seulement l'arrêt
    if (e instanceof AiError && e.kind === "stopped") return { kind: "stopped", line: failureLine(e, health()) };
    return { kind: "script", line: failureLine(e, health()), reply: script() };
  }
}

/** La réponse d'exemple (?demo=1, ?ai=answer) : rien n'est appelé, tout est dit « example ». */
export function exampleAnswer(question: string, folder: Folder | null): AiAnswer {
  const files = folder ? folder.files.slice(0, 2).map((f) => f.path).join(" and ") : null;
  const text = folder
    ? `Example answer, not from the model: your folder "${folder.name}" has ${folder.files.length} text files. From ${files}, it looks like a small project; ask me about any of its files. Your question was: "${question.slice(0, 80)}".`
    : `Example answer, not from the model: on the live site, I'd answer "${question.slice(0, 80)}" with the private AI, sealed in your browser to a gateway admitted on Hedera, and show its signed receipt here.`;
  return { text, proof: { gateway: "0x1111111111111111111111111111111111111111", receiptHash: `0x${"ab".repeat(32)}`, receipts: 1, units: 1, amountUsdc: "0.015", model: "deepseek/deepseek-v4.1-flash-1017", ledgerTopic: null, example: true } };
}
