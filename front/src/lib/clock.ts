// Une seule horloge : le ticker GSAP pilote Lenis et ScrollTrigger (Lenis README, intégration GSAP, lue via Context7).
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import { prefersReduced } from "./utils";

gsap.registerPlugin(ScrollTrigger);

export let lenis: Lenis | null = null;

export function startClock() {
  if (lenis) return lenis;
  lenis = new Lenis({ lerp: 0.075, autoRaf: false, smoothWheel: !prefersReduced() });
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((time) => lenis?.raf(time * 1000));
  gsap.ticker.lagSmoothing(0);
  return lenis;
}

export const params = new URLSearchParams(window.location.search);

/** ?s= : position figée, en pixels (« 1800 »), en fraction (« 0.4 »), par planche (« trap ») ou dans une planche (« demo@0.4 »). */
export function applyScrollParam() {
  const s = params.get("s");
  if (!s) return;
  let y = 0;
  const [id, frac] = s.split("@");
  const el = document.getElementById(id);
  // « demo@0.4 » : à 40 % de la course d'un chapitre collant
  if (el) y = el.getBoundingClientRect().top + window.scrollY + (frac ? parseFloat(frac) * (el.offsetHeight - window.innerHeight) : 0);
  else if (/^\d*\.\d+$/.test(s)) y = parseFloat(s) * (document.documentElement.scrollHeight - window.innerHeight);
  else y = parseFloat(s) || 0;
  lenis?.scrollTo(y, { immediate: true, force: true });
  window.scrollTo(0, y);
  ScrollTrigger.update();
}
