// Le client de l'indexeur (services/api), même origine (`/api/...`, jamais un hôte écrit en dur), et du lanceur de
// démo (`/demo-runner/`, services/demo-runner) avec le faux attaquant (`/attacker/`, services/attacker), comme le site
// d'exploration (web/src/api/client.ts, web/src/api/trapped.ts). Les réponses sont vérifiées (src/data/indexer.ts) puis
// converties aux formes de la page (src/data/live.ts).
// Pour voir et capturer chaque état : ?api=loading (ne répond jamais), ?api=empty (listes vides), ?api=error (échec de
// lecture, puis succès au deuxième essai), ?api=runerror (la machine scellée ne répond pas au lancement).
// ?demo=1 : les données d'exemple (src/data/example.ts), annoncées comme telles sur la page.
import type { Agent, Service } from "@/data/market";
import type { Receipt } from "@/data/feed";
import { RUN_ID, countReceived, parseDemoOwner, parseDemoRun, parseFleet, parseLedger, parseMachines, parseSkills, type ApiDemoRun, type ApiMachines } from "@/data/indexer";
import { toAgents, toReading, toReceipts, toServices, type Reading } from "@/data/live";
import * as ex from "@/data/example";
import { BRAND } from "@/lib/brand";

export type Page<T> = { items: T[]; next: string | null; read_at: string };
export type ApiState = "loading" | "ready" | "empty" | "error";
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Le résultat d'un lancement de la compétence piégée, scellée. `received` : ce que le faux attaquant a reçu pour ce
 *  lancement (lu dans son propre fil, jamais dans le rapport de la compétence) ; -1 si son fil n'a pas pu être lu.
 *  En échec, `started` dit si le lanceur a accepté le lancement : s'il l'a accepté puis l'a perdu, a échoué ou a
 *  dépassé le délai, on ne sait pas ce qui a tourné ni ce qui a été payé (la page renvoie alors à /trapped). */
export type RunOutcome =
  | { ok: true; run: ApiDemoRun; received: number }
  | { ok: false; started: boolean; message: string };

const DEMO_KEY = `${BRAND.name}-demo-data`;

/** Les données d'exemple seulement sur demande : ?demo=1 (gardé pour l'onglet, même clé que l'explorateur), ?demo=0 en sort. */
export function demoMode(search: string): boolean {
  const asked = new URLSearchParams(search).get("demo");
  try {
    if (asked === "1") sessionStorage.setItem(DEMO_KEY, "1");
    if (asked === "0") sessionStorage.removeItem(DEMO_KEY);
    return sessionStorage.getItem(DEMO_KEY) === "1";
  } catch {
    return asked === "1";
  }
}

class ReadError extends Error {}

type Options = {
  fetch?: FetchLike;
  demo?: boolean;
  /** ?api= */
  mode?: string;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** combien de temps suivre un lancement scellé avant d'abandonner */
  runTimeoutMs?: number;
};

export function createApi(o: Options = {}) {
  const fetchFn: FetchLike = o.fetch ?? ((u, i) => fetch(u, i));
  const demo = o.demo ?? false;
  const mode = o.mode ?? "";
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => window.setTimeout(r, ms)));
  const now = o.now ?? (() => Date.now());
  const failed = new Set<string>();
  const never = <T,>() => new Promise<T>(() => {});

  /** Une lecture JSON, en 15 s au plus ; un refus de l'indexeur garde ses mots (anglais, sûrs à montrer). */
  async function get(path: string): Promise<unknown> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15_000);
    let res: Response;
    let text: string;
    try {
      res = await fetchFn(path, { headers: { accept: "application/json" }, signal: ctl.signal });
      text = await res.text();
    } catch {
      throw new ReadError("Our indexer cannot be reached right now.");
    } finally {
      clearTimeout(timer);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new ReadError(`Our indexer answered HTTP ${res.status} without JSON.`);
    }
    if (!res.ok) {
      const m = typeof json === "object" && json !== null && typeof (json as { message?: unknown }).message === "string" ? (json as { message: string }).message.slice(0, 200) : null;
      throw new ReadError(m ?? `Our indexer answered HTTP ${res.status}.`);
    }
    return json;
  }

  /** En mode exemple : la réponse d'exemple de ce chemin, après une petite latence de lecture. */
  async function example(path: string): Promise<unknown> {
    await sleep(350 + Math.random() * 350);
    const p = path.split("?")[0];
    const body =
      p === "/api/machines" ? ex.exampleMachines : p === "/api/skills" ? ex.exampleSkills : p === "/api/ledger" ? ex.exampleLedger : p === "/api/health" ? ex.exampleHealth : p === "/api/fleet" ? ex.exampleFleet : null;
    if (body === null) throw new ReadError("No example for this read.");
    return structuredClone(body);
  }
  const read = (path: string) => (demo ? example(path) : get(path));

  /** ?api=error : la première lecture de chaque sorte échoue, la suivante passe (le bouton « Try again »). */
  const failOnce = (what: string) => mode === "error" && !failed.has(what) && (failed.add(what), true);
  const stamp = () => new Date(now()).toISOString();
  const page = <T,>(items: T[]): Page<T> => ({ items: mode === "empty" ? [] : items, next: null, read_at: stamp() });

  return {
    demo,
    /** Les deux colonnes du marché, lues ensemble (les machines et les livres servent aux deux). */
    market(): { agents: Promise<Page<Agent>>; services: Promise<Page<Service>> } {
      if (mode === "loading") return { agents: never(), services: never() };
      if (failOnce("market")) {
        const err = sleep(500).then(() => Promise.reject(new ReadError("The indexer did not answer.")));
        return { agents: err, services: err.then(() => never()) };
      }
      const machines = read("/api/machines").then(parseMachines);
      const skills = read("/api/skills").then(parseSkills);
      // les livres et la flotte enrichissent les colonnes ; sans eux, les colonnes paraissent quand même
      const ledger = read("/api/ledger?limit=500").then(parseLedger).catch(() => null);
      const fleet = read("/api/health")
        .then(parseDemoOwner)
        .then((owner) => (owner ? read(`/api/fleet?owner=${encodeURIComponent(owner)}`).then(parseFleet) : null))
        .catch(() => null);
      const agents = Promise.all([machines, ledger, fleet]).then(([m, l, f]) => page(toAgents(m, l, f, now())));
      const services = Promise.all([skills, machines.catch(() => null), ledger]).then(([s, m, l]) => page(toServices(s, m, l)));
      return { agents, services };
    },

    /** Les derniers appels payés et réglés, pour le fil de l'accueil. */
    async receipts(): Promise<Receipt[]> {
      if (mode === "loading") return never();
      if (failOnce("receipts")) throw new ReadError("The indexer did not answer.");
      const ledger = parseLedger(await read("/api/ledger?kind=revenue&limit=40"));
      return mode === "empty" ? [] : toReceipts(ledger, 10);
    },

    /** La liste des machines telle que l'indexeur la lit sur Hedera (l'outil `machine_proofs` du chat). */
    async machines(): Promise<ApiMachines> {
      if (mode === "loading") return never();
      return parseMachines(await read("/api/machines"));
    },

    /** Les machines admises maintenant, pour le panneau « Verify ». */
    async reading(): Promise<Reading> {
      if (mode === "loading") return never();
      if (failOnce("reading")) throw new ReadError("The indexer did not answer.");
      return toReading(parseMachines(await read("/api/machines")));
    },

    /**
     * Lance la compétence piégée, scellée, pour de vrai : `POST /demo-runner/run` puis `GET /demo-runner/run/<id>`
     * toutes les 2 s, et enfin ce que le faux attaquant a reçu pour ce lancement (`/attacker/feed?run=<id>`).
     * Payée par notre compte de démo. `onProgress` reçoit l'état du lancement à chaque lecture.
     */
    async runTrapped(onProgress?: (status: ApiDemoRun["status"]) => void): Promise<RunOutcome> {
      if (mode === "runerror") {
        await sleep(300);
        return { ok: false, started: false, message: "The sealed machine did not answer." };
      }
      if (demo) {
        onProgress?.("running");
        await sleep(2200);
        return { ok: true, run: parseDemoRun(structuredClone(ex.exampleRun)), received: 0 };
      }
      let run = await runnerCall("run", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      if ("message" in run) return { ok: false, started: false, message: run.message };
      const deadline = now() + (o.runTimeoutMs ?? 120_000);
      while ((run.status === "queued" || run.status === "running") && now() < deadline) {
        onProgress?.(run.status);
        await sleep(2000);
        const next: ApiDemoRun | { message: string } = await runnerCall(`run/${run.runId}`, { method: "GET" });
        if ("message" in next) return { ok: false, started: true, message: next.message };
        run = next;
      }
      if (run.status !== "done") return { ok: false, started: true, message: run.status === "failed" ? (run.error ?? "The sealed run failed.") : "The sealed run did not finish in time." };
      let received = -1;
      try {
        const res = await fetchFn(`/attacker/feed?run=${run.runId}`, { headers: { accept: "application/json" } });
        if (res.ok) received = countReceived(await res.json(), run.runId);
      } catch {
        received = -1;
      }
      return { ok: true, run, received };
    },
  };

  /** Un appel au lanceur de démo, avec ses refus en mots simples (les mêmes que l'explorateur). */
  async function runnerCall(path: string, init: RequestInit): Promise<ApiDemoRun | { message: string }> {
    if (path !== "run" && !RUN_ID.test(path.slice(4))) return { message: "Bad run id." };
    try {
      const res = await fetchFn(`/demo-runner/${path}`, { ...init, headers: { accept: "application/json", ...(init.headers ?? {}) } });
      if (res.status === 429 || res.status === 409) {
        const retry = Number(res.headers.get("retry-after") ?? "60");
        if (res.status === 409) return { message: "Someone else's run is in progress: try again in a minute." };
        return { message: Number.isFinite(retry) && retry > 120 ? "The demo's sealed runs for this hour are used up: try again later." : "One run per minute per visitor: try again shortly." };
      }
      if (res.status === 503) return { message: "The demo runner cannot run sealed now (not configured, or its demo budget is spent)." };
      if (res.status === 404) return { message: "The demo runner is not online yet." };
      if (!res.ok) return { message: `The demo runner answered HTTP ${res.status}.` };
      return parseDemoRun(await res.json());
    } catch {
      return { message: "The demo runner cannot be reached right now." };
    }
  }
}

export type Api = ReturnType<typeof createApi>;

const search = typeof location === "undefined" ? "" : location.search;
export const DEMO = typeof location === "undefined" ? false : demoMode(search);
export const api = createApi({ demo: DEMO, mode: new URLSearchParams(search).get("api") ?? "" });
