// Les chiffres en direct des trois chapitres d'arguments de l'accueil (5/12, JB : l'IA privée, les agents sous vos
// règles, les agents qui gagnent dans un marché ouvert). Lus dans notre indexeur, même origine (`/api/...`, jamais un
// hôte écrit en dur), comme la page Technologie (src/data/tech.ts) : les machines admises (`/api/machines`), les
// livres des machines (`/api/ledger`), les compétences (`/api/skills`), et les agents du compte de démonstration
// (`/api/health` donne `demoOwner`, puis `/api/fleet?owner=`). Chaque lecture est indépendante : une qui échoue laisse
// sa case vide (« not read »), jamais un chiffre inventé. Pures et sans navigateur au chargement : testées hors ligne
// (test/args.test.tsx).
import { parseDemoOwner, parseFleet, parseLedger, parseMachines, parseSkills, type ApiFleet, type ApiLedger, type ApiMachines, type ApiSkill } from "@/data/indexer";
import type { FetchLike } from "@/data/tech";
import * as ex from "@/data/example";

/** L'IA privée : la passerelle admise maintenant sur Hedera, et ses appels payés et réglés. */
export type AiLive = {
  admitted: boolean;
  expiresAt: string | null;
  admissionLink: string | null;
  /** null : les livres n'ont pas pu être lus */
  paidCalls: number | null;
};
/** Les agents du compte de démonstration : combien, combien tournent, et la dernière décision écrite. */
export type FleetLive = {
  owner: string;
  total: number;
  running: number;
  last: { agent: string; text: string; at: string; link: string | null } | null;
};
/** Le marché : les compétences publiées, et les ventes du vendeur de données avec ce qu'il a payé à son IA. */
export type MarketLive = {
  skills: { total: number; verified: number } | null;
  seller: { sales: number; aiPaid: number; price: string | null } | null;
};
export type ArgsLive = { demo: boolean; ai: AiLive | null; fleet: FleetLive | null; market: MarketLive | null };

/** Une ligne de revenu qui compte : réglée et vérifiée sur le mirror node, ou d'un indexeur qui ne l'audite pas. */
const settled = (l: ApiLedger["lines"][number]) => l.settlement === null || l.settlement === "verified";

export function aiOf(m: ApiMachines, ledger: ApiLedger | null): AiLive {
  // la plus récente admission de la passerelle, admise de préférence
  const all = m.machines.filter((x) => x.role === "inference");
  const g = all.find((x) => x.verified) ?? all[0] ?? null;
  const topics = new Set([
    ...all.map((x) => x.ledgerTopic).filter((t): t is string => t !== null),
    ...(ledger?.agents.filter((a) => a.role === "inference").map((a) => a.ledgerTopic) ?? []),
  ]);
  return {
    admitted: g?.verified ?? false,
    expiresAt: g?.expiresAt ?? null,
    admissionLink: g?.admissionLink ?? null,
    paidCalls: ledger ? ledger.lines.filter((l) => l.kind === "revenue" && topics.has(l.ledgerTopic) && settled(l)).length : null,
  };
}

export function fleetOf(f: ApiFleet): FleetLive {
  const withAction = f.agents.filter((a) => a.lastAction !== null).sort((a, b) => Date.parse(b.lastAction!.at) - Date.parse(a.lastAction!.at));
  const top = withAction[0];
  return {
    owner: f.owner,
    total: f.agents.length,
    running: f.agents.filter((a) => a.state === "running").length,
    last: top ? { agent: top.name, text: top.lastAction!.text, at: top.lastAction!.at, link: top.lastAction!.link } : null,
  };
}

export function marketOf(skills: ApiSkill[] | null, ledger: ApiLedger | null): MarketLive {
  let seller: MarketLive["seller"] = null;
  if (ledger) {
    const books = ledger.agents.filter((a) => a.role === "data-seller");
    const topics = new Set(books.map((a) => a.ledgerTopic));
    if (books.length) {
      seller = {
        sales: ledger.lines.filter((l) => l.kind === "revenue" && topics.has(l.ledgerTopic) && settled(l)).length,
        aiPaid: ledger.lines.filter((l) => l.kind === "usdc-cost" && topics.has(l.ledgerTopic)).length,
        price: books.find((a) => a.service !== null)?.service?.price ?? null,
      };
    }
  }
  return {
    skills: skills ? { total: skills.length, verified: skills.filter((s) => s.status === "verified").length } : null,
    seller,
  };
}

const LEDGER_LIMIT = 500;

/** Lit tout ensemble ; `demo` : les données d'exemple (annoncées comme telles), `mode` : ?api= (error, loading). */
export async function readArgs(o: { fetch?: FetchLike; demo?: boolean; mode?: string } = {}): Promise<ArgsLive> {
  const demo = o.demo ?? false;
  const fetchFn: FetchLike = o.fetch ?? ((u, i) => fetch(u, i));
  const get = async (path: string): Promise<unknown> => {
    if (o.mode === "error") throw new Error("forced");
    if (demo) {
      const p = path.split("?")[0];
      const body = p === "/api/machines" ? ex.exampleMachines : p === "/api/skills" ? ex.exampleSkills : p === "/api/ledger" ? ex.exampleLedger : p === "/api/fleet" ? ex.exampleFleet : ex.exampleHealth;
      return structuredClone(body);
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15_000);
    try {
      const res = await fetchFn(path, { headers: { accept: "application/json" }, signal: ctl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  };
  const safe = <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => null);
  const [machines, ledger, skills, fleet] = await Promise.all([
    safe(get("/api/machines").then(parseMachines)),
    safe(get(`/api/ledger?limit=${LEDGER_LIMIT}`).then(parseLedger)),
    safe(get("/api/skills").then(parseSkills)),
    safe(get("/api/health").then(parseDemoOwner).then((owner) => (owner ? get(`/api/fleet?owner=${encodeURIComponent(owner)}`).then(parseFleet) : null))),
  ]);
  return {
    demo,
    ai: machines ? aiOf(machines, ledger) : null,
    fleet: fleet ? fleetOf(fleet) : null,
    market: skills || ledger ? marketOf(skills, ledger) : null,
  };
}

/** Rien n'a pu être lu : la page dit que l'indexeur ne répond pas. */
export const nothingRead = (a: ArgsLive) => a.ai === null && a.fleet === null && a.market === null;
