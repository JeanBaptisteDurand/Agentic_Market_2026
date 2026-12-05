// Le son du site (douzième retour de l'owner : « du son sur les boutons, et la mascotte qui parle en yaourt »).
// Tout est synthétisé en Web Audio, sans fichier ni échantillon : de petits bips d'interaction et le babil de Sealy,
// une syllabe par paire de lettres (oscillateur triangle sur une fondamentale ronde, deux filtres de formant choisis
// par la voyelle, enveloppe courte, hauteur qui varie un peu) ; en méchant, plus grave et grinçant (dent de scie,
// formants serrés, léger vibrato). Le contexte audio ne démarre qu'au premier geste du visiteur (règle des
// navigateurs) ; le son est actif par défaut après ce geste, coupé par défaut en mouvement réduit, mémorisé dans
// localStorage (try/catch) ; jamais de son au chargement ; volume modéré.
import { prefersReduced } from "@/lib/utils";
import { BRAND } from "@/lib/brand";

const KEY = `${BRAND.name}-sound`;
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let on = (() => {
  try { const v = localStorage.getItem(KEY); if (v === "on") return true; if (v === "off") return false; } catch { /* stockage indisponible */ }
  return !prefersReduced();
})();
let armed = false; // un premier geste a eu lieu
const subs = new Set<(on: boolean) => void>();

function ensure() {
  if (!armed || !on) return null;
  if (!ctx) {
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.22;
      const comp = ctx.createDynamicsCompressor();
      master.connect(comp).connect(ctx.destination);
    } catch { return null; }
  }
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

function arm() {
  if (armed) return;
  armed = true;
  ensure();
}
for (const ev of ["pointerdown", "keydown", "touchstart", "wheel"] as const) window.addEventListener(ev, arm, { passive: true, once: false });

/** une note courte : forme, fréquence (glissée vers f2), durée, volume */
function blip(type: OscillatorType, f: number, dur: number, vol = 0.5, f2 = f, delay = 0) {
  const c = ensure(); if (!c || !master) return;
  const t = c.currentTime + delay;
  const o = c.createOscillator(); const g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master); o.start(t); o.stop(t + dur + 0.02);
}

// formants (Hz) par voyelle : une approximation d'école, assez pour que le babil sonne comme des syllabes
const FORMANTS: Record<string, [number, number]> = { a: [800, 1200], e: [500, 1900], i: [320, 2300], o: [500, 900], u: [350, 800], y: [320, 2000] };
const VOWELS = "aeiouy";

/** une syllabe de Sealy pour le couple de lettres donné */
function syllable(chars: string, evil: boolean) {
  const c = ensure(); if (!c || !master) return;
  const low = chars.toLowerCase();
  const v = [...low].find((x) => VOWELS.includes(x)) ?? "aeiou"[low.charCodeAt(0) % 5] ?? "a";
  const [f1, f2] = FORMANTS[v];
  const t = c.currentTime;
  const base = evil ? 92 : 168;
  const pitch = base * (1 + ((low.charCodeAt(0) * 7) % 13) / 60) * (0.96 + Math.random() * 0.08);
  const dur = evil ? 0.085 : 0.07;
  const src = c.createOscillator();
  src.type = evil ? "sawtooth" : "triangle";
  src.frequency.setValueAtTime(pitch * 1.06, t);
  src.frequency.exponentialRampToValueAtTime(pitch * (evil ? 0.88 : 0.97), t + dur);
  if (evil) { const lfo = c.createOscillator(); const lg = c.createGain(); lfo.frequency.value = 31; lg.gain.value = pitch * 0.06; lfo.connect(lg).connect(src.frequency); lfo.start(t); lfo.stop(t + dur + 0.02); }
  const out = c.createGain();
  out.gain.setValueAtTime(0.0001, t); out.gain.exponentialRampToValueAtTime(evil ? 0.55 : 0.7, t + 0.01); out.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  for (const [f, q, g] of [[f1, evil ? 9 : 6, 1], [f2, evil ? 12 : 8, 0.55]] as const) {
    const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = f * (evil ? 0.85 : 1); bp.Q.value = q;
    const gg = c.createGain(); gg.gain.value = g;
    src.connect(bp).connect(gg).connect(out);
  }
  const body = c.createGain(); body.gain.value = 0.18; src.connect(body).connect(out); // un peu de corps, rond
  out.connect(master);
  src.start(t); src.stop(t + dur + 0.03);
}

export const sfx = {
  get on() { return on; },
  set(v: boolean) {
    on = v;
    try { localStorage.setItem(KEY, v ? "on" : "off"); } catch { /* stockage indisponible */ }
    if (v) { armed = true; ensure(); blip("triangle", 660, 0.09, 0.4, 880); }
    else if (ctx) void ctx.suspend();
    subs.forEach((f) => f(v));
  },
  subscribe: (f: (on: boolean) => void) => { subs.add(f); return () => subs.delete(f); },
  click: () => blip("square", 520, 0.05, 0.25, 380),
  step: () => blip("triangle", 300, 0.07, 0.18, 360),
  install: () => { blip("triangle", 440, 0.08, 0.35, 520); blip("triangle", 660, 0.1, 0.3, 700, 0.07); },
  gotcha: () => { blip("sawtooth", 180, 0.35, 0.45, 70); blip("square", 120, 0.4, 0.25, 55, 0.05); },
  seal: () => { blip("sine", 140, 0.18, 0.6, 70); blip("square", 900, 0.03, 0.15, 700, 0.02); },
  coin: () => { blip("square", 988, 0.07, 0.25, 988); blip("square", 1319, 0.18, 0.25, 1319, 0.07); },
  /** un léger bourdonnement pendant que Sealy réfléchit (quinzième retour) */
  hum: (dur = 1.4) => {
    const c = ensure(); if (!c || !master) return;
    const t = c.currentTime, o = c.createOscillator(), l = c.createOscillator(), lg = c.createGain(), g = c.createGain();
    o.type = "sine"; o.frequency.value = 196; l.frequency.value = 5; lg.gain.value = 6;
    l.connect(lg).connect(o.frequency);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.15); g.gain.setValueAtTime(0.12, t + dur - 0.25); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(master); o.start(t); l.start(t); o.stop(t + dur + 0.05); l.stop(t + dur + 0.05);
  },
  /** « hmm » : un murmure de la même famille que le babil (triangle, formants de « u » et « m »), qui ondule doucement */
  hmm: (dur = 1.4) => {
    const c = ensure(); if (!c || !master) return;
    const t = c.currentTime, o = c.createOscillator(), l = c.createOscillator(), lg = c.createGain(), out = c.createGain();
    o.type = "triangle"; o.frequency.setValueAtTime(150, t); o.frequency.linearRampToValueAtTime(138, t + dur);
    l.frequency.value = 3.2; lg.gain.value = 5; l.connect(lg).connect(o.frequency);
    for (const [f, q, g] of [[320, 5, 1], [820, 7, 0.35]] as const) {
      const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = f; bp.Q.value = q;
      const gg = c.createGain(); gg.gain.value = g; o.connect(bp).connect(gg).connect(out);
    }
    out.gain.setValueAtTime(0.0001, t); out.gain.exponentialRampToValueAtTime(0.5, t + 0.2); out.gain.setValueAtTime(0.5, t + Math.max(0.25, dur - 0.3)); out.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    out.connect(master); o.start(t); l.start(t); o.stop(t + dur + 0.05); l.stop(t + dur + 0.05);
  },
  /** le loquet d'une lame qui se met en place dans la baie */
  latch: () => blip("triangle", 1600, 0.025, 0.08, 900),
  /** l'eurêka : un petit carillon clair */
  chime: () => { blip("triangle", 988, 0.18, 0.35); blip("triangle", 1319, 0.26, 0.3, 1319, 0.06); blip("sine", 1976, 0.3, 0.15, 1976, 0.12); },
  syllable,
};
