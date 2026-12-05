// La page que montre le front pour un chemin (main.tsx) : /market, /technology, /publish, avec ou sans « / » final, sans
// distinguer les capitales comme le Caddy du serveur ; tout le reste est l'accueil.
export type FrontPage = "landing" | "market" | "technology" | "publish";

export function pageOf(pathname: string): FrontPage {
  const p = pathname.toLowerCase();
  if (/^\/market\/?$/.test(p)) return "market";
  if (/^\/technology\/?$/.test(p)) return "technology";
  if (/^\/publish\/?$/.test(p)) return "publish";
  return "landing";
}
