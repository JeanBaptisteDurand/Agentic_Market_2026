import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "./styles/index.css";
import "./styles/scene.css";
import "./styles/market.css";
import fontUrl from "./fonts/archivo-wdth.woff2?url";
import App from "./App";
import Market from "./pages/Market";
import { BRAND } from "./lib/brand";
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
// trois pages, sans routeur : /market affiche le marché ; les dix adresses de l'ancien explorateur (/proofs, /skills,
// /skills/<id>, /agents, /agents/<name>, /templates, /data-seller, /inference, /trapped, /measurement) la page Proofs,
// sur l'onglet de l'adresse (5/12) ; tout le reste l'accueil (treizième retour)
const isMarket = /^\/market\/?$/i.test(location.pathname);
const proofTab = routeOf(location.pathname);
document.title = isMarket ? `${BRAND.displayName} Market` : proofTab ? `${proofTab.label} · ${BRAND.displayName} Proofs` : document.title;
createRoot(document.getElementById("root")!).render(
  isMarket ? <Market /> : proofTab ? <Suspense fallback={null}><Proofs /></Suspense> : <App />,
);
