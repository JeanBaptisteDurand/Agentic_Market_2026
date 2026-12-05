// Les preuves de « Built for Hedera » (accueil, 2026-12-05), lues dans notre indexeur comme le reste (jamais un
// identifiant écrit en dur ici) : `AgentVaultFactory` du déploiement (`/api/health`), puis le premier agent en ligne du
// compte de démonstration (`/api/fleet?owner=<demoOwner>`) : son coffre, son journal HCS, l'admission de son hôte.
// Une lecture qui échoue laisse le lien de côté ; en mode exemple, les identifiants sont inventés et montrés en texte.
import * as ex from "@/data/example";
import { HASHSCAN, agentPage } from "@/data/live";
import { parseDemoOwner } from "@/data/indexer";
import type { FetchLike, Link } from "@/data/tech";

export type HederaProofs = {
  demo: boolean;
  factory: Link | null;
  agent: { name: string; page: string; vault: Link | null; journal: Link | null; hostAdmission: string | null } | null;
};

const ENTITY = /^0\.0\.\d{1,12}$/;
const HTTPS = /^https:\/\/hashscan\.io\/testnet\/[A-Za-z0-9./@_-]+$/;
const entity = (v: unknown) => (typeof v === "string" && ENTITY.test(v) ? v : null);

/** Le premier agent qui tourne (sinon le premier), réduit à ses preuves publiques. */
export function agentProofs(json: unknown): HederaProofs["agent"] {
  if (typeof json !== "object" || json === null) return null;
  const { owner, agents } = json as { owner?: unknown; agents?: unknown };
  if (!Array.isArray(agents) || !entity(owner)) return null;
  const list = agents.filter((a): a is Record<string, unknown> => typeof a === "object" && a !== null && typeof a.name === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(a.name));
  const a = list.find((x) => x.state === "running") ?? list[0];
  if (!a) return null;
  const vault = entity(a.vault), journal = entity(a.journalTopic);
  const host = typeof a.host === "object" && a.host !== null ? (a.host as { admissionLink?: unknown }).admissionLink : null;
  return {
    name: a.name as string,
    page: agentPage(a.name as string, owner as string),
    vault: vault ? { label: "AgentVault", id: vault, href: `${HASHSCAN}/contract/${vault}` } : null,
    journal: journal ? { label: "HCS journal", id: journal, href: `${HASHSCAN}/topic/${journal}` } : null,
    hostAdmission: typeof host === "string" && HTTPS.test(host) ? host : null,
  };
}

/** `AgentVaultFactory` dans le déploiement que l'indexeur a lu. */
export function factoryOf(json: unknown): Link | null {
  const c = (json as { deployment?: { contracts?: Record<string, { contractId?: unknown }> } } | null)?.deployment?.contracts?.AgentVaultFactory;
  const id = entity(c?.contractId);
  return id ? { label: "AgentVaultFactory", id, href: `${HASHSCAN}/contract/${id}` } : null;
}

export async function readHedera(o: { fetch?: FetchLike; demo?: boolean } = {}): Promise<HederaProofs> {
  const demo = o.demo ?? false;
  const fetchFn: FetchLike = o.fetch ?? ((u, i) => fetch(u, i));
  const get = async (path: string): Promise<unknown> => {
    if (demo) return structuredClone(path.startsWith("/api/fleet") ? ex.exampleFleet : ex.exampleHealth);
    const res = await fetchFn(path, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  const health = await get("/api/health").catch(() => null);
  const owner = health ? (() => { try { return parseDemoOwner(health); } catch { return null; } })() : null;
  const fleet = owner ? await get(`/api/fleet?owner=${encodeURIComponent(owner)}`).catch(() => null) : null;
  return { demo, factory: health ? factoryOf(health) : null, agent: fleet ? agentProofs(fleet) : null };
}
