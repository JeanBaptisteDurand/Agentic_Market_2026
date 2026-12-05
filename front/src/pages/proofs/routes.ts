// Les adresses de la page Proofs, sans les composants : `main.tsx` les lit pour savoir quelle page montrer, sans
// charger les onglets (ils arrivent avec la page, en un morceau à part). Ce sont les adresses de l'ancien explorateur
// (le README, la vidéo et les rapports on-chain y renvoient) : `/proofs`, `/skills`, `/skills/<id>`, `/agents`,
// `/agents/<name>?owner=<0.0.x>`, `/templates`, `/data-seller`, `/inference`, `/trapped`, `/measurement`. Le serveur
// les envoie au front comme le bord du VPS (`ops/vps/Caddyfile.sealcell`, `web/scripts/serve-site.ts`), sans casse.
import type { TabKey } from "./types";

export type TabRoute = { key: TabKey; label: string; path: string; match: (pathname: string) => boolean };

/** Un chemin exact (avec ou sans `/` final), ou ce chemin et tout ce qui est dessous. */
const exact = (p: string) => (pathname: string) => new RegExp(`^${p}/?$`, "i").test(pathname);
const under = (p: string) => (pathname: string) => new RegExp(`^${p}(?:/.*)?$`, "i").test(pathname);

/** L'ordre de JB (5/12) : l'IA privée, puis les compétences, puis les agents. */
export const TAB_ROUTES: readonly TabRoute[] = [
  { key: "inference", label: "Private AI", path: "/inference", match: exact("/inference") },
  { key: "skills", label: "Sealed skills", path: "/skills", match: under("/skills") },
  { key: "trapped", label: "Trapped skill", path: "/trapped", match: exact("/trapped") },
  { key: "agents", label: "Online agents", path: "/agents", match: under("/agents") },
  { key: "templates", label: "Agent templates", path: "/templates", match: exact("/templates") },
  { key: "data-seller", label: "Data seller", path: "/data-seller", match: exact("/data-seller") },
  { key: "machines", label: "Machines on Hedera", path: "/proofs", match: exact("/proofs") },
  { key: "measurement", label: "Measurement", path: "/measurement", match: exact("/measurement") },
];

/** L'onglet d'un chemin, ou null (le chemin n'est pas une page Proofs). */
export function routeOf(pathname: string): TabRoute | null {
  return TAB_ROUTES.find((t) => t.match(pathname)) ?? null;
}
