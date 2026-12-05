// La page que montre le front pour un chemin (main.tsx) : /chat (et son ancienne adresse /market, gardée : le README,
// les documents des juges et les vieux liens la citent), /technology, /publish, avec ou sans « / » final, sans
// distinguer les capitales comme le Caddy du serveur ; tout le reste est l'accueil.
export type FrontPage = "landing" | "chat" | "technology" | "publish";

export function pageOf(pathname: string): FrontPage {
  const p = pathname.toLowerCase();
  if (/^\/(?:chat|market)\/?$/.test(p)) return "chat";
  if (/^\/technology\/?$/.test(p)) return "technology";
  if (/^\/publish\/?$/.test(p)) return "publish";
  return "landing";
}
