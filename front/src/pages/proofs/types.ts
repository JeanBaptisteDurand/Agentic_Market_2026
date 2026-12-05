// Le cadre de la page Proofs (5/12, lanes fp1, fp2, fp3) : chaque onglet reçoit le chemin et la requête de l'adresse
// courante (`/skills/<id>`, `/agents/<name>?owner=0.0.x`), et rien d'autre.
import type { ComponentType } from "react";

export type TabProps = { path: string; query: URLSearchParams };

export type TabKey = "inference" | "skills" | "trapped" | "agents" | "templates" | "data-seller" | "machines" | "measurement";

/** Une entrée de la barre d'onglets : sa clé, son nom, son adresse, les chemins qui l'ouvrent, son composant. */
export type TabDef = {
  key: TabKey;
  label: string;
  path: string;
  match: (pathname: string) => boolean;
  component: ComponentType<TabProps>;
};
