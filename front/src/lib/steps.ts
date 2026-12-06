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
import { keepStop, mergeStops, stepDuration, stepLock, stopAbove } from "@/lib/slides";

gsap.registerPlugin(Observer, ScrollTrigger);

type Stop = { y: number; part: string };
let stops: Stop[] = [];
let index = 0;
// le verrou d'un pas (RL-1 : levé aussi par la barre de défilement, et au plus tard 0,25 s après la durée du pas)
const lock = stepLock();
let enabled = false;
const listeners = new Set<(i: number, s: Stop) => void>();

const maxScroll = () => document.documentElement.scrollHeight - window.innerHeight;
const navHeight = () => document.querySelector<HTMLElement>("header.nav")?.offsetHeight ?? 0;

function compute() {
  const out: Stop[] = [];
  const H = window.innerHeight;
  for (const ch of document.querySelectorAll<HTMLElement>("[data-chapter]")) {
    const part = ch.id || ch.dataset.chapter || "";
    const top = ch.getBoundingClientRect().top + window.scrollY;
    const range = Math.max(0, ch.offsetHeight - H);
    const stage = ch.querySelector<HTMLElement>(":scope > .stage");
    const sticky = !!stage && getComputedStyle(stage).position === "sticky";
    if (sticky || range < H * 0.3) {
      const fr = (ch.dataset.stops || "0").split(",").map(Number);
      for (const f of fr) out.push({ y: Math.round(top + f * range), part });
    } else if (ch.dataset.flow === "keep") {
      // une partie en flux qui dit quoi montrer (la fin : le titre et la commande entiers, puis le pied de page) ; plus
      // d'arrêt tous les 80 % d'écran, qui laissait la bande crème de la commande sous la navigation (F1). Une seule
      // règle pour la fin (6/12, avec le correctif de Florent : « le titre, puis le pied de page, sans arrêt à
      // mi-chemin ») : le bloc compte sans son retrait du bas (14vh d'eau vide), donc l'arrêt reste au haut de la partie,
      // Sealy entier au-dessus du titre, tant que le titre, la bande et sa note tiennent sous la navigation ; il ne
      // descend que si elles n'y tiennent pas
      const navH = navHeight();
      for (const k of ch.querySelectorAll<HTMLElement>("[data-stop-keep]")) {
        const r = k.getBoundingClientRect();
        const pad = parseFloat(getComputedStyle(k).paddingBottom) || 0;
        out.push({ y: Math.round(keepStop(top, r.top + window.scrollY, r.bottom - pad + window.scrollY, H, navH)), part });
      }
      out.push({ y: Math.round(top + range), part });
    } else {
      // une partie en flux, plus haute que l'écran : un arrêt tous les 80 % d'écran
      for (let y = top; y < top + range + 1; y += H * 0.8) out.push({ y: Math.round(y), part });
      out.push({ y: Math.round(top + range), part });
    }
  }
  out.push({ y: maxScroll(), part: "end" });
  const m = maxScroll();
  stops = mergeStops(out.map((s) => ({ ...s, y: Math.min(m, Math.max(0, s.y)) })), H);
}

/** L'index qui suit la position réelle : le dernier arrêt à la position ou au-dessus (F3). */
const nearest = (y = window.scrollY) => stopAbove(stops, y);
/** Entre deux arrêts (après la barre ou une ancre), « précédent » est celui du dessus, pas celui d'avant. */
const back = () => (Math.abs(window.scrollY - (stops[index]?.y ?? 0)) > 4 ? index : index - 1);

function goTo(i: number, opts: { duration?: number; sound?: boolean } = {}) {
  if (!stops.length) return;
  i = Math.max(0, Math.min(stops.length - 1, i));
  const from = index;
  index = i;
  const d = opts.duration ?? stepDuration(Math.abs(stops[i].y - window.scrollY));
  const done = lock.take(d);
  if (opts.sound !== false && i !== from) sfx.step();
  listeners.forEach((f) => f(i, stops[i]));
  if (!lenis || prefersReduced()) {
    window.scrollTo(0, stops[i].y);
    done();
    return;
  }
  lenis.scrollTo(stops[i].y, {
    duration: d, force: true, lock: true,
    easing: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    onComplete: () => window.setTimeout(done, 60),
  });
}

export const steps = {
  next: () => { if (enabled && !lock.busy) goTo(index + 1); else if (!enabled) window.scrollBy(0, window.innerHeight * 0.8); },
  prev: () => { if (enabled && !lock.busy) goTo(back()); },
  /** premier arrêt d'une partie (navigation, ancres) */
  toPart: (part: string, k = 0) => {
    if (!enabled) { document.getElementById(part)?.scrollIntoView(); return; }
    const first = stops.findIndex((s) => s.part === part);
    if (first >= 0) goTo(first + k);
  },
  refresh: () => { if (!enabled) return; compute(); index = nearest(); },
  /** la barre de défilement prend la main : le pas en cours s'arrête là, sans attendre sa fin (RL-1) */
  release: () => lock.release(),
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
    onUp: () => !lock.busy && goTo(index + 1),
    onDown: () => !lock.busy && goTo(back()),
  });
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, [contenteditable]")) return;
    const k = e.key;
    if (k === "ArrowDown" || k === "PageDown" || (k === " " && !t.closest("button, a"))) { e.preventDefault(); if (!lock.busy) goTo(index + 1); }
    else if (k === "ArrowUp" || k === "PageUp") { e.preventDefault(); if (!lock.busy) goTo(back()); }
    else if (k === "Home") { e.preventDefault(); goTo(0); }
    else if (k === "End") { e.preventDefault(); goTo(stops.length - 1); }
  };
  window.addEventListener("keydown", onKey);
  // la barre de défilement, un saut d'ancre ou ?s= : l'index suit la position réelle
  let t = 0;
  const onScroll = () => { if (lock.busy) return; window.clearTimeout(t); t = window.setTimeout(() => { if (!lock.busy) index = nearest(); }, 160); };
  window.addEventListener("scroll", onScroll, { passive: true });
  const onResize = () => { const cur = stops[index]?.part; compute(); index = nearest(); void cur; };
  ScrollTrigger.addEventListener("refresh", onResize);
  return () => { obs.kill(); window.removeEventListener("keydown", onKey); window.removeEventListener("scroll", onScroll); ScrollTrigger.removeEventListener("refresh", onResize); lenis?.start(); enabled = false; };
}
