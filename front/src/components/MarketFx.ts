// Les effets du marché (quatorzième retour : « trop à base d'aplat, de bleu ; plus travaillé, moderne, dynamique,
// spectaculaire »). Tout reste dans la langue de la trame : des rampes et des taches de lumière tramées en Bayer
// 4 × 4 (jamais un dégradé lisse), des éclats de pixels, des fils de paquets carrés entre les colonnes, une marée
// rouge tramée pour le piège. Couleurs : les deux encres et les trois accents (vérifié, argent, menace).
import gsap from "gsap";
import { prefersReduced } from "@/lib/utils";

const B4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const tok = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

/** Une texture tramée : une rampe (verticale, horizontale) ou une tache (radiale), en cases de `cell` px. */
export function dither(color: string, o: { w: number; h: number; cell?: number; kind: "v" | "h" | "radial" | "flat"; from?: number; to?: number; max?: number }) {
  const cell = o.cell ?? 2, cv = document.createElement("canvas");
  cv.width = o.w; cv.height = o.h;
  const g = cv.getContext("2d")!;
  g.fillStyle = color;
  const cols = Math.ceil(o.w / cell), rows = Math.ceil(o.h / cell), from = o.from ?? 0, to = o.to ?? 1, max = o.max ?? 1;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    let t: number;
    if (o.kind === "v") t = from + (to - from) * (y / (rows - 1));
    else if (o.kind === "h") t = from + (to - from) * (x / (cols - 1));
    else if (o.kind === "radial") { const dx = x / (cols - 1) - 0.5, dy = y / (rows - 1) - 0.5; t = Math.max(0, 1 - Math.hypot(dx, dy) * 2); t = t * t; }
    else t = from;
    if (B4[(y % 4) * 4 + (x % 4)] / 16 < t * max) g.fillRect(x * cell, y * cell, cell, cell);
  }
  return `url(${cv.toDataURL()})`;
}

/** Les textures du marché, posées en variables CSS une fois les jetons lus. */
export function installTextures() {
  const r = document.documentElement.style;

  const cream = tok("--c-cream"), foam = tok("--c-foam"), proof = tok("--c-proof"), money = tok("--c-money"), red = tok("--c-evil-ink"), ink = tok("--c-ink");
  r.setProperty("--tx-floor-top", dither(cream, { w: 8, h: 120, kind: "v", from: 0.5, to: 0, cell: 2 }));
  r.setProperty("--tx-floor", dither(foam, { w: 8, h: 160, kind: "v", from: 0, to: 0.55, cell: 2 }));
  r.setProperty("--tx-spot", dither(cream, { w: 360, h: 360, kind: "radial", max: 0.13, cell: 3 }));
  r.setProperty("--tx-spot-ink", dither(ink, { w: 360, h: 360, kind: "radial", max: 0.11, cell: 3 }));
  r.setProperty("--tx-pool", dither(cream, { w: 300, h: 90, kind: "radial", max: 0.55, cell: 3 }));
  r.setProperty("--tx-ink-ramp", dither(ink, { w: 8, h: 120, kind: "v", from: 0, to: 0.35, cell: 2 }));
  r.setProperty("--tx-proof", dither(proof, { w: 20, h: 8, kind: "h", from: 0.8, to: 0, cell: 2 }));
  r.setProperty("--tx-money", dither(money, { w: 40, h: 8, kind: "h", from: 0.0, to: 0.5, cell: 2 }));
  r.setProperty("--tx-threat", dither(red, { w: 20, h: 8, kind: "h", from: 0.8, to: 0, cell: 2 }));
  r.setProperty("--tx-red", dither(red, { w: 8, h: 8, kind: "flat", from: 0.55, cell: 2 }));
  r.setProperty("--tx-lift", dither(ink, { w: 8, h: 8, kind: "flat", from: 0.5, cell: 2 }));
}

/** Un éclat de pixels à l'appui d'un bouton : douze carrés qui partent par paliers. */
export function pixelBurst(x: number, y: number, color: string) {
  if (prefersReduced()) return;
  for (let i = 0; i < 12; i++) {
    const d = document.createElement("i");
    d.className = "px-burst";
    d.style.cssText = `left:${x}px;top:${y}px;background:${color}`;
    document.body.appendChild(d);
    const a = (i / 12) * Math.PI * 2 + Math.random() * 0.3, r = 26 + Math.random() * 30;
    gsap.to(d, { x: Math.round((Math.cos(a) * r) / 3) * 3, y: Math.round((Math.sin(a) * r) / 3) * 3, scale: 0.2, duration: 0.5, ease: "steps(6)", onComplete: () => d.remove() });
  }
}

/** Un fil entre deux éléments : coude orthogonal, pointillé de la couleur du rôle, trois paquets carrés qui y
    voyagent ; il s'efface par paliers. Dessiné dans le calque SVG fixe `.mk-wires`. */
export function wire(from: Element | null, to: Element | null, role: "code" | "proof" | "money" | "threat", opts: { fromSide?: "left" | "right"; toSide?: "left" | "right" } = {}) {
  const svg = document.querySelector<SVGSVGElement>(".mk-wires");
  if (!svg || !from || !to || prefersReduced()) return;
  const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
  if (!a.width || !b.width) return;
  const ax = opts.fromSide === "right" ? a.right : opts.fromSide === "left" ? a.left : a.left + a.width / 2, ay = a.top + a.height / 2;
  const bx = opts.toSide === "right" ? b.right : opts.toSide === "left" ? b.left : b.left + b.width / 2, by = b.top + b.height / 2;
  const mx = Math.round((ax + bx) / 2);
  const pts = [[ax, ay], [mx, ay], [mx, by], [bx, by]];
  const ns = "http://www.w3.org/2000/svg";
  const g = document.createElementNS(ns, "g");
  g.setAttribute("class", `wire wire-${role}`);
  const p = document.createElementNS(ns, "polyline");
  p.setAttribute("points", pts.map((q) => q.join(",")).join(" "));
  g.appendChild(p);
  const pk: SVGRectElement[] = [];
  for (let k = 0; k < 3; k++) { const r = document.createElementNS(ns, "rect"); r.setAttribute("width", "8"); r.setAttribute("height", "8"); r.setAttribute("x", String(ax - 4)); r.setAttribute("y", String(ay - 4)); g.appendChild(r); pk.push(r); }
  svg.appendChild(g);
  const tl = gsap.timeline({ onComplete: () => g.remove() });
  tl.fromTo(p, { strokeDashoffset: 400 }, { strokeDashoffset: 0, duration: 0.4, ease: "steps(10)" });
  pk.forEach((r, k) => {
    tl.to(r, { keyframes: pts.slice(1).map((q) => ({ attr: { x: q[0] - 4, y: q[1] - 4 }, duration: 0.32 })), ease: "none" }, 0.15 + k * 0.14);
  });
  tl.to(g, { opacity: 0, duration: 0.35, ease: "steps(5)" }, "+=0.35");
}

/** La marée rouge du piège : un masque de Bayer qui s'étend depuis un point, sur tout l'écran, puis se retire. */
export function redFlood(x: number, y: number, hold = 2.6) {
  const el = document.querySelector<HTMLElement>(".mk-flood");
  if (!el) return;
  const reduced = prefersReduced();
  const W = Math.ceil(window.innerWidth / 8), H = Math.ceil(window.innerHeight / 8);
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const g = cv.getContext("2d")!;
  const cx = x / 8, cy = y / 8, maxR = Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy));
  const paint = (p: number) => {
    g.clearRect(0, 0, W, H); g.fillStyle = "#000";
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const d = Math.hypot(i - cx, j - cy) / maxR;
      if (p * 1.25 - d > B4[(j % 4) * 4 + (i % 4)] / 16 * 0.25) g.fillRect(i, j, 1, 1);
    }
    const u = `url(${cv.toDataURL()})`;
    el.style.maskImage = u; el.style.webkitMaskImage = u;
  };
  el.hidden = false;
  if (reduced) { paint(1); window.setTimeout(() => { el.hidden = true; }, hold * 1000); return; }
  const s = { p: 0 };
  gsap.timeline({ onComplete: () => { el.hidden = true; } })
    .to(s, { p: 1, duration: 0.7, ease: "steps(14)", onUpdate: () => paint(s.p) })
    .to(s, { p: 0, duration: 0.9, ease: "steps(14)", onUpdate: () => paint(s.p) }, `+=${hold}`);
  // les colonnes se décalent par paliers de pixels (un glitch en marches, jamais un néon)
  const cols = document.querySelectorAll(".mk-col");
  gsap.timeline({ delay: 0.25 })
    .to(cols, { x: () => (Math.random() < 0.5 ? -1 : 1) * (4 + Math.round(Math.random()) * 4), duration: 0.06, ease: "steps(1)", stagger: 0.03 })
    .to(cols, { x: () => (Math.random() < 0.5 ? -1 : 1) * 8, duration: 0.06, ease: "steps(1)", stagger: 0.03 })
    .to(cols, { x: 4, duration: 0.06, ease: "steps(1)", stagger: 0.02 })
    .to(cols, { x: 0, duration: 0.06, ease: "steps(1)" });
}
