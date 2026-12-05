// Deux gestes typographiques des références, adaptés aux deux encres.
// 1. WakeText : la typo qui se serre puis s'écarte au passage du phoque (It looks back, n° 1, analyse § 4 : mots en
//    inline-block, rayon d'influence max(180 px, 0,26 x hauteur), smoothstep, écart clamp(56, 0,065 x largeur, 110),
//    translate3d seulement, coupé sous 761 px et en mouvement réduit), plus l'axe de largeur (wdth 100 vers 66) que la
//    direction 1 ajoute. Source = la tête du phoque à l'écran (state.sealX, sealY), pas le curseur.
// 2. Letters : l'interaction des lettres de Spline (planche 1, analyse § 11), avec le calcul de React Bits
//    VariableProximity (https://reactbits.dev/r/VariableProximity-TS-TW.json, MIT + Commons Clause : chute
//    « gaussian », lissage 0,2) sur les axes wdth et wght d'Archivo : « detect » se relâche et laisse fuir ses
//    lettres, « seal » se resserre et s'alourdit sous le doigt ou le curseur.
import { useEffect, useRef } from "react";
import gsap from "gsap";
import { state } from "@/lib/store";
import { prefersReduced } from "@/lib/utils";

const GAUSSIAN_EDGE = Math.exp(-2);
const gaussian = (d: number, r: number) => (d >= r ? 0 : (Math.exp(-2 * (d / r) ** 2) - GAUSSIAN_EDGE) / (1 - GAUSSIAN_EDGE));
const smoothstep = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

export function WakeText({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const root = ref.current!;
    // découpe en mots, en gardant les <b> (les vrais chiffres en encre pleine)
    const words: HTMLElement[] = [];
    const walk = (node: Node) => {
      for (const n of Array.from(node.childNodes)) {
        if (n.nodeType === 3) {
          const parts = (n.textContent ?? "").split(/(\s+)/);
          const frag = document.createDocumentFragment();
          for (const p of parts) {
            if (!p) continue;
            if (/^\s+$/.test(p)) { frag.appendChild(document.createTextNode(p)); continue; }
            const s = document.createElement("span");
            s.className = "wake-w rw";
            s.textContent = p;
            frag.appendChild(s);
            words.push(s);
          }
          n.parentNode!.replaceChild(frag, n);
        } else if (n.nodeType === 1) walk(n);
      }
    };
    walk(root);
    const lv = words.map(() => 0);
    const tx = words.map(() => 0);
    const tick = () => {
      if (prefersReduced() || window.innerWidth < 761) { words.forEach((w, i) => { if (lv[i]) { w.style.transform = ""; w.style.fontVariationSettings = ""; lv[i] = 0; } }); return; }
      const r = root.getBoundingClientRect();
      if (r.bottom < -200 || r.top > window.innerHeight + 200) return;
      const R = Math.max(180, 0.26 * window.innerHeight) * 0.6;
      const push = gsap.utils.clamp(56, 110, 0.065 * window.innerWidth);
      words.forEach((w, i) => {
        const b = w.getBoundingClientRect();
        const cy = b.top + b.height / 2;
        const dy = Math.abs(cy - state.sealY);
        const dx = (b.left - tx[i] + b.width / 2) - state.sealX; // position sans le décalage déjà appliqué
        const near = smoothstep(1 - dy / R) * smoothstep(1 - Math.abs(dx) / (state.sealR * 5 + push));
        const target = near;
        lv[i] += (target - lv[i]) * 0.2;
        if (lv[i] < 0.002 && target === 0) { if (w.style.transform) { w.style.transform = ""; w.style.fontVariationSettings = ""; } lv[i] = 0; tx[i] = 0; return; }
        const dir = dx < 0 ? -1 : 1;
        // l'axe de largeur fait le gros du geste (la ligne se resserre en se recomposant) ; l'écart ne joue que
        // quand la tête passe vraiment sur la ligne
        const over = smoothstep(1 - Math.abs(dx) / (state.sealR * 1.4 + push));
        tx[i] = dir * push * lv[i] * over;
        w.style.transform = `translate3d(${tx[i].toFixed(1)}px,0,0)`;
        w.style.fontVariationSettings = `"wdth" ${(100 - 34 * lv[i]).toFixed(1)}`;
      });
    };
    gsap.ticker.add(tick);
    return () => gsap.ticker.remove(tick);
  }, []);
  return <p ref={ref} className={className}>{children}</p>;
}

type Axis = { from: number; to: number };
export function Letters({ word, className = "", wdth, wght, spread = 0 }: { word: string; className?: string; wdth: Axis; wght: Axis; spread?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const root = ref.current!;
    const ls = Array.from(root.querySelectorAll<HTMLElement>(".lt"));
    const lv = ls.map(() => 0);
    const p = { x: -9999, y: -9999 };
    const onMove = (e: PointerEvent) => { p.x = e.clientX; p.y = e.clientY; };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onMove, { passive: true });
    let visible = false;
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(root);
    const tick = () => {
      if (!visible || prefersReduced()) return;
      const wb = root.getBoundingClientRect();
      const mid = wb.left + wb.width / 2;
      const radius = Math.max(220, window.innerWidth * 0.2);
      ls.forEach((l, i) => {
        const b = l.getBoundingClientRect();
        const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
        const target = gaussian(Math.hypot(p.x - cx, p.y - cy), radius);
        lv[i] += (target - lv[i]) * 0.2;
        if (Math.abs(lv[i]) < 0.001 && target === 0) { if (l.style.transform) { l.style.transform = ""; l.style.fontVariationSettings = ""; } return; }
        const k = lv[i];
        l.style.fontVariationSettings = `"wdth" ${(wdth.from + (wdth.to - wdth.from) * k).toFixed(1)}, "wght" ${(wght.from + (wght.to - wght.from) * k).toFixed(0)}`;
        // le mot s'ouvre (ou se ferme) depuis son centre, en continu : aucune lettre ne se détache des autres
        const side = (cx - mid) / Math.max(1, wb.width / 2);
        l.style.transform = spread ? `translate3d(${(side * spread * k).toFixed(1)}px,0,0)` : "";
      });
    };
    gsap.ticker.add(tick);
    return () => { gsap.ticker.remove(tick); io.disconnect(); window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerdown", onMove); };
  }, [wdth.from, wdth.to, wght.from, wght.to, spread]);
  return (
    <span ref={ref} className={className} aria-label={word} role="img">
      {word.split("").map((c, i) => <span key={i} className="lt" aria-hidden="true">{c}</span>)}
    </span>
  );
}

/** Texte révélé mot à mot au défilement (Oryzo, analyse § 1 : « le titre et le paragraphe passent du gris au
 *  crème mot par mot »). Les mots partent lisibles (encre douce) et passent à l'encre pleine ; App.tsx les allume. */
export function Words({ children, className = "" }: { children: string; className?: string }) {
  const parts = children.split(/(\s+)/);
  return (
    <p className={`${className} reveal-words calm`}>
      {parts.map((p, i) => (/^\s+$/.test(p) ? p : <span key={i} className="rw">{p}</span>))}
    </p>
  );
}

/** Le grain de sebg (n° 6 : « ces couleurs et le grain ») : des points d'encre épars, une seule encre, peints une
 *  fois par taille. Repris du principe de React Bits Noise (https://reactbits.dev/r/Noise-TS-TW.json, tuile de bruit
 *  peinte en toile), sans animation ni teinte : le grain est fixe, comme celui d'un papier. */
export function Grain({ density = 0.012 }: { density?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const paint = () => {
      const r = c.getBoundingClientRect();
      const W = Math.round(r.width), H = Math.round(r.height);
      if (!W || !H || (c.width === W && c.height === H)) return;
      c.width = W; c.height = H;
      const g = c.getContext("2d")!;
      g.clearRect(0, 0, W, H);
      g.fillStyle = getComputedStyle(c).color;
      let s = 1013904223;
      const rnd = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
      const n = Math.round(W * H * density);
      for (let i = 0; i < n; i++) g.fillRect(Math.floor(rnd() * W), Math.floor(rnd() * H), 1, 1);
    };
    const ro = new ResizeObserver(paint);
    ro.observe(c);
    return () => ro.disconnect();
  }, [density]);
  return <canvas ref={ref} className="grain" aria-hidden="true" />;
}
