// La page Proofs (5/12, JB : « on doit rester sur le front de Florent, tout propre ») : les pages de l'ancien
// explorateur (web/) deviennent huit onglets d'une seule page, au dessin de Florent, aux mêmes adresses (le README, la
// vidéo et les rapports on-chain y renvoient). Chaque adresse ouvre son onglet ; on passe d'un onglet à l'autre sans
// recharger (history.pushState), et tout lien interne vers une adresse Proofs fait de même. Le fond est l'eau tramée
// du marché, la navigation celle du site, le titre en pixels.
import { useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { startClock } from "@/lib/clock";
import { prefersReduced } from "@/lib/utils";
import { startWater } from "@/components/Water";
import { SiteNav } from "@/components/SiteNav";
import { startPixelTitles } from "@/components/PixelTitle";
import { BRAND } from "@/lib/brand";
import { DEMO } from "@/data/api";
import { TABS, tabOf } from "./tabs";
import "./proofs.css";

declare global { interface Window { __frontReady?: boolean } }

type Loc = { pathname: string; search: string };
const here = (): Loc => ({ pathname: location.pathname, search: location.search });

/** Va à une adresse Proofs sans recharger ; false si l'adresse n'en est pas une (le navigateur fait alors le reste). */
export function navigate(href: string, replace = false): boolean {
  const url = new URL(href, location.href);
  if (url.origin !== location.origin || tabOf(url.pathname) === null) return false;
  history[replace ? "replaceState" : "pushState"](null, "", url.pathname + url.search + url.hash);
  window.dispatchEvent(new PopStateEvent("popstate"));
  return true;
}

export default function Proofs() {
  const waterCv = useRef<HTMLCanvasElement>(null);
  const [loc, setLoc] = useState<Loc>(here);
  const tab = tabOf(loc.pathname) ?? TABS[0];

  // l'adresse : les flèches du navigateur, et nos propres changements (navigate)
  useEffect(() => {
    const onPop = () => setLoc(here());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => { document.title = `${tab.label} · ${BRAND.displayName} Proofs`; }, [tab]);

  // le fond, l'horloge, les titres en pixels (comme le marché, sans Sealy)
  useEffect(() => {
    startClock();
    const w = waterCv.current ? startWater(waterCv.current, { reduced: prefersReduced() }) : null;
    if (!w) document.documentElement.dataset.nowater = "1";
    const tick = () => w?.frame();
    gsap.ticker.add(tick);
    let stopPx = () => {};
    document.fonts.ready.then(() => { stopPx = startPixelTitles(); window.setTimeout(() => (window.__frontReady = true), 300); });
    document.documentElement.dataset.phase = "market";
    return () => { gsap.ticker.remove(tick); w?.dispose(); stopPx(); };
  }, []);

  /** Un lien interne vers une adresse Proofs (une barre d'onglets, une compétence, un agent) : pas de rechargement. */
  const onClick = (e: React.MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement).closest("a");
    if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download") || a.dataset.reload !== undefined) return;
    const href = a.getAttribute("href");
    if (!href || href.startsWith("#")) return;
    if (navigate(href)) {
      e.preventDefault();
      // un nouvel onglet : on remonte en haut ; dans le même onglet (une compétence, un agent), aussi
      window.scrollTo(0, 0);
    }
  };

  const tabKeys = (e: React.KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.key === tab.key);
    const n = e.key === "ArrowRight" ? (i + 1) % TABS.length : e.key === "ArrowLeft" ? (i - 1 + TABS.length) % TABS.length : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : -1;
    if (n < 0) return;
    e.preventDefault();
    navigate(TABS[n].path);
    document.getElementById(`pf-tab-${TABS[n].key}`)?.focus();
  };

  // l'onglet actif reste visible dans la barre, au téléphone (elle défile)
  useEffect(() => {
    // seule la barre défile (jamais la page) : scrollIntoView ferait aussi défiler le document
    const el = document.getElementById(`pf-tab-${tab.key}`);
    const bar = el?.parentElement;
    if (!el || !bar) return;
    const left = el.getBoundingClientRect().left - bar.getBoundingClientRect().left + bar.scrollLeft;
    if (left < bar.scrollLeft) bar.scrollLeft = left;
    else if (left + el.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = left + el.offsetWidth - bar.clientWidth;
  }, [tab.key]);

  const Active = tab.component;
  // une seule requête par adresse : un onglet peut la mettre dans ses dépendances sans boucler
  const query = useMemo(() => new URLSearchParams(loc.search), [loc.search]);
  return (
    <div className="page proofs-page" onClick={onClick}>
      <canvas ref={waterCv} className="water" aria-hidden="true" />
      <SiteNav page="market" />
      <main className="pf">
        <header className="pf-head" data-front-free>
          <h1 className="pf-title">Proofs</h1>
          <p className="pf-sub">
            {DEMO
              ? <>Example data, not read from Hedera: every name, account and price here is made up. <a href="?demo=0" data-reload>Show the live data</a></>
              : "Each tab shows what runs sealed, who paid whom and what was refused, read live from Hedera testnet; every account, call and price links to HashScan."}
          </p>
        </header>
        <nav className="pf-tabs" aria-label="Proofs" data-front-free>
          <div role="tablist" aria-label="Proofs" className="pf-tablist" onKeyDown={tabKeys}>
            {TABS.map((t, i) => (
              <a key={t.key} id={`pf-tab-${t.key}`} role="tab" href={t.path} aria-selected={t.key === tab.key} aria-controls="pf-panel" tabIndex={t.key === tab.key ? 0 : -1} className="pf-tab">
                <span className="pf-tab-n" aria-hidden="true">{String(i + 1).padStart(2, "0")}</span>{t.label}
              </a>
            ))}
          </div>
        </nav>
        <div id="pf-panel" role="tabpanel" aria-labelledby={`pf-tab-${tab.key}`} className="pf-body">
          <Active key={tab.key} path={loc.pathname} query={query} />
        </div>
      </main>
    </div>
  );
}
