import { createRoot } from "react-dom/client";
import "./styles/index.css";
import "./styles/scene.css";
import "./styles/market.css";
import fontUrl from "./fonts/archivo-wdth.woff2?url";
import App from "./App";
import Market from "./pages/Market";

// la face display est préchargée (stack.md, « Polices et CLS »)
const l = document.createElement("link");
l.rel = "preload"; l.as = "font"; l.type = "font/woff2"; l.crossOrigin = ""; l.href = fontUrl;
document.head.appendChild(l);

// deux pages, sans routeur : /market affiche le marché, tout le reste l'accueil (treizième retour)
const isMarket = /^\/market\/?$/.test(location.pathname);
document.title = isMarket ? "Claudus Market" : document.title;
createRoot(document.getElementById("root")!).render(isMarket ? <Market /> : <App />);
