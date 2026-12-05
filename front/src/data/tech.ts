// Les chiffres en direct de la page Technologie, lus dans notre indexeur (même origine, jamais un hôte écrit en dur) :
// les machines admises maintenant (`/api/machines`), les compétences de SkillRegistry (`/api/skills`), les appels payés
// et réglés dans les livres des machines (`/api/ledger?kind=revenue`), et les contrats et sujets du déploiement
// (`/api/health`, qui relit deployments/hedera-testnet.json : les identifiants ne sont écrits qu'une fois, là-bas).
// Chaque lecture est indépendante : une qui échoue laisse sa case vide (« not read »), jamais un chiffre inventé.
import { parseLedger, parseMachines, parseSkills, ShapeError } from "@/data/indexer";
import { HASHSCAN } from "@/data/live";
import * as ex from "@/data/example";

export type Link = { label: string; id: string; href: string };

export type TechLive = {
  demo: boolean;
  machines: { verified: number; routeA: number; routeC: number; registry: Link } | null;
  skills: { total: number; verified: number; flagged: number } | null;
  paid: { settled: number; more: boolean; last: { href: string; at: string } | null } | null;
  /** Les contrats et les sujets de la plateforme, dans l'ordre du fichier de déploiement. */
  deployment: { contracts: Link[]; topics: Link[] } | null;
};

const ENTITY = /^0\.0\.\d{1,12}$/;
export const contractUrl = (id: string) => `${HASHSCAN}/contract/${id}`;
export const topicUrl = (id: string) => `${HASHSCAN}/topic/${id}`;

/** Le déploiement que l'indexeur a lu (`deployment` de `/api/health`) : les contrats qui ont un identifiant 0.0.x et les trois sujets. */
export function parseDeployment(json: unknown): TechLive["deployment"] {
  if (typeof json !== "object" || json === null) throw new ShapeError("health: expected an object");
  const d = (json as { deployment?: unknown }).deployment;
  if (typeof d !== "object" || d === null) throw new ShapeError("health.deployment: expected an object");
  const { contracts, topics } = d as { contracts?: unknown; topics?: unknown };
  if (typeof contracts !== "object" || contracts === null || typeof topics !== "object" || topics === null) throw new ShapeError("health.deployment: expected contracts and topics");
  const c: Link[] = [];
  for (const [name, v] of Object.entries(contracts as Record<string, unknown>)) {
    const id = typeof v === "object" && v !== null ? (v as { contractId?: unknown }).contractId : null;
    if (typeof id === "string" && ENTITY.test(id) && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name)) c.push({ label: name, id, href: contractUrl(id) });
  }
  const t: Link[] = [];
  for (const name of ["machines", "skills", "verify"] as const) {
    const id = (topics as Record<string, unknown>)[name];
    if (typeof id === "string" && ENTITY.test(id)) t.push({ label: name, id, href: topicUrl(id) });
  }
  return { contracts: c, topics: t };
}

/** Les compétences par état. */
export function countSkills(json: unknown): NonNullable<TechLive["skills"]> {
  const s = parseSkills(json);
  return { total: s.length, verified: s.filter((x) => x.status === "verified").length, flagged: s.filter((x) => x.status === "flagged").length };
}

/** Les appels payés dont le règlement est vérifié (ou d'un indexeur qui ne l'audite pas), et le plus récent. */
export function countPaid(json: unknown, limit: number): NonNullable<TechLive["paid"]> {
  const l = parseLedger(json);
  const settled = l.lines.filter((x) => x.kind === "revenue" && (x.settlement === null || x.settlement === "verified"));
  const last = settled.find((x) => x.link !== null && x.txId !== null && x.txId !== "offchain");
  return { settled: settled.length, more: l.lines.length >= limit, last: last ? { href: last.link as string, at: last.at } : null };
}

export function machinesOf(json: unknown): NonNullable<TechLive["machines"]> {
  const m = parseMachines(json);
  return { verified: m.verifiedCount, routeA: m.routes.A, routeC: m.routes.C, registry: { label: "EnclaveRegistry", id: m.registry.contractId, href: m.registry.link } };
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
const LEDGER_LIMIT = 500;

/** Lit les quatre sources ensemble ; `demo` : les données d'exemple (annoncées comme telles par la page). */
export async function readTech(o: { fetch?: FetchLike; demo?: boolean; mode?: string } = {}): Promise<TechLive> {
  const demo = o.demo ?? false;
  const fetchFn: FetchLike = o.fetch ?? ((u, i) => fetch(u, i));
  const get = async (path: string): Promise<unknown> => {
    if (o.mode === "error") throw new Error("forced");
    if (demo) {
      const p = path.split("?")[0];
      return structuredClone(p === "/api/machines" ? ex.exampleMachines : p === "/api/skills" ? ex.exampleSkills : p === "/api/ledger" ? ex.exampleLedger : ex.exampleHealth);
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
  const [machines, skills, paid, deployment] = await Promise.all([
    safe(get("/api/machines").then(machinesOf)),
    safe(get("/api/skills").then(countSkills)),
    safe(get(`/api/ledger?kind=revenue&limit=${LEDGER_LIMIT}`).then((j) => countPaid(j, LEDGER_LIMIT))),
    safe(get("/api/health").then(parseDeployment)),
  ]);
  return { demo, machines, skills, paid, deployment };
}
