// Le registre des onglets de la page Proofs, dans l'ordre de JB : la clé, le nom, l'adresse, les chemins qui l'ouvrent
// (routes.ts) et le composant de chacun (un fichier par onglet dans tabs/).
import type { TabDef, TabKey } from "./types";
import { TAB_ROUTES } from "./routes";
import PrivateAi from "./tabs/PrivateAi";
import Skills from "./tabs/Skills";
import Trapped from "./tabs/Trapped";
import Agents from "./tabs/Agents";
import Templates from "./tabs/Templates";
import DataSeller from "./tabs/DataSeller";
import Machines from "./tabs/Machines";
import Measurement from "./tabs/Measurement";

const COMPONENTS: Record<TabKey, TabDef["component"]> = {
  inference: PrivateAi,
  skills: Skills,
  trapped: Trapped,
  agents: Agents,
  templates: Templates,
  "data-seller": DataSeller,
  machines: Machines,
  measurement: Measurement,
};

export const TABS: readonly TabDef[] = TAB_ROUTES.map((r) => ({ ...r, component: COMPONENTS[r.key] }));

/** L'onglet d'un chemin, ou null. */
export function tabOf(pathname: string): TabDef | null {
  return TABS.find((t) => t.match(pathname)) ?? null;
}
