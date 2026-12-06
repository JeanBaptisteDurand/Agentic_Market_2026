// chat-6 (6/12) : zod sans ses analyseurs compilés, posé avant tout module qui lit avec zod (la politique du site refuse
// `new Function`, que zod sondait à chaque question du chat : deux alertes CSP par question)
import "@/ai/zodJitless";
import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "./styles/index.css";
import "./styles/scene.css";
import "./styles/market.css";
import "./styles/tech.css";
import "./styles/publish.css";
import fontUrl from "./fonts/archivo-wdth.woff2?url";
import App from "./App";
import Chat from "./pages/Market";
import Technology from "./pages/Technology";
import Publish from "./pages/Publish";
import { BRAND } from "./lib/brand";
import { pageOf } from "./lib/route";
import { routeOf } from "./pages/proofs/routes";

// la page Proofs (les huit onglets, 5/12) arrive en un morceau à part : l'accueil et le marché ne la chargent pas
const Proofs = lazy(() => import("./pages/proofs/Proofs"));

// la face display est préchargée (stack.md, « Polices et CLS »)
const l = document.createElement("link");
l.rel = "preload"; l.as = "font"; l.type = "font/woff2"; l.crossOrigin = ""; l.href = fontUrl;
document.head.appendChild(l);

// les titres en pixels restent cachés jusqu'à leur construction (PixelTitle.ts) ; sans mouvement, rien n'est caché
if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) document.documentElement.classList.add("px-wait");
// filet : si les titres n'ont pas démarré au bout de 4 s (script en panne), on les montre
window.setTimeout(() => document.documentElement.classList.add("px-timeout"), 4000);
// cinq pages, sans routeur : /chat le chat de Sealy (5/12 au soir, ex-Market ; /market reste son alias) ; /technology la page technique (5/12) ; /publish la page des créateurs
// et du wallet (5/12, au soir) ; les dix adresses de
// l'ancien explorateur (/proofs, /skills, /skills/<id>, /agents, /agents/<name>, /templates, /data-seller, /inference,
// /trapped, /measurement) la page Proofs, sur l'onglet de l'adresse (5/12) ; tout le reste l'accueil (treizième
// retour). La même table que le serveur local et le Caddy du serveur (web/scripts/serve-site.ts).
const page = pageOf(location.pathname);
const proofTab = page === "landing" ? routeOf(location.pathname) : null;
document.title = page === "chat" ? `${BRAND.displayName} Chat` : page === "technology" ? `${BRAND.displayName} Technology` : page === "publish" ? `${BRAND.displayName} Publish` : proofTab ? `${proofTab.label}, ${BRAND.displayName} Proofs` : document.title;
createRoot(document.getElementById("root")!).render(
  page === "chat" ? <Chat /> : page === "technology" ? <Technology /> : page === "publish" ? <Publish /> : proofTab ? <Suspense fallback={null}><Proofs /></Suspense> : <App />,
);
