// La navigation, partagée par l'accueil et le marché (treizième retour : « ne garde que l'accès à la démo, à la page
// Market, à la page docs et à la page install, le hero de l'accueil »). Le 5/12, les pages de l'explorateur (servies
// sur le même domaine : /skills, /agents, /proofs) remplacent « Docs soon » ; la doc est le dépôt, au pied de page.
// Sur l'accueil, les liens de l'accueil passent par le défilement verrouillé (steps) ; ailleurs, ce sont de vraies
// adresses (/#demo, /chat, /#welcome). Le 5/12 au soir, « Market » devient « Chat » (/chat ; /market en reste l'alias). Le 5/12 (lane tourtech), la page Technologie (/technology) entre dans la liste ;
// le 5/12 au soir, la page Publish (/publish : le wallet, publier une compétence ou un agent).
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { state, subscribe } from "@/lib/store";
import { steps } from "@/lib/steps";
import { sfx } from "@/lib/sound";
import { BRAND } from "@/lib/brand";

/** Le bouton son (douzième retour) : icône de haut-parleur en pixels, deux états lisibles, mémorisé. */
function SoundToggle() {
  const [on, setOn] = useState(sfx.on);
  useEffect(() => { const off = sfx.subscribe(setOn); return () => { off(); }; }, []);
  return (
    <button className="sound-toggle" data-front-free aria-pressed={on} aria-label={on ? "Sound on, turn it off" : "Sound off, turn it on"} onClick={() => sfx.set(!on)}>
      <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" shapeRendering="crispEdges">
        <path d="M2 6h3v4H2zM5 5h2v6H5zM7 3h2v10H7z" fill="currentColor" />
        {on ? <path d="M11 6h1v4h-1zM13 4h1v8h-1z" fill="currentColor" /> : <path d="M11 5h1v1h-1zM12 6h1v1h-1zM13 7h1v2h-1zM12 9h1v1h-1zM11 10h1v1h-1zM14 6h1v1h-1zM14 9h1v1h-1zM15 5h1v1h-1zM15 10h1v1h-1z" fill="currentColor" />}
      </svg>
      <span className="sound-label">{on ? "Sound on" : "Sound off"}</span>
    </button>
  );
}

type Item = { key: string; label: string; href: string; part?: string; soon?: boolean };
const ITEMS: Item[] = [
  { key: "demo", label: "Demo", href: "/#demo", part: "demo" },
  { key: "chat", label: "Chat", href: "/chat" },
  { key: "skills", label: "Skills", href: "/skills" },
  { key: "agents", label: "Agents", href: "/agents" },
  { key: "proofs", label: "Proofs", href: "/proofs" },
  { key: "technology", label: "Technology", href: "/technology" },
  { key: "publish", label: "Publish", href: "/publish" },
  { key: "install", label: "Install", href: "/#welcome", part: "welcome" },
];
// le chapitre actif de l'accueil, rapporté aux entrées
const ACTIVE_OF: Record<string, string> = { welcome: "install", trap: "demo" };

export function SiteNav({ page }: { page: "landing" | "chat" | "technology" | "proofs" | "publish" }) {
  const [menu, setMenu] = useState(false);
  const [active, setActive] = useState(page === "landing" ? "install" : page);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (page !== "landing") return;
    const off = subscribe(() => setActive(ACTIVE_OF[state.active] ?? ""));
    return () => { off(); };
  }, [page]);
  useEffect(() => {
    // l'encre de la navigation suit ce qui passe dessous ; elle se range quand on descend, revient quand on remonte
    let lastY = window.scrollY;
    const tick = () => {
      const el = ref.current;
      if (!el) return;
      const y = el.offsetHeight / 2;
      let onInk = true;
      for (const sh of document.querySelectorAll<HTMLElement>(".sheet")) {
        const r = sh.getBoundingClientRect();
        if (r.top <= y && r.bottom >= y && r.left < window.innerWidth * 0.5) { onInk = false; break; }
      }
      const v = onInk ? "ink" : "paper";
      if (el.dataset.on !== v) el.dataset.on = v;
      const sy = window.scrollY;
      const top = sy < 40 ? "1" : "0";
      if (el.dataset.top !== top) el.dataset.top = top;
      const hide = sy > lastY + 2 && sy > 200 && el.dataset.menu !== "1" ? "1" : sy < lastY - 2 || sy < 200 ? "0" : el.dataset.hide;
      if (hide && el.dataset.hide !== hide) el.dataset.hide = hide;
      lastY = sy;
    };
    gsap.ticker.add(tick);
    return () => gsap.ticker.remove(tick);
  }, []);
  const click = (it: Item) => (e: React.MouseEvent) => {
    setMenu(false);
    if (page === "landing" && it.part) { e.preventDefault(); steps.toPart(it.part); }
  };
  const links = ITEMS.map((it) => (
    <a key={it.key} href={it.href} onClick={click(it)} aria-current={active === it.key ? "page" : undefined}>
      {it.label}{it.soon && <span className="soon"> soon</span>}
    </a>
  ));
  return (
    <header ref={ref} className="nav" data-page={page} data-on="ink" data-top="1" data-hide="0" data-menu={menu ? "1" : "0"}>
      <a href="/" className="nav-mark" onClick={page === "landing" ? (e) => { e.preventDefault(); steps.toPart("welcome"); } : undefined}>{BRAND.displayName}</a>
      <nav className="nav-links" aria-label="Main" data-front-free>{links}</nav>
      <SoundToggle />
      <button className="nav-menu" aria-expanded={menu} aria-controls="menu-sheet" onClick={() => setMenu((m) => !m)}>{menu ? "Close" : "Menu"}</button>
      <div id="menu-sheet" className="menu-sheet" hidden={!menu}>{links}</div>
    </header>
  );
}
