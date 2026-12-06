// Le défilement verrouillé par partie (douzième retour de l'owner : « verrouiller le scroll à chaque partie, chaque
// scroll va jouer la démo en restant bloqué dessus »). Chaque chapitre ([data-chapter]) déclare ses arrêts
// (data-stops : fractions de sa course collante) ; un geste (molette, trackpad, glissement, flèches, Page, Espace)
// avance d'un arrêt, jamais plus : un verrou tient pendant la transition.
// 6/12 (testeurs : « les transitions sont très lentes ») : une transition dure 0,45 à 0,8 s (0,75 à 1,25 s avant), le
// verrou se lève 60 ms après ; les schémas « The fix » et « Built for Hedera » ne prennent qu'un arrêt chacun.
// 6/12, 3 h (JB : « le scroll doit faire les étapes, comme Next », et « sur certains ordinateurs un seul scroll saute
// The fix ») : un geste = un pas, quel que soit l'appareil (src/lib/gesture.ts : la traîne d'inertie d'un trackpad est
// du même geste, elle ne joue plus un deuxième arrêt) ; sur l'arrêt d'un schéma, le geste joue son pas suivant ou
// précédent (le même Next que son bouton) ; à son dernier pas, le geste suivant passe à l'arrêt d'après ; à son premier,
// un geste vers le haut revient à l'arrêt d'avant. Pareil pour ↓ ↑ Page Espace et un glissement au téléphone.
// La démo et le schéma sont des arrêts comme les autres ; les boutons (Run the demo, Install) avancent d'un pas.
// Écouteurs maison (molette, toucher ; avant : GSAP Observer), qui empêchent le défilement natif ; Lenis arrêté,
// déplacé seulement par scrollTo({ force: true }) sur l'horloge GSAP.
// Au téléphone, une partie en flux plus haute que l'écran reçoit des arrêts tous les 80 % d'écran.
// Mouvement réduit : pas de verrou, défilement libre.
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { lenis } from "@/lib/clock";
import { prefersReduced } from "@/lib/utils";
import { sfx } from "@/lib/sound";
import { KEY_OWNERS, keepStop, mergeStops, stepDuration, stepLock, stopAbove } from "@/lib/slides";
import { endDelay, gestureReader, GESTURE, isNotch, pageKeyDir, routeStep, SCHEMA_HOLD, swipeReader, wheelPixels, type Dir, type StepHolder } from "@/lib/gesture";

gsap.registerPlugin(ScrollTrigger);

type Stop = { y: number; part: string };
let stops: Stop[] = [];
let index = 0;
// le verrou d'un pas (RL-1 : levé aussi par la barre de défilement, et au plus tard 0,25 s après la durée du pas)
const lock = stepLock();
let enabled = false;
const listeners = new Set<(i: number, s: Stop) => void>();
// les schémas qui prennent les pas tant qu'ils tiennent l'écran (DemoScene, HederaScene)
const holders = new Set<StepHolder>();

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

/** Un geste (molette, glissement, touche) : le pas du schéma qui tient l'écran, ou l'arrêt voisin de la page. Un pas de
 *  schéma retient les gestes SCHEMA_HOLD s ; rien pendant un pas en cours. */
function gesture(d: Dir) {
  if (!enabled || lock.busy) return;
  if (routeStep(d, holders) === "schema") {
    const done = lock.take(SCHEMA_HOLD);
    window.setTimeout(done, SCHEMA_HOLD * 1000);
    return;
  }
  goTo(d > 0 ? index + 1 : back());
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
  /** un schéma prend les pas tant qu'il tient l'écran (rend ce qui le retire) */
  hold: (h: StepHolder) => { holders.add(h); return () => { holders.delete(h); }; },
  get enabled() { return enabled; },
};

export function startSteps() {
  if (prefersReduced() || new URLSearchParams(location.search).get("free") === "1") return () => {};
  enabled = true;
  compute();
  index = nearest();
  lenis?.stop();
  // un geste à l'intérieur d'une zone qui défile d'elle-même (la rangée de reçus au téléphone) reste à elle ; sur un
  // écran large, la rangée glisse avec la page : la molette au-dessus d'elle continue le défilement
  const ownScroll = window.innerWidth <= 760 ? ".receipts" : null;
  const ignored = (e: Event) => !!ownScroll && !!(e.target as Element | null)?.closest?.(ownScroll);
  // la molette : un geste, un pas (src/lib/gesture.ts) ; la fin du geste est lue `gap` ms après son dernier événement,
  // et attendue encore si la page était bloquée (endDelay)
  const reader = gestureReader();
  let ending = 0;
  let lastWheel = 0;
  const armEnd = (ms: number) => {
    window.clearTimeout(ending);
    const due = performance.now() + ms;
    ending = window.setTimeout(() => {
      const now = performance.now();
      const again = endDelay(now, due, lastWheel);
      if (again !== null) { armEnd(again); return; }
      const late = reader.end(now, lock.busy);
      if (late) gesture(late);
    }, ms);
  };
  const onWheel = (e: WheelEvent) => {
    // Ctrl + molette (et le pincement du trackpad) : le zoom du navigateur
    if (e.ctrlKey || ignored(e)) return;
    if (e.cancelable) e.preventDefault();
    const px = wheelPixels(e.deltaY, e.deltaMode, window.innerHeight);
    const notch = isNotch(e.deltaY, e.deltaMode, (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY);
    lastWheel = e.timeStamp;
    const d = reader.wheel({ px, t: e.timeStamp, notch }, lock.busy);
    armEnd(GESTURE.gap + 10);
    if (d) gesture(d);
  };
  window.addEventListener("wheel", onWheel, { passive: false });
  // le toucher : un glissement vertical de 40 px, un pas ; le reste du contact ne joue rien
  const swipe = swipeReader();
  let touching = false;
  const onTouchStart = (e: TouchEvent) => {
    touching = !ignored(e);
    if (!touching) return;
    swipe.start(e.touches[0]?.clientY ?? 0);
    if (e.touches.length > 1) swipe.cancel();
  };
  const onTouchMove = (e: TouchEvent) => {
    if (!touching) return;
    if (e.cancelable) e.preventDefault();
    if (e.touches.length > 1) { swipe.cancel(); return; }
    const d = swipe.move(e.touches[0]?.clientY ?? 0, lock.busy);
    if (d) gesture(d);
  };
  const onTouchEnd = (e: TouchEvent) => { if (!e.touches.length) { touching = false; swipe.end(); } };
  window.addEventListener("touchstart", onTouchStart, { passive: true });
  window.addEventListener("touchmove", onTouchMove, { passive: false });
  window.addEventListener("touchend", onTouchEnd, { passive: true });
  window.addEventListener("touchcancel", onTouchEnd, { passive: true });
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    // un champ, des onglets ou Sealy (ses flèches le poussent) gardent leurs touches
    if (t.closest?.(KEY_OWNERS)) return;
    const d = pageKeyDir(e, !!t.closest?.("button, a"));
    if (d) { e.preventDefault(); gesture(d); return; }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "Home") { e.preventDefault(); goTo(0); }
    else if (e.key === "End") { e.preventDefault(); goTo(stops.length - 1); }
  };
  window.addEventListener("keydown", onKey);
  // la barre de défilement, un saut d'ancre ou ?s= : l'index suit la position réelle
  let t = 0;
  const onScroll = () => { if (lock.busy) return; window.clearTimeout(t); t = window.setTimeout(() => { if (!lock.busy) index = nearest(); }, 160); };
  window.addEventListener("scroll", onScroll, { passive: true });
  const onResize = () => { const cur = stops[index]?.part; compute(); index = nearest(); void cur; };
  ScrollTrigger.addEventListener("refresh", onResize);
  return () => {
    window.clearTimeout(ending);
    window.removeEventListener("wheel", onWheel);
    window.removeEventListener("touchstart", onTouchStart); window.removeEventListener("touchmove", onTouchMove);
    window.removeEventListener("touchend", onTouchEnd); window.removeEventListener("touchcancel", onTouchEnd);
    window.removeEventListener("keydown", onKey); window.removeEventListener("scroll", onScroll); ScrollTrigger.removeEventListener("refresh", onResize); lenis?.start(); enabled = false; };
}
