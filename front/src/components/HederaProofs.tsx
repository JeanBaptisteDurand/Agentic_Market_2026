// La ligne des preuves sous le schéma « Built for Hedera » (HederaScene) : à part, sans le son ni GSAP, pour être
// rendue et vérifiée hors navigateur (test/lastfix.test.tsx).
import type { HederaProofs } from "@/data/hedera";

/**
 * Les preuves du panneau, lues dans l'indexeur : chaque identifiant est un lien HashScan. Une seule ligne à 1440 px
 * (site-2, 6/12 : sur deux lignes, la seconde était coupée au bas de l'écran à l'arrêt du schéma) : des noms courts,
 * tous les identifiants gardés.
 */
export function Proofs({ p, panel }: { p: HederaProofs | null; panel: 0 | 1 }) {
  const link = (l: { label: string; id: string; href: string } | null, label = l?.label) => (l ? (p?.demo ? <span>{label} {l.id} (example)</span> : <a href={l.href} target="_blank" rel="noreferrer">{label} {l.id}</a>) : null);
  if (panel === 1) return (
    <p className="note hb-proofs">See it: <a href="/proofs">the machines, one by one</a>, <a href="/agents">the agents' books</a>, <a href="/install.sh">the installer</a>.</p>
  );
  const a = p?.agent;
  const parts = [
    a ? <a href={a.page}>{a.name}</a> : null,
    a ? link(a.vault) : null,
    a?.journal ? link(a.journal, "journal") : null,
    a?.hostAdmission && !p?.demo ? <a href={a.hostAdmission} target="_blank" rel="noreferrer">host admission</a> : null,
    p?.factory ? link(p.factory, "factory") : null,
    <a href="/agents">every agent</a>,
  ].filter((x) => x !== null);
  return (
    <p className="note hb-proofs">
      {a ? "Live: " : null}
      {parts.map((x, k) => <span key={k}>{k ? " · " : null}{x}</span>)}
    </p>
  );
}
