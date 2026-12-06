// Le phoque, contrôleur : place, voyage entre planches, regard, prise, sommeil, expressions, bulle.
// Rendu : SealGL.ts (vrai modèle 3D tramé en deux encres, points vivants). Repli sans WebGL (build-1 : masques tirés du
// vrai rendu tramé, 125 × 106 cellules, design/backups/build-1-seal-masks-before pour les anciens) : les rendus
// 08-trame-deux-encres-gentil.png et -mechant.png convertis en masques d'une cellule par pixel (premier passage).
// Ressorts : chiffres de It looks back (n° 1, analyse § 4 : yeux ω 22 ζ 0,68, tête ω 7,5 ζ 0,82, regard qui dérive
// seul après 1,1 s, clignement toutes les 2,4 à 5,2 s en 180 ms). Prise et sommeil : sebg (n° 6, analyse § 3 : seuil
// 6 px, tenir 250 ms au doigt, d R / (|d| + R), retour elastic.out(1, 0.4) en 0,9 s ; ici sommeil à 8 s, demande de
// l'owner). Petit automate d'états : awake, sleeping, grabbed, evil, plus une expression par planche.
import { useEffect, useRef } from "react";
import gsap from "gsap";
import { state } from "@/lib/store";
import { params } from "@/lib/clock";
import { isNarrow, prefersReduced } from "@/lib/utils";
import { createSealGL, webglAvailable, type Pose, type SealGL } from "@/components/SealGL";
import { water } from "@/components/Water";
import { sfx } from "@/lib/sound";
import { BRAND } from "@/lib/brand";
import { bubbleShown, hushed, typedCount, SYLLABLE_EVERY } from "@/lib/bubble";

const CW = 125;
const CH = 106;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const bayer = (x: number, y: number) => BAYER[(y & 3) * 4 + (x & 3)];

type Masks = { kindSil: Uint8Array; kindLight: Uint8Array; evilSil: Uint8Array; evilLight: Uint8Array };

async function loadMask(src: string) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const c = document.createElement("canvas");
  c.width = CW; c.height = CH;
  const g = c.getContext("2d")!;
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, CW, CH).data;
  const out = new Uint8Array(CW * CH);
  for (let i = 0; i < CW * CH; i++) out[i] = d[i * 4 + 3] > 127 ? 1 : 0;
  return out;
}

let resolveReady: () => void;
export const sealReady = new Promise<void>((r) => (resolveReady = r));

const BUBBLES: Record<string, string> = {
  welcome: "Hi. Copy that line and I'll set you up.",
  trap: "Go on, install it. What could go wrong?",
  repair: "Sorry. That was me with a network. Let me show you what keeps me sealed.",
  seal: "Nostrils shut. Nothing gets in or out.",
  live: "Every call here has a receipt. Click one.",
  proof: "Don't take my word. Check the chain.",
  end: "Keep your keys.",
  demo: "Network unreachable? Oh. Oh no.",
};

// une expression par fonction (owner, tour de retouche) : paupières haute et basse, biais, roulis, tangage
type Face = { lid: number; low: number; tilt: number; roll: number; pitch: number; wide: number };
const FACES: Record<string, Face> = {
  thinking: { lid: 0.2, low: 0.04, tilt: 0.04, roll: 0.02, pitch: 0.04, wide: 0 }, // dix-septième retour : calme, concentré (les yeux se ferment dans sealThink)
  welcome: { lid: 0.06, low: 0.12, tilt: 0, roll: 0.05, pitch: 0, wide: 0 }, // content, sourire des yeux
  trap: { lid: 0.2, low: 0.08, tilt: -0.1, roll: -0.1, pitch: 0.04, wide: 0 }, // malicieux
  evil: { lid: 0.36, low: 0.12, tilt: 0.42, roll: 0, pitch: 0.1, wide: 0 }, // paupières en biais
  demo: { lid: 0.36, low: 0.12, tilt: 0.42, roll: 0, pitch: 0.1, wide: 0 },
  oh: { lid: 0, low: 0, tilt: -0.3, roll: 0.06, pitch: -0.06, wide: 1 }, // « Oh. Oh no. »
  repair: { lid: 0.16, low: 0.06, tilt: -0.26, roll: 0.14, pitch: 0.08, wide: 0 }, // penaud
  seal: { lid: 0.24, low: 0.04, tilt: 0.04, roll: 0, pitch: 0, wide: 0 }, // sérieux
  live: { lid: 0, low: 0, tilt: -0.08, roll: -0.2, pitch: -0.04, wide: 1 }, // curieux
  proof: { lid: 0.2, low: 0.12, tilt: 0, roll: 0.03, pitch: -0.14, wide: 0 }, // fier
  end: { lid: 0.08, low: 0.12, tilt: 0, roll: 0.08, pitch: 0, wide: 0 }, // clin d'œil (voir wink)
  grabbed: { lid: 0.56, low: 0.58, tilt: 0.28, roll: 0, pitch: 0.02, wide: 0 }, // il fronce et plisse
  waking: { lid: 0, low: 0, tilt: -0.1, roll: 0, pitch: -0.05, wide: 1 }, // réveil
  sleeping: { lid: 1, low: 0.3, tilt: -0.05, roll: 0.12, pitch: 0.12, wide: 0 }, // 2026-12-05 : roulis et tangage réduits, l'œil gauche fermé restait sur la truffe
};

let override: { text: string; until: number } | null = null;
export function sealSay(text: string, ms = 3200) {
  override = { text, until: performance.now() + ms };
}
/** Retire une phrase posée par sealSay avant son terme (6/12 : le « Sorry » de la démo restait 3,6 s et débordait sur le
 *  premier pas du schéma, une transition durant ~1 s) ; seulement ces phrases-là, jamais celle d'un autre. */
export function sealHush(...texts: string[]) {
  override = hushed(override, texts);
}
let faceOverride: { face: string; until: number } | null = null;
export function sealFace(face: string, ms = 2000) {
  faceOverride = { face, until: performance.now() + ms };
}
// ----- la réflexion de Sealy (seizième retour : « une vraie animation de réflexion ») -----
// Dix-septième retour : en réflexion, Sealy FERME LES YEUX. Visage calme et concentré, un petit effort (il se
// ramasse et remonte, lentement), trois points de trame qui apparaissent un à un près de sa tête, en boucle ; puis
// les yeux se rouvrent sur la réponse (un court eurêka). Plus de regard de côté ni de « ? ».
const tk = { on: 0, eyeX: 0, eyeY: 0, tilt: 0, lid: 0, squash: 0, whisk: 0, wide: 0 };
const head = { x: 0, top: 0, h: 0 };
let dotsEl: HTMLDivElement | null = null;
function showDots(reduced: boolean) {
  dotsEl?.remove();
  const box = document.createElement("div");
  box.className = `seal-dots${reduced ? " is-still" : ""}`;
  box.setAttribute("aria-hidden", "true");
  box.innerHTML = "<i></i><i></i><i></i>";
  document.body.appendChild(box);
  dotsEl = box;
  placeDots();
}
function placeDots() {
  if (!dotsEl || !head.h) return;
  const s = Math.max(6, Math.round(head.h / 20)); // trois carrés de trame, proportionnés à la tête
  dotsEl.style.setProperty("--d", `${s}px`);
  // retouche 17 bis : une seule place à toutes les tailles, juste à droite de la tête, à hauteur des yeux fermés
  const px = head.x + head.h * 0.46;
  const py = head.top + head.h * 0.2;
  dotsEl.style.transform = `translate3d(${Math.round(px)}px, ${Math.round(py)}px, 0)`;
}
function hideDots() { dotsEl?.remove(); dotsEl = null; }
let thinkLoop: gsap.core.Timeline | null = null;
/** Sealy réfléchit pendant `ms` (ou jusqu'à ce que la promesse donnée se termine : la vraie IA du chat), puis
 *  l'eurêka ; la promesse rendue se résout quand il est prêt à répondre. */
export function sealThink(ms: number | Promise<unknown>): Promise<void> {
  const reduced = prefersReduced();
  thinkLoop?.kill();
  const until = typeof ms === "number" ? new Promise<void>((r) => window.setTimeout(r, ms)) : ms.then(() => {}, () => {});
  sfx.hmm(typeof ms === "number" ? ms / 1000 : 2.4);
  showDots(reduced);
  if (reduced) {
    // une seule pose immobile : yeux fermés, trois points fixes
    Object.assign(tk, { on: 1, eyeX: 0, eyeY: 0.04, tilt: 0, lid: 1, squash: 0.2, whisk: 0, wide: 0 });
    return until.then(() => { tk.on = 0; tk.lid = 0; hideDots(); });
  }
  gsap.to(tk, { on: 1, lid: 1, eyeX: 0, eyeY: 0.04, tilt: 0, whisk: 0.4, duration: 0.22, ease: "power2.out" });
  gsap.to(water, { think: 1, duration: 0.6, ease: "power2.out" });
  // l'effort : il se ramasse (paupières basses serrées, tête un rien baissée), puis relâche, en boucle lente
  thinkLoop = gsap.timeline({ repeat: -1, delay: 0.22 })
    .to(tk, { squash: 0.5, tilt: 0.03, duration: 0.45, ease: "sine.inOut" }, 0)
    .to(tk, { squash: 0.15, tilt: 0, duration: 0.55, ease: "sine.inOut" }, 0.55)
    .to({}, { duration: 0.1 }, 1.1);
  return new Promise((res) => void until.then(() => {
    thinkLoop?.kill(); thinkLoop = null;
    hideDots();
    // l'eurêka, court et petit : les yeux se rouvrent, un léger rebond, un carillon
    sfx.chime();
    gsap.timeline({ onComplete: res })
      .to(tk, { eyeY: 0, lid: 0, squash: 0, tilt: 0, wide: 0.5, duration: 0.14, ease: "power3.out" }, 0)
      .add(() => motion.hop(), 0)
      .to(water, { think: 0, duration: 0.5, ease: "power2.in" }, 0.1)
      .to(tk, { wide: 0, duration: 0.3, ease: "power2.inOut" }, 0.25)
      .to(tk, { on: 0, whisk: 0, duration: 0.3, ease: "power2.inOut" }, 0.35);
  }));
}

export const motion = { hop: () => {}, look: (_x: number, _y: number) => {}, scatter: (_amount = 0.5) => {} };

function hexToRgb(s: string): [number, number, number] {
  const m = s.trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) {
    const r = s.match(/\d+(\.\d+)?/g);
    return r ? [+r[0], +r[1], +r[2]] : [0, 0, 0];
  }
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// « z » du sommeil, dessiné en points de trame (5 x 5 cellules)
const ZED = ["11111", "00010", "00100", "01000", "11111"];

export function Seal() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const glCanvas = useRef<HTMLCanvasElement>(null);
  const zCanvas = useRef<HTMLCanvasElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const bubbleText = useRef<HTMLSpanElement>(null);
  const hit = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const cv2 = canvas.current!, cvg = glCanvas.current!, zc = zCanvas.current!;
    const bb = bubble.current!, bt = bubbleText.current!, hb = hit.current!;
    const g = cv2.getContext("2d")!;
    cv2.width = CW; cv2.height = CH;
    const img = g.createImageData(CW, CH);
    const zg = zc.getContext("2d")!;
    let masks: Masks | null = null;
    let gl: SealGL | null = null;
    let cv: HTMLCanvasElement = cvg;
    let alive = true;

    const v = {
      anchor: state.active,
      print: 0, sink: 0, bob: 0, scatter: 0,
      grabX: 0, grabY: 0,
      lookX: 0, lookY: 0, lookVX: 0, lookVY: 0, targetLX: 0, targetLY: 0,
      yaw: 0, pitch: 0, yawV: 0, pitchV: 0, eyeX: 0, eyeY: 0, eyeXV: 0, eyeYV: 0,
      tYaw: 0, tPitch: 0, tEyeX: 0, tEyeY: 0,
      lastX: 0, lastY: 0,
      lastMouse: performance.now(),
      lastInput: performance.now(),
      sleeping: params.get("sleep") === "1",
      wokeAt: 0,
      grabbing: false,
      blink: 0, nextBlink: performance.now() + 2400,
      zt: 0,
      rise: 1, // émergence d'arrivée : 1 sous l'eau, 0 surfacé
      dive: 0, lastDive: 0, lastWake: 0, lastRing: 0,
      sx: -1, sy: -1, sh: 0, // position lissée (nage)
    };
    const face: Face = { ...FACES.welcome };
    (window as unknown as { __seal: unknown }).__seal = v; // lecture seule, pour les regards automatisés

    // l'arrivée : Sealy émerge de l'eau (rides concentriques, points de trame qui se rassemblent, remontée), à la
    // manière du chargeur d'Oryzo qui raconte déjà la marque (analyse § 1)
    const arrive = () => {
      const t = params.get("t");
      v.print = 1;
      if (t !== null) { v.rise = Math.min(1, Math.max(0, 1 - (parseFloat(t) - 500) / 1700)); resolveReady(); return; }
      if (prefersReduced()) { v.rise = 0; resolveReady(); return; }
      document.documentElement.dataset.arrive = "1";
      const ring = (d: number, amp: number) => gsap.delayedCall(d, () => { if (v.sx > 0) water.ripple(v.sx, v.sy + v.sh * 0.18, amp); });
      ring(0.1, 1); ring(0.45, 0.9); ring(0.8, 0.8); ring(1.6, 1);
      gsap.fromTo(v, { rise: 1 }, { rise: 0, duration: 1.7, delay: 0.35, ease: "power2.out", onComplete: () => { delete document.documentElement.dataset.arrive; resolveReady(); } });
    };
    const useMasks = () => {
      cv = cv2;
      cvg.style.display = "none";
      cv2.style.display = "block";
      Promise.all(["kind-sil", "kind-light", "evil-sil", "evil-light"].map((n) => loadMask(`/seal/seal-${n}.png`))).then(([a, b, c, d]) => {
        masks = { kindSil: a, kindLight: b, evilSil: c, evilLight: d };
        arrive();
      });
    };
    cv2.style.display = "none";
    if (webglAvailable() && params.get("gl") !== "0") {
      createSealGL(cvg).then((x) => { if (!alive) { x.dispose(); return; } gl = x; document.documentElement.dataset.sealgl = "1"; arrive(); }).catch(() => useMasks());
    } else useMasks();

    // ----- nage : les chapitres ([data-chapter]) portent chacun une place (.seal-spot), une expression et une bulle.
    // Sur ordinateur la place vit dans une scène collante : Sealy reste fixe pendant le chapitre et nage au passage
    // suivant (trajectoire ondulée, tête qui plonge puis ressort, sillage) ; au téléphone, la place est dans le flux.
    const stuckCache = new Map<HTMLElement, boolean>();
    let cacheW = 0;
    const spotOf = (ch: HTMLElement) => {
      const spot = ch.querySelector<HTMLElement>(":scope .seal-spot");
      if (!spot) return null;
      const r = spot.getBoundingClientRect();
      const stage = spot.closest<HTMLElement>(".stage");
      if (cacheW !== window.innerWidth) { stuckCache.clear(); cacheW = window.innerWidth; }
      let stuck = stuckCache.get(ch);
      if (stuck === undefined && stage) { stuck = getComputedStyle(stage).position === "sticky"; stuckCache.set(ch, stuck); }
      if (stuck && stage) {
        const sr = stage.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top - sr.top + r.height / 2, h: r.height, el: spot };
      }
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height, el: spot };
    };
    const where = () => {
      if (state.demoOpen) {
        const d = document.querySelector<HTMLElement>('[data-seal="demo"]');
        if (d) { const r = d.getBoundingClientRect(); return { a: { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height, el: d }, b: null, s: 0, chA: d, chB: null as HTMLElement | null }; }
      }
      const chs = Array.from(document.querySelectorAll<HTMLElement>("[data-chapter]"));
      const mid = window.innerHeight * 0.5, zone = window.innerHeight * 0.42;
      for (let i = 0; i < chs.length - 1; i++) {
        const B = chs[i].getBoundingClientRect().bottom;
        if (mid > B - zone && mid < B + zone) {
          const a = spotOf(chs[i]), b = spotOf(chs[i + 1]);
          if (a && b) return { a, b, s: (mid - (B - zone)) / (2 * zone), chA: chs[i], chB: chs[i + 1] };
        }
      }
      let cur = chs[0];
      for (const c of chs) { const r = c.getBoundingClientRect(); if (r.top <= mid) cur = c; }
      const a = cur ? spotOf(cur) : null;
      return a ? { a, b: null, s: 0, chA: cur, chB: null } : null;
    };

    // ----- entrées : regard, sommeil -----
    const forcedSleep = params.get("sleep") === "1"; // ?sleep=1 fige le sommeil pour les captures
    const wake = () => {
      v.lastInput = performance.now();
      if (!v.sleeping || forcedSleep) return;
      v.sleeping = false;
      v.wokeAt = performance.now();
      v.nextBlink = performance.now() + 250;
      if (!prefersReduced()) gsap.fromTo(v, { scatter: 0.28 }, { scatter: 0, duration: 0.7, ease: "power3.out" });
    };
    const onMove = (e: PointerEvent | { clientX: number; clientY: number }) => {
      v.lastMouse = performance.now();
      const r = cv.getBoundingClientRect();
      const cx = r.left + r.width * 0.5, cy = r.top + r.height * 0.42;
      const nx = gsap.utils.clamp(-1, 1, (e.clientX - cx) / (window.innerWidth * 0.5));
      const ny = gsap.utils.clamp(-1, 1, (e.clientY - cy) / (window.innerHeight * 0.5));
      v.targetLX = nx * 6; v.targetLY = ny * 4;
      v.tYaw = nx * 0.5; v.tPitch = ny * 0.26;
      v.tEyeX = nx * 0.42; v.tEyeY = ny * 0.32;
    };
    const onAny = () => wake();
    const onPointer = (e: PointerEvent) => { wake(); onMove(e); };
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerdown", onPointer, { passive: true });
    window.addEventListener("keydown", onAny);
    window.addEventListener("wheel", onAny, { passive: true });
    window.addEventListener("scroll", onAny, { passive: true });
    window.addEventListener("touchstart", onAny, { passive: true });
    motion.look = (x, y) => { wake(); onMove({ clientX: x, clientY: y }); };
    motion.scatter = (amount = 0.5) => { if (!prefersReduced()) gsap.fromTo(v, { scatter: amount }, { scatter: 0, duration: 1, ease: "power3.out" }); };

    // ----- attraper -----
    let down: { x: number; y: number; id: number; grabbing: boolean; hold?: number } | null = null;
    const startGrab = () => {
      v.grabbing = true;
      if (!prefersReduced()) gsap.timeline().to(v, { scatter: 0.42, duration: 0.14, ease: "power2.out" }).to(v, { scatter: 0.1, duration: 0.5, ease: "power2.out" });
    };
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY, id: e.pointerId, grabbing: false };
      const target = e.currentTarget as HTMLElement;
      if (e.pointerType === "touch") down.hold = window.setTimeout(() => { if (down) { down.grabbing = true; startGrab(); target.setPointerCapture(down.id); } }, 250);
      else target.setPointerCapture(e.pointerId);
    };
    const onDrag = (e: PointerEvent) => {
      if (!down) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (!down.grabbing && e.pointerType !== "touch" && Math.hypot(dx, dy) > 6) { down.grabbing = true; startGrab(); }
      if (!down.grabbing) { if (e.pointerType === "touch" && Math.hypot(dx, dy) > 8) { clearTimeout(down.hold); down = null; } return; }
      gsap.killTweensOf(v, "grabX,grabY");
      document.documentElement.dataset.grabbing = "1";
      const rad = cv.getBoundingClientRect().height * 0.5;
      const R = rad * 1.2, Ru = rad * 0.4;
      v.grabX = (dx * R) / (Math.abs(dx) + R);
      const Ry = dy < 0 ? Ru : R;
      v.grabY = (dy * Ry) / (Math.abs(dy) + Ry);
    };
    const onUp = () => {
      if (!down) return;
      clearTimeout(down.hold);
      const was = down.grabbing;
      down = null;
      v.grabbing = false;
      delete document.documentElement.dataset.grabbing;
      if (!was) return;
      const r = cv.getBoundingClientRect();
      gsap.to(v, { grabX: 0, grabY: 0, duration: 0.9, ease: "elastic.out(1, 0.4)" });
      gsap.to(v, { scatter: 0, duration: 1.1, ease: "power3.out" });
      // relâché, il retombe dans l'eau : anneaux et éclaboussures
      water.ripple(r.left + r.width / 2, r.top + r.height * 0.72, 1.2, false, r.height * 0.3);
      for (let i = 0; i < 5; i++) water.foam(r.left + r.width * (0.15 + Math.random() * 0.7), r.top + r.height * (0.68 + Math.random() * 0.1), 14 + Math.random() * 18, 1);
    };
    for (const c of [cv2, cvg]) {
      c.addEventListener("pointerdown", onDown);
      c.addEventListener("pointermove", onDrag);
      c.addEventListener("pointerup", onUp);
      c.addEventListener("pointercancel", onUp);
    }

    // ----- clavier : Entrée le fait saluer, les flèches le poussent -----
    motion.hop = () => {
      wake();
      gsap.timeline().to(v, { grabY: -18, duration: 0.18, ease: "power2.out" }).to(v, { grabY: 0, duration: 0.9, ease: "elastic.out(1, 0.4)" });
    };
    const onKey = (e: KeyboardEvent) => {
      const push: Record<string, [number, number]> = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] };
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); motion.hop(); sealSay("Hi again."); }
      else if (push[e.key]) {
        e.preventDefault();
        const [x, y] = push[e.key];
        gsap.timeline().set(v, { grabX: x, grabY: y }).to(v, { grabX: 0, grabY: 0, duration: 0.9, ease: "elastic.out(1, 0.4)" });
      }
    };
    hb.addEventListener("keydown", onKey);

    // ----- une image -----
    let lastBubble = "";
    // la bulle s'écrit lettre par lettre (douzième retour) : 90 caractères par seconde depuis le 6/12 (36 avant : trop
    // lent pour les testeurs), une syllabe de babil toutes les quatre lettres (src/lib/bubble.ts) ; un clic, une touche
    // ou un geste termine l'écriture d'un coup ; le texte complet est lu par les lecteurs d'écran (aria-live poli) ; la
    // place de la bulle est réservée dès le début (le reste en invisible)
    const typed = bb.querySelector<HTMLElement>(".b-typed")!, rest = bb.querySelector<HTMLElement>(".b-rest")!;
    const tw = { text: "", start: 0, n: -1, finish: false };
    const finishTyping = () => { if (tw.n >= 0 && tw.n < tw.text.length) tw.finish = true; };
    window.addEventListener("pointerdown", finishTyping, { passive: true });
    window.addEventListener("keydown", finishTyping);
    window.addEventListener("wheel", finishTyping, { passive: true });
    let lastKey = "";
    let lastPose = "";
    const rgbCache = new Map<string, [number, number, number]>();
    const rgb = (s: string) => { let c = rgbCache.get(s); if (!c) { c = hexToRgb(s); rgbCache.set(s, c); } return c; };
    const rootStyle = getComputedStyle(document.documentElement);
    const forcedFace = params.get("face");
    const t0 = performance.now();

    const spring = (p: number, vel: number, target: number, k: number, z: number, s: number) => {
      vel += (-k * k * (p - target) - 2 * z * k * vel) * s;
      vel = Math.max(-40, Math.min(40, vel));
      return [p + vel * s, vel];
    };

    const frame = (time: number, dt: number) => {
      if (!gl && !masks) return;
      const wh = where();
      if (!wh) return;
      const now = performance.now();
      const ease = (u: number) => u * u * (3 - 2 * u);
      const sw = Math.min(1, Math.max(0, wh.s));
      const B = wh.b ?? wh.a;
      // nage : position mêlée, vague perpendiculaire, plongeon au milieu du passage
      const e = ease(sw);
      const swimX = wh.a.x + (B.x - wh.a.x) * e;
      const swimH = wh.a.h + (B.h - wh.a.h) * e;
      const arc = Math.sin(sw * Math.PI);
      const swimY = wh.a.y + (B.y - wh.a.y) * e + Math.sin(sw * Math.PI * 3) * swimH * 0.12 * arc;
      const anchorName = (sw < 0.5 ? wh.chA : wh.chB ?? wh.chA)?.dataset.chapter ?? wh.chA?.dataset.seal ?? "welcome";
      const anchorEl = sw < 0.5 ? wh.a.el : B.el;
      v.anchor = anchorName;
      // au téléphone, une place hors de l'écran : il nage sous la surface
      const off = swimY < -swimH * 0.2 || swimY > window.innerHeight + swimH * 0.2;
      const diveTarget = Math.max(v.rise, Math.pow(arc, 0.6), off ? 1 : 0);
      v.dive += (diveTarget - v.dive) * (prefersReduced() ? 1 : 1 - Math.exp(-dt / 90));
      if (v.sx < 0) { v.sx = swimX; v.sy = swimY; v.sh = swimH; }
      const kk = prefersReduced() ? 1 : 1 - Math.exp(-dt / 140);
      v.sx += (swimX - v.sx) * kk; v.sy += (swimY - v.sy) * kk; v.sh += (swimH - v.sh) * kk;
      v.scatter = Math.max(v.scatter * 0.92, v.dive * 0.22);
      // au téléphone, la place garde le bas pour la bulle : la tête occupe les 70 % du haut
      // retouche 17 ter : une place peut demander toute sa hauteur (Market au téléphone : pas de bulle sous la tête)
      const fullH = (anchorEl as HTMLElement | undefined)?.dataset?.sealFull === "1";
      const hh = isNarrow() && !fullH ? v.sh * 0.76 : v.sh;
      const top_ = v.sy - v.sh / 2;
      const ar = { left: v.sx - hh * 0.6, width: hh * 1.2, top: top_, bottom: top_ + hh, height: hh };
      const anchor = anchorEl;
      const evil = state.mood === "evil";
      const reduced = prefersReduced();
      const s = Math.min(dt / 1000, 0.05);

      // filet : une impression interrompue (deux plongeons qui se croisent à la fermeture de la démo) se termine
      // automate : sommeil après 8 s sans rien (owner), jamais pendant la démo ni la prise
      if (!v.sleeping && !state.demoOpen && !v.grabbing && params.get("sleep") !== "0" && now - v.lastInput > 8000) v.sleeping = true;
      if (state.demoOpen && v.sleeping) v.sleeping = false;
      if (faceOverride && faceOverride.until < now) faceOverride = null;
      const chFace = (sw < 0.5 ? wh.chA : wh.chB ?? wh.chA)?.dataset.face ?? v.anchor;
      const mode = forcedFace ?? (v.grabbing ? "grabbed" : v.sleeping ? "sleeping" : faceOverride?.face ?? (evil ? "evil" : now - v.wokeAt < 1200 ? "waking" : chFace));
      const target = FACES[mode] ?? FACES.welcome;
      const kf = 1 - Math.exp(-dt / (mode === "sleeping" ? 520 : 110));
      (Object.keys(face) as (keyof Face)[]).forEach((k) => { face[k] += (target[k] - face[k]) * (reduced ? 1 : kf); });

      // regard : yeux d'abord (ω 22), tête ensuite (ω 7,5) ; dérive seule après 1,1 s ; tête baissée en dormant
      const idle = now - v.lastMouse > 1100;
      const driftX = Math.sin(time * 0.45 * Math.PI * 2), driftY = Math.sin(time * 0.27 * Math.PI * 2);
      // en réflexion, les yeux montent sur le côté et la tête se tourne un peu, quoi que fasse le curseur
      // seizième retour : la réflexion est une animation (sealThink) qui prend la main sur le regard et la tête
      const think = tk.on > 0.01;
      const tko = tk.on;
      // la tête tourne peu en réflexion : les yeux, dessinés à plat, restent nets à chaque image
      const tY = (v.sleeping ? 0 : idle ? driftX * 0.1 : v.tYaw) * (1 - tko) + tk.eyeX * 0.25 * tko;
      const tP = (v.sleeping ? 0 : idle ? driftY * 0.05 : v.tPitch) * (1 - tko) + (-0.05 + tk.eyeY * 0.1) * tko;
      const tEX = (v.sleeping ? 0 : idle ? driftX * 0.12 : v.tEyeX) * (1 - tko) + tk.eyeX * tko;
      const tEY = (v.sleeping ? 0 : idle ? driftY * 0.08 : v.tEyeY) * (1 - tko) + tk.eyeY * tko;
      if (reduced) {
        // par paliers, sans suivi continu
        v.yaw = Math.round(tY / 0.15) * 0.15; v.pitch = Math.round(tP / 0.1) * 0.1; v.eyeX = Math.round(tEX / 0.15) * 0.15; v.eyeY = Math.round(tEY / 0.12) * 0.12;
      } else {
        [v.yaw, v.yawV] = spring(v.yaw, v.yawV, tY, 7.5, 0.82, s);
        [v.pitch, v.pitchV] = spring(v.pitch, v.pitchV, tP, 7.5, 0.82, s);
        [v.eyeX, v.eyeXV] = spring(v.eyeX, v.eyeXV, tEX, 22, 0.68, s);
        [v.eyeY, v.eyeYV] = spring(v.eyeY, v.eyeYV, tEY, 22, 0.68, s);
      }
      const k = 7.5, z = 0.82;
      const tx = idle || v.sleeping ? driftX * 2 : v.targetLX;
      const ty = idle || v.sleeping ? driftY * 1.5 : v.targetLY;
      v.lookVX += (-k * k * (v.lookX - tx) - 2 * z * k * v.lookVX) * s;
      v.lookVY += (-k * k * (v.lookY - ty) - 2 * z * k * v.lookVY) * s;
      v.lookX += v.lookVX * s; v.lookY += v.lookVY * s;

      // clignement, et clin d'œil à la fin
      if (!v.sleeping && !reduced && now > v.nextBlink) { v.blink = 1; v.nextBlink = now + (think ? 4200 : 2400) + Math.random() * 2800; } // il cligne plus lentement en réfléchissant
      const blinkVal = v.blink > 0 ? Math.sin((1 - v.blink) * Math.PI) : 0;
      if (v.blink > 0) v.blink = Math.max(0, v.blink - dt / 180);
      const wink = mode === "end" && !reduced ? Math.max(0, Math.sin(((now - t0) / 3600) * Math.PI * 2) ** 24) : 0;
      const wide = face.wide * 0.12 + tk.wide * 0.3;

      const pose: Pose = {
        yaw: v.yaw, pitch: v.pitch + face.pitch, roll: face.roll + (v.grabX / 600) + tk.tilt * tko,
        eyeX: v.eyeX, eyeY: v.eyeY,
        lidL: Math.min(1, Math.max(face.lid - wide, blinkVal, wink, tk.lid * tko)), lidR: Math.min(1, Math.max(face.lid - wide, blinkVal, tk.lid * tko)),
        lowL: face.low + tk.squash * 0.25 * tko, lowR: face.low + tk.squash * 0.25 * tko,
        tilt: face.tilt,
        happy: 0, // les yeux restent des disques pleins à tous les chapitres (le « ^ » se lisait mal en grand)
        whisker: Math.sin(time * 2.3) * 0.014 + Math.sin(time * 9) * 0.025 * Math.min(1, Math.abs(v.yawV) * 0.6) + Math.sin(time * 31) * 0.03 * tk.whisk * tko, // elles frémissent, plus vite quand il réfléchit
      };

      // taille : une cellule de 2 px (3 px sur grand écran), plus fine qu'au premier passage ; 4 px au piège
      const glMode = !!gl;
      let cell: number, cols: number, rows: number;
      if (glMode) {
        // retouche 17 ter : une petite tête (Market au téléphone) passe en cellules de 2 px, sinon le visage fond dans la trame
        const base = ar.height > 430 ? 4 : ar.height < 170 && (anchorEl as HTMLElement | undefined)?.dataset?.sealFine === "1" ? 2 : 3; // une cellule plus grosse que le grain de l'eau : Sealy s'en détache
        cell = base; // même grain au piège : les yeux restent lisibles
        rows = Math.max(40, Math.round(ar.height / cell));
        cols = Math.round(rows * (CW / CH));
      } else {
        const cellBase = Math.max(2, Math.round(ar.height / CH - 0.3));
        cell = evil && cellBase >= 3 ? cellBase + 1 : cellBase;
        cols = CW; rows = CH;
      }
      const w = cols * cell, h = rows * cell;

      const float = reduced ? 0 : Math.sin(time * Math.PI) * 4;
      const sleepDip = v.sleeping ? h * 0.04 : 0;
      let x = ar.left + (ar.width - w) / 2 + v.lookX + v.grabX;
      let y = ar.bottom - h + float + v.bob + v.lookY + v.grabY + v.dive * h * 0.22 + sleepDip + (reduced ? 0 : Math.sin(time * 11) * 1.4 * tk.on); // il marmonne
      x = Math.round(x / cell) * cell;
      y = Math.round(y / cell) * cell;
      cv.style.width = `${w}px`; cv.style.height = `${h}px`;
      cv.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      const sp = Math.hypot(x - v.lastX, y - v.lastY) / Math.max(s, 0.001);
      state.sealSpeed = state.sealSpeed * 0.9 + sp * 0.1;
      state.sealX = x + w / 2;
      state.sealY = y + h * 0.42;
      head.x = x + w / 2; head.top = y + h * 0.08; head.h = h;
      if (dotsEl) placeDots();
      state.sealR = h * 0.5;
      v.lastX = x; v.lastY = y;

      // l'eau : sous la ligne (le menton au repos), la trame se remplit d'encre ; en plongée la ligne remonte et
      // couvre la tête entière, les points se dispersent
      const water_ = y + h * (0.84 - (v.rise > 0.01 ? 1.1 : 0.42) * v.dive); // en nage, les yeux restent hors de l'eau
      const depth = 0.22 * h;
      const light = rgb(evil ? rootStyle.getPropertyValue("--c-evil-ink") : rootStyle.getPropertyValue("--c-cream"));
      const dark = rgb(evil ? rootStyle.getPropertyValue("--c-evil-ground") : rootStyle.getPropertyValue("--c-ink"));
            // l'eau de pixels : sillage quand il nage, rides en cercles quand il refait surface, pas de carrés sous sa tête
      water.ok && water.setSeal(x + w / 2, y + h * 0.42, v.dive > 0.6 ? 0 : h * 0.3);
      const tnow = now / 1000;
      if (water.ok && v.dive > 0.15 && v.dive < 0.97 && tnow - v.lastWake > 0.16 && Math.abs(swimY - v.sy) + Math.abs(swimX - v.sx) > 2) { v.lastWake = tnow; water.ripple(x + w / 2, y + h * 0.62, 0.45); }
      // à la ligne de flottaison autour du cou : des anneaux en permanence, plus forts quand il bouge ou se pose
      const neckX = x + w / 2, neckY = water_ - h * 0.06, neckR = h * 0.3; // sur sa ligne de flottaison, en nage comme posé
      const moving = Math.min(1, state.sealSpeed / 400);
      // onzième tour : les anneaux du cou sont dessinés à sa position de l'instant (ils le suivent), plus de rides posées
      if (water.ok) water.setNeck(neckX, neckY, neckR, 0.95 + moving * 0.3);
      if (water.ok && v.lastDive > 0.55 && v.dive <= 0.55) {
        water.ripple(neckX, neckY, 1.1, false, neckR); gsap.delayedCall(0.3, () => water.ripple(neckX, neckY, 0.9, false, neckR));
        for (let i = 0; i < 4; i++) water.foam(neckX + (Math.random() - 0.5) * w * 0.9, neckY + (Math.random() - 0.3) * h * 0.12, 14 + Math.random() * 16, 1); // éclaboussures
      }
      v.lastDive = v.dive;
      if (gl) {
        const pk = `${pose.yaw.toFixed(4)}|${pose.pitch.toFixed(4)}|${pose.roll.toFixed(4)}|${pose.eyeX.toFixed(4)}|${pose.eyeY.toFixed(4)}|${pose.lidL.toFixed(3)}|${pose.lidR.toFixed(3)}|${pose.lowL.toFixed(3)}|${pose.tilt.toFixed(3)}|${pose.whisker.toFixed(3)}|${evil}`;
        const changed = pk !== lastPose;
        lastPose = pk;
        const onScreen = y < window.innerHeight && y + h > 0;
        if (onScreen) {
          gl.render(pose, {
            cols, rows, light, dark,
            waterRow: (water_ - y) / cell, depthRows: depth / cell,
            print: v.print, scatter: v.scatter, time: reduced ? 0 : (now - t0) / 1000, evil, still: reduced,
          }, changed);
        }
      } else if (masks) {
        const key = `${x}|${y}|${cell}|${Math.round(water_)}|${light}|${dark}|${evil}|${v.print.toFixed(3)}`;
        if (key !== lastKey) {
          lastKey = key;
          const sil = evil ? masks.evilSil : masks.kindSil;
          const data = img.data;
          for (let cy = 0; cy < CH; cy++) {
            const sy = y + (cy + 0.5) * cell;
            const d = Math.min(1, Math.max(0, (sy - water_) / depth));
            for (let cx = 0; cx < CW; cx++) {
              const i = cy * CW + cx, o = i * 4;
              const b = bayer(cx, cy);
              if (!sil[i] || cy / CH > v.print + (b - 0.5) * 0.12) { data[o + 3] = 0; continue; }
              let isDark = evil ? !masks.evilLight[i] : !masks.kindLight[i];
              if (!isDark && b < d) isDark = true;
              const c = isDark ? dark : light;
              data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = 255;
            }
          }
          g.putImageData(img, 0, 0);
        }
      }

      // les « z » du sommeil, en points de trame, qui montent et se dissolvent
      const zCell = Math.max(2, cell); // dix-septième retour : des « z » deux fois plus petits
      if (v.sleeping) {
        v.zt += dt / 1000;
        // retouche 17 ter : au téléphone, la colonne de « z » reste à côté de la tête (elle montait dans le texte du fil)
        const zNarrow = isNarrow();
        const zw = 9 * zCell * 2, zh = (zNarrow ? 16 : 30) * zCell;
        if (zc.width !== zw / zCell || zc.height !== zh / zCell) { zc.width = zw / zCell; zc.height = zh / zCell; }
        zc.style.width = `${zw}px`; zc.style.height = `${zh}px`;
        zc.style.transform = `translate3d(${Math.round(x + w * (zNarrow ? 0.7 : 0.66))}px, ${Math.round(y + h * (zNarrow ? 0.34 : 0.18) - zh)}px, 0)`;
        zc.style.display = "block";
        zg.clearRect(0, 0, zc.width, zc.height);
        zg.fillStyle = `rgb(${light.join(",")})`; // sur l'eau, les « z » sont en papier
        for (let n = 0; n < 3; n++) {
          const p = ((v.zt / 2.4 + n / 3) % 1);
          const ox = Math.round(1 + n * 4 + Math.sin(p * 6.28) * 1.5);
          const oy = Math.round(zc.height - 6 - p * (zc.height - 8));
          // retouche 17 bis : des pixels pleins (la trame cassait le « z » en damier), qui s'effacent en montant
          zg.globalAlpha = Math.max(0, Math.min(1, (1 - p) * 1.6));
          for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) {
            if (ZED[r][c] !== "1") continue;
            zg.fillRect(ox + c, oy + r, 1, 1);
          }
        }
        zg.globalAlpha = 1;
      } else if (zc.style.display !== "none") { zc.style.display = "none"; v.zt = 0; }

      // bouton clavier posé sur la tête
      hb.style.transform = `translate3d(${x + w * 0.2}px, ${y + h * 0.1}px, 0)`;
      hb.style.width = `${w * 0.6}px`; hb.style.height = `${h * 0.6}px`;

      // bulle : elle reste pendant le sommeil (6/12 : la cacher coupait la lecture), jusqu'à ce que la suivante la remplace
      if (override && override.until < now) override = null;
      const chEl = sw < 0.5 ? wh.chA : wh.chB ?? wh.chA;
      const text = override?.text ?? chEl?.dataset.say ?? BUBBLES[v.anchor] ?? "";
      if (text !== lastBubble) {
        bt.textContent = text; lastBubble = text; bb.classList.remove("pop"); void bb.offsetWidth; bb.classList.add("pop");
        tw.text = text; tw.start = now; tw.n = -1; tw.finish = reduced;
      }
      const show = bubbleShown({ dive: v.dive, text, sleeping: v.sleeping });
      if (!show) tw.start = now; // l'écriture commence quand la bulle paraît
      const n = typedCount(now - tw.start, tw.text.length, tw.finish);
      if (n !== tw.n) {
        if (!tw.finish && n > 0 && Math.floor(n / SYLLABLE_EVERY) !== Math.floor(Math.max(0, tw.n) / SYLLABLE_EVERY)) {
          const pair = tw.text.slice(Math.max(0, n - 2), n);
          if (/[a-z0-9]/i.test(pair)) sfx.syllable(pair, evil);
        }
        tw.n = n;
        typed.textContent = tw.text.slice(0, n);
        rest.textContent = tw.text.slice(n);
      }
      bb.dataset.show = show ? "1" : "0";
      const bw = bb.offsetWidth, bh = bb.offsetHeight;
      const narrow = isNarrow();
      const m = narrow ? 16 : 40;
      const bmode = (narrow && anchor.dataset.bubbleNarrow) || anchor.dataset.bubble; // au téléphone, une place peut choisir autrement
      const up = bmode === "up" && !narrow;
      const above = bmode === "top";
      let bx = up ? x + w * 0.86 : narrow ? x + w * 0.3 : x + w * 0.6;
      let by = up ? y + h * 0.12 : narrow ? y + h * 1.02 : y + h * 0.74;
      if (above && !narrow) { bx = x + w * 0.12; by = y - bh - 14; } // au-dessus de la tête, loin du schéma
      if (above && narrow) { bx = x + w * 0.92; by = y + h * 0.12; } // au téléphone, à droite de la tête, sous le schéma
      // 6/12 : au téléphone, une place peut garder libre le bas de l'écran (les flèches des schémas, data-bubble-floor en px)
      const floor = narrow ? Number(anchor.dataset.bubbleFloor || 0) : 0;
      // au téléphone, dans l'enclave de la console : la bulle se pose au pied de l'écran, sous la plaque du schéma
      if (bmode === "foot" && narrow) { bx = m; by = window.innerHeight - bh - Math.max(20, floor); }
      const leftOf = bmode === "left" && !narrow;
      if (leftOf) { bx = x + w * 0.12 - bw - 16; by = y + h * 0.2; } // à gauche de la tête, loin des yeux
      bx = Math.min(Math.max(bx, m), window.innerWidth - m - bw);
      by = Math.min(by, window.innerHeight - bh - Math.max(12, floor));
      // jamais sous la navigation : la bulle reste lisible entière (build-1)
      by = Math.max(by, (parseFloat(rootStyle.getPropertyValue("--nav-h")) || 60) + 6);
      bb.style.translate = `${Math.round(bx)}px ${Math.round(by)}px`;
      bb.dataset.side = leftOf ? "right" : up || (above && narrow) ? "left" : above ? "below" : "top";
      bb.style.setProperty("--tail-x", `${Math.max(16, Math.min(bw - 28, x + w * 0.55 - bx))}px`);
      bb.style.setProperty("--tail-y", `${Math.max(12, Math.min(bh - 24, y + h * 0.5 - by))}px`);
      document.documentElement.dataset.sealMode = mode;
    };
    let lastT = performance.now();
    const tick = (time: number) => { const n = performance.now(); frame(time, n - lastT); lastT = n; };
    gsap.ticker.add(tick);

    return () => {
      alive = false;
      gsap.ticker.remove(tick);
      gl?.dispose();
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onAny);
      window.removeEventListener("wheel", onAny);
      window.removeEventListener("scroll", onAny);
      window.removeEventListener("touchstart", onAny);
      window.removeEventListener("pointerdown", finishTyping);
      window.removeEventListener("keydown", finishTyping);
      window.removeEventListener("wheel", finishTyping);
    };
  }, []);

  return (
    <div className="seal-layer">
      <canvas ref={glCanvas} className="seal-canvas" data-seal-hit aria-hidden="true" />
      <canvas ref={canvas} className="seal-canvas" data-seal-hit aria-hidden="true" />
      <canvas ref={zCanvas} className="seal-z" aria-hidden="true" />
      <button ref={hit} className="seal-hit" data-seal-hit aria-label={`${BRAND.displayName} mascot, press Enter to wave`} onClick={() => { motion.hop(); }} />
      <div ref={bubble} className="bubble" data-show="0">
        <span className="b-typed" aria-hidden="true" /><span className="b-rest" aria-hidden="true" />
        <span ref={bubbleText} className="sr-only" aria-live="polite" />
      </div>
    </div>
  );
}
