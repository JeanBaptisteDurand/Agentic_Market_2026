// Le défilement verrouillé par partie (douzième retour de l'owner : « verrouiller le scroll à chaque partie, chaque
// scroll va jouer la démo en restant bloqué dessus »). Chaque chapitre ([data-chapter]) déclare ses arrêts
// (data-stops : fractions de sa course collante) ; un geste (molette, trackpad, glissement, flèches, Page, Espace)
// avance d'un arrêt, jamais plus : un verrou tient pendant la transition et absorbe les rafales du trackpad.
// 6/12 (testeurs : « les transitions sont très lentes ») : une transition dure 0,45 à 0,8 s (0,75 à 1,25 s avant), le
// verrou se lève 60 ms après ; les schémas « The fix » et « Built for Hedera » ne prennent plus qu'un arrêt chacun
// (leurs pas se parcourent avec leurs flèches, src/lib/slides.ts).
// La démo et le schéma sont des arrêts comme les autres ; les boutons (Run the demo, Install) avancent d'un pas.
// GSAP Observer (Context7 /greensock/gsap : type "wheel,touch", wheelSpeed -1, onUp suivant, onDown précédent,
// preventDefault) ; Lenis arrêté, déplacé seulement par scrollTo({ force: true }) sur l'horloge GSAP.
// Au téléphone, une partie en flux plus haute que l'écran reçoit des arrêts tous les 80 % d'écran.
// Mouvement réduit : pas de verrou, défilement libre.
import gsap from "gsap";
import { Observer } from "gsap/Observer";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { lenis } from "@/lib/clock";
import { prefersReduced } from "@/lib/utils";
import { sfx } from "@/lib/sound";
import { stepDuration } from "@/lib/slides";

gsap.registerPlugin(Observer, ScrollTrigger);

type Stop = { y: number; part: string };
let stops: Stop[] = [];
let index = 0;
let busy = false;
let enabled = false;
const listeners = new Set<(i: number, s: Stop) => void>();

const maxScroll = () => document.documentElement.scrollHeight - window.innerHeight;

function compute() {
  const out: Stop[] = [];
  const H = window.innerHeight;
  for (const ch of document.querySelectorAll<HTMLElement>("[data-chapter]")) {
    const part = ch.id || ch.dataset.chapter || "";
    const top = ch.getBoundingClientRect().top + window.scrollY;
    const range = Math.max(0, ch.offsetHeight - H);
    const stage = ch.querySelector<HTMLElement>(":scope > .stage");
    const sticky = !!stage && getComputedStyle(stage).position === "sticky";
    // une partie en flux qui déclare ses arrêts les garde sur un écran large (la fin : le titre, puis le pied de page,
    // sans arrêt à mi-chemin où la commande passait sous la navigation, 6/12) ; au téléphone, tous les 80 % d'écran
    const declared = !!ch.dataset.stops && window.innerWidth > 760;
    if (sticky || range < H * 0.3 || declared) {
      const fr = (ch.dataset.stops || "0").split(",").map(Number);
      for (const f of fr) out.push({ y: Math.round(top + f * range), part });
    } else {
      // une partie en flux, plus haute que l'écran : un arrêt tous les 80 % d'écran
      for (let y = top; y < top + range + 1; y += H * 0.8) out.push({ y: Math.round(y), part });
      out.push({ y: Math.round(top + range), part });
    }
  }
  out.push({ y: maxScroll(), part: "end" });
  const m = maxScroll();
  stops = out.map((s) => ({ ...s, y: Math.min(m, Math.max(0, s.y)) }))
    .filter((s, i, a) => i === 0 || Math.abs(s.y - a[i - 1].y) > 4);
}

function nearest(y = window.scrollY) {
  let best = 0;
  for (let i = 1; i < stops.length; i++) if (Math.abs(stops[i].y - y) < Math.abs(stops[best].y - y)) best = i;
  return best;
}

function goTo(i: number, opts: { duration?: number; sound?: boolean } = {}) {
  if (!stops.length) return;
  i = Math.max(0, Math.min(stops.length - 1, i));
  const from = index;
  index = i;
  const d = opts.duration ?? stepDuration(Math.abs(stops[i].y - window.scrollY));
  busy = true;
  if (opts.sound !== false && i !== from) sfx.step();
  listeners.forEach((f) => f(i, stops[i]));
  if (!lenis || prefersReduced()) {
    window.scrollTo(0, stops[i].y);
    busy = false;
    return;
  }
  lenis.scrollTo(stops[i].y, {
    duration: d, force: true, lock: true,
    easing: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    onComplete: () => window.setTimeout(() => (busy = false), 60),
  });
}

export const steps = {
  next: () => { if (enabled && !busy) goTo(index + 1); else if (!enabled) window.scrollBy(0, window.innerHeight * 0.8); },
  prev: () => { if (enabled && !busy) goTo(index - 1); },
  /** premier arrêt d'une partie (navigation, ancres) */
  toPart: (part: string, k = 0) => {
    if (!enabled) { document.getElementById(part)?.scrollIntoView(); return; }
    const first = stops.findIndex((s) => s.part === part);
    if (first >= 0) goTo(first + k);
  },
  refresh: () => { if (!enabled) return; compute(); index = nearest(); },
  current: () => stops[index],
  onChange: (f: (i: number, s: Stop) => void) => { listeners.add(f); return () => listeners.delete(f); },
  get enabled() { return enabled; },
};

export function startSteps() {
  if (prefersReduced() || new URLSearchParams(location.search).get("free") === "1") return () => {};
  enabled = true;
  compute();
  index = nearest();
  lenis?.stop();
  const obs = Observer.create({
    target: window, type: "wheel,touch", wheelSpeed: -1, tolerance: 12, preventDefault: true,
    // un geste à l'intérieur d'une zone qui défile d'elle-même (la rangée de reçus au téléphone) reste à elle ;
    // sur un écran large, la rangée glisse avec la page : la molette au-dessus d'elle continue le défilement
    ignore: window.innerWidth <= 760 ? ".receipts" : undefined,
    onUp: () => !busy && goTo(index + 1),
    onDown: () => !busy && goTo(index - 1),
  });
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, [contenteditable]")) return;
    const k = e.key;
    if (k === "ArrowDown" || k === "PageDown" || (k === " " && !t.closest("button, a"))) { e.preventDefault(); if (!busy) goTo(index + 1); }
    else if (k === "ArrowUp" || k === "PageUp") { e.preventDefault(); if (!busy) goTo(index - 1); }
    else if (k === "Home") { e.preventDefault(); goTo(0); }
    else if (k === "End") { e.preventDefault(); goTo(stops.length - 1); }
  };
  window.addEventListener("keydown", onKey);
  // la barre de défilement, un saut d'ancre ou ?s= : l'index suit la position réelle
  let t = 0;
  const onScroll = () => { if (busy) return; window.clearTimeout(t); t = window.setTimeout(() => { if (!busy) index = nearest(); }, 160); };
  window.addEventListener("scroll", onScroll, { passive: true });
  const onResize = () => { const cur = stops[index]?.part; compute(); index = nearest(); void cur; };
  ScrollTrigger.addEventListener("refresh", onResize);
  return () => { obs.kill(); window.removeEventListener("keydown", onKey); window.removeEventListener("scroll", onScroll); ScrollTrigger.removeEventListener("refresh", onResize); lenis?.start(); enabled = false; };
}
