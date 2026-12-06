// L'eau : un seul fond animé pour toute la page (retours.md, deuxième et troisième retours). De l'eau bleu nuit faite
// de carrés de pixels, à la manière du fond de GitHub (planche 1, analyse § 8) et de la grille de React Bits
// PixelTrail, dans les deux encres de la direction 1 : le fond est l'encre, les carrés sont le papier, leur taille
// porte la valeur (comme une trame, jamais une teinte).
// Troisième tour : plus de houle en lignes (« je n'aime pas tes ondes lentes »). Un fond calme où éclosent par
// endroits des amas d'écume qui moussent et se dissolvent ; des anneaux permanents autour du cou de Sealy, plus
// forts quand il bouge, se pose ou est lâché ; des éclaboussures autour de lui ; le curseur (ou le doigt) fait des
// petites rides concentriques, comme un doigt trempé dans l'eau (« le curseur devrait faire des ondes »). Toutes
// les rides s'additionnent, donc interfèrent. Au piège, la même eau vire au rouge et tout devient anguleux.
// Deux passes three.js (Context7 /mrdoob/three.js, rendu dans une WebGLRenderTarget puis passe plein cadre) :
// une valeur par case dans une petite cible, puis les carrés au pixel près. Parallaxe : l'eau défile à 0,3 x.
import * as THREE from "three";

const MAX_E = 28;

// types d'événements
const RING = 0; // anneau rond (Sealy, clic, défilement), part du rayon r0
const FOAM = 1; // amas d'écume qui éclot et se dissout
const SHARD = 2; // éclat anguleux (piège)
const DROP = 3; // petite ride du curseur

const VERT = /* glsl */ `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const CELL_FRAG = /* glsl */ `
precision highp float;
uniform vec2 uGrid;
uniform float uCell;
uniform float uScroll;
uniform float uTime;
uniform float uEvil;
uniform vec4 uEv[${MAX_E}];    // x, y (espace de l'eau), âge (s), amplitude
uniform vec3 uEvMeta[${MAX_E}]; // type, taille (px), graine
uniform vec3 uSeal;            // x, y, rayon (écran) : la tête reste nette, l'écume est plus dense autour
uniform vec4 uPatch[16];       // flaques : x, y (espace de l'eau), rayon (px), ouverture du creux
uniform vec4 uPatchMeta[12];   // partenaire x, y (ou -1), durée de vie (s), graine
uniform vec2 uNeckK;           // seizième tour : vitesse et étendue des anneaux (plus lents et plus larges quand Sealy réfléchit)
uniform vec4 uNeck;            // onzième tour : les anneaux du cou de Sealy, en coordonnées écran, qui le suivent (x, y, rayon, force)
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec2 hash2(vec2 p) { return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float triDist(vec2 d, float ang) {
  float c = cos(ang), s = sin(ang);
  vec2 q = vec2(d.x * c - d.y * s, d.x * s + d.y * c);
  return max(abs(q.x) * 0.866 + q.y * 0.5, -q.y);
}
// bords de Voronoï (F2 - F1) : les traînées d'écume reliées entre elles ; au piège, distance anguleuse (L-infini)
float foamEdge(vec2 x, float t, float sharp) {
  vec2 n = floor(x), f = fract(x);
  float f1 = 8.0, f2 = 8.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j));
    vec2 o = hash2(n + g);
    o = 0.5 + 0.42 * sin(t * 0.35 + 6.2831 * o); // les mailles dérivent, se forment et se reforment
    vec2 r = g + o - f;
    float d = mix(dot(r, r), max(abs(r.x), abs(r.y)) * max(abs(r.x), abs(r.y)), sharp);
    if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) { f2 = d; }
  }
  return sqrt(f2) - sqrt(f1);
}
void main() {
  vec2 cell = floor(gl_FragCoord.xy);
  vec2 scr = vec2(cell.x + 0.5, uGrid.y - cell.y - 0.5) * uCell;
  vec2 p = scr + vec2(0.0, uScroll * 0.3);
  float hc = hash(cell);
  float v = 0.0;      // ce qui s'ajoute directement (anneaux pâles, éclats, éclaboussures)
  float ring = 0.0;   // la part des anneaux (Sealy, cadres, curseur) : ils se lisent en crème, l'écume reste bleue
  vec2 disp = vec2(0.0); // les rides déforment le réseau d'écume
  float stir = 0.0;   // et l'épaississent là où l'eau vient d'être remuée
  for (int i = 0; i < ${MAX_E}; i++) {
    vec4 e = uEv[i];
    vec3 m = uEvMeta[i];
    if (e.w <= 0.0) continue;
    float age = e.z;
    vec2 d = p - e.xy;
    if (m.x < 0.5 || m.x > 2.5) {
      // anneau (Sealy, clic) ou ride du curseur : une onde qui pousse le réseau et s'y lit à peine
      bool drop = m.x > 2.5;
      float life = drop ? 1.4 : 2.6;
      if (age > life) continue;
      float dist = length(vec2(d.x, d.y * (drop ? 1.8 : 2.1)));
      float front = (drop ? 6.0 : m.y) + age * (drop ? 85.0 : 120.0);
      float w = drop ? 10.0 : 14.0;
      float k = (dist - front) / w;
      float a = exp(-k * k) * (1.0 - age / life) * e.w;
      disp += normalize(d + 0.001) * a * (drop ? 8.0 : 22.0) * cos(k * 1.6);
      stir += a;
      if (m.z > 1.0 && drop) v += exp(-pow((triDist(d, (m.z - 1.0) * 6.28) * 1.15 - front) / 8.0, 2.0)) * (1.0 - age / life);
      // 6/12 : la ride du curseur ne s'allume plus en crème (le texte crème devenait illisible dessus) ; elle reste dans
      // le bleu de l'écume, comme le fond que le texte a toujours eu derrière lui
      else if (drop) v += a * 0.85;
      else { v += a * 1.05; ring += a; }
    } else if (m.x < 1.5) {
      // éclaboussure : un petit amas qui éclot et se dissout
      float life = 1.6;
      if (age > life) continue;
      float kk = age / life;
      float r = m.y * (0.6 + 0.6 * kk);
      float shape = 1.0 - length(d) / r + (vnoise(p * 0.05 + m.z * 13.0) - 0.5) * 0.8;
      float env = sin(3.14159 * min(1.0, kk * 1.6)) * (1.0 - kk * 0.5);
      if (shape > 0.0 && hc < env * e.w) v += 0.7;
      stir += env * 0.5 * step(0.0, shape + 0.5);
    } else {
      float life = 1.6;
      if (age > life) continue;
      float tri = triDist(d, m.z * 6.28);
      float band = m.y + age * 230.0 - tri;
      if (band > 0.0 && band < 70.0) v += (1.0 - fract(band / 23.0)) * (1.0 - age / life) * 1.1 * e.w;
    }
  }
  // l'écume (cinquième tour, deuxième correction de l'owner : « des grandes mares qui se connectent les unes aux
  // autres ») : des flaques en métaballes. Chaque flaque ajoute un champ r²/d² ; le champ additionné puis seuillé
  // donne des bords ronds et mous, et un pont épais et arrondi quand deux flaques se rapprochent. Intérieur plein,
  // bord qui s'effiloche en carrés plus petits. Au piège, distance anguleuse : des flaques à facettes, ponts en éclats.
  // Aucune ligne fine, aucun filament, aucune crête.
  vec2 pd = p + disp;
  float F = 0.0;
  float hole = 0.0;
  for (int i = 0; i < 16; i++) {
    vec4 P = uPatch[i];
    if (P.z <= 1.0) continue;
    vec2 d = pd - P.xy;
    d.y *= 1.3;
    float dd = uEvil > 0.5 ? pow(max(abs(d.x), abs(d.y)) + 0.35 * abs(d.x + d.y), 2.0) : dot(d, d);
    F += P.z * P.z / (dd + 40.0);
    hole += P.w * P.z * P.z / (dd + 40.0);
  }
  F *= 0.9 + 0.2 * vnoise(pd * 0.012 + uTime * 0.08);
  if (uEvil > 0.5) F *= 0.85 + 0.3 * step(0.5, hash(floor(pd / 40.0)));
  // creuses (sixième tour) : une bande de l'isosurface, entre le seuil du bord et celui du creux ; le creux s'ouvre et
  // se referme un peu (ouverture propre à chaque flaque) ; deux flaques qui se soudent gardent un contour creux
  float upper = F > 0.0 ? 1.45 + 0.45 * hole / max(F, 0.001) : 9.0; // un anneau assez fin pour rester creux
  if (F > 1.0 && F < upper) v += hc < 0.94 ? 1.0 : 0.6;                                    // l'anneau, plein
  else if (F > 0.55 && F <= 1.0) { float e = (F - 0.55) / 0.45; if (hc < e * 1.05) v += 0.35 + 0.55 * e; } // bord extérieur effiloché
  else if (F >= upper && F < upper * 1.35) { float e = 1.0 - (F - upper) / (upper * 0.35); if (hc < e) v += 0.5 + 0.4 * e; } // bord intérieur
  // les anneaux du cou (onzième tour : « garde juste les ondes de la mascotte, et le fait qu'elles le suivent ») :
  // trois anneaux qui s'élargissent sans fin autour de son cou, calculés à sa position de l'instant, donc collés à lui
  // pendant la nage ; aucun anneau ne reste à son ancienne place
  if (uNeck.w > 0.0) {
    vec2 dn = scr - uNeck.xy;
    float dist = length(vec2(dn.x, dn.y * 2.1));
    float span = uNeck.z * uNeckK.y;
    for (int i = 0; i < 3; i++) {
      float f = fract(uTime * uNeckK.x + float(i) / 3.0);
      float rr = uNeck.z + f * span;
      float a = exp(-pow((dist - rr) / (uCell * 0.75), 2.0)) * (1.0 - f) * uNeck.w * 1.25;
      if (a > 0.45) { v = max(v, a); ring = max(ring, a); }
    }
  }
  if (uSeal.z > 0.0 && length(scr - uSeal.xy) < uSeal.z) v = 0.0;
  // aucune case trop petite : sous ce seuil, une rangée de points devient un trait
  if (v < 0.45) v = 0.0;
  gl_FragColor = vec4(clamp(v, 0.0, 1.0), clamp(ring, 0.0, 1.0), 0.0, 1.0);
}
`;

const DRAW_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tCells;
uniform vec2 uGrid;
uniform float uCell;
uniform float uDpr;
uniform vec3 uInk;
uniform vec3 uPaper;
uniform vec3 uEvilInk;
uniform vec3 uEvilGround;
uniform vec3 uFoam;
uniform vec3 uEvilFoam;
uniform vec3 uGlow;
uniform vec3 uEvilGlow;
uniform vec2 uView;
uniform float uEvil;
uniform vec3 uThinkTint;       // la crème neutre des « ondes de réflexion » (dix-septième retour)
uniform float uThink;

uniform float uH;
void main() {
  vec2 px = vec2(gl_FragCoord.x, uH - gl_FragCoord.y) / uDpr;
  vec2 cell = floor(px / uCell);
  vec2 uv = (vec2(cell.x, uGrid.y - 1.0 - cell.y) + 0.5) / uGrid;
  vec4 cv = texture2D(tCells, uv);
  float v = cv.r;
  float side = floor(min(1.0, v * 1.5) * (uCell - 3.0));
  vec2 local = px - cell * uCell - uCell * 0.5;
  bool on = side >= 1.0 && max(abs(local.x), abs(local.y)) < side * 0.5;
  // le fond recule (huitième tour, d'après Oryzo) : l'écume passe en bleu intermédiaire, le crème est réservé à
  // Sealy, au texte et à l'interface ; une lueur discrète monte du coin bas gauche, dans nos encres
  vec2 uvv = px / uView;
  float glow = exp(-pow(length((uvv - vec2(-0.05, 1.08)) * vec2(1.0, 1.25)) / 0.62, 2.0));
  vec3 ground = mix(mix(uInk, uGlow, glow * 0.75), mix(uEvilGround, uEvilGlow, glow * 0.75), uEvil);
  vec3 dot_ = mix(uFoam, uEvilFoam, uEvil);
  // les anneaux (une tête qui émerge, un cadre d'eau) sortent en crème doux, au-dessus de l'écume
  vec3 ringCol = mix(mix(mix(uFoam, uPaper, 0.72), mix(uEvilFoam, uEvilInk, 0.7), uEvil), uThinkTint, uThink * 0.5);
  dot_ = mix(dot_, ringCol, smoothstep(0.3, 0.55, cv.g));
  vec3 col = on ? dot_ : ground;
  gl_FragColor = vec4(col, 1.0);
}
`;

type Ev = { x: number; y: number; t0: number; amp: number; type: number; size: number; seed: number };

/** Ce qui n'est pas l'eau : un texte, un contrôle, une feuille, un panneau. Le curseur n'y fait aucune ride (6/12). */
const NOT_WATER = "p, h1, h2, h3, h4, h5, li, dt, dd, a, button, input, textarea, select, label, code, pre, svg, img, figure, table, .sheet, .receipt, .bubble, .command, .hero, .live-intro, .verify, .ch-left, .ch-right, .ch-note, [data-seal-hit], [role=dialog], [class*='panel']:not(.sol-panel), [class*='card']";
export const overText = (t: EventTarget | null) => typeof Element !== "undefined" && t instanceof Element && !!t.closest(NOT_WATER);
// F7 (6/12) : un texte qui laisse passer le pointeur (« Scroll to continue », la bulle) n'est jamais la cible de
// l'événement, et elementsFromPoint l'ignore aussi : on regarde sa boîte
const PASS_THROUGH = ".continue, .bubble";
export const overTextAt = (t: EventTarget | null, x: number, y: number) =>
  overText(t) || (typeof document !== "undefined" && Array.from(document.querySelectorAll<HTMLElement>(PASS_THROUGH)).some((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }));

export const water = {
  /** anneau rond (r0 : rayon de départ en px) ; au piège, il devient un éclat */
  ripple: (_x: number, _y: number, _amp = 1, _sharp = false, _r0 = 30) => {},
  /** amas d'écume ou éclaboussure (taille en px) */
  foam: (_x: number, _y: number, _size = 40, _amp = 1) => {},
  setSeal: (_x: number, _y: number, _r: number) => {},
  /** les anneaux du cou, à la position de l'instant (force 0 : aucun) */
  setNeck: (_x: number, _y: number, _r: number, _amp: number) => {},
  /** les anneaux du cou à l'instant, pour un calque posé au-dessus des panneaux (le marché) */
  neckNow: { x: 0, y: 0, r: 0, amp: 0 },
  /** vrai : les anneaux du cou sont dessinés par ce calque, plus dans l'eau */
  neckOverlay: false,
  swell: 1,
  evil: 0,
  /** 0 à 1 : Sealy réfléchit (anneaux plus lents, plus larges, teintés de cuivre) */
  think: 0,
  ok: false,
};

const rgbOr = (s: string, d: [number, number, number]) => (/^#([0-9a-f]{6})$/i.test(s.trim()) ? rgb(s) : d);
const rgb = (s: string): [number, number, number] => {
  const m = s.trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) return [0.13, 0.19, 0.31];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

export function startWater(canvas: HTMLCanvasElement, opts: { reduced: boolean }) {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: "low-power" });
  } catch { return null; }
  renderer.toneMapping = THREE.NoToneMapping;
  const root = getComputedStyle(document.documentElement);
  const tok = (n: string) => rgb(root.getPropertyValue(n));

  const evs: Ev[] = [];
  const t0 = performance.now();
  const seal = new THREE.Vector3(0, 0, 0);
  const neck = new THREE.Vector4(0, 0, 0, 0);

  const cellU = {
    uGrid: { value: new THREE.Vector2(1, 1) }, uCell: { value: 10 }, uScroll: { value: 0 }, uTime: { value: 0 }, uEvil: { value: 0 },
    uEv: { value: Array.from({ length: MAX_E }, () => new THREE.Vector4()) },
    uEvMeta: { value: Array.from({ length: MAX_E }, () => new THREE.Vector3()) },
    uSeal: { value: seal },
    uPatch: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) },
    uPatchMeta: { value: Array.from({ length: 12 }, () => new THREE.Vector4(-1, -1, 1, 0)) },
    uNeck: { value: new THREE.Vector4() },
    uNeckK: { value: new THREE.Vector2(0.38, 2.4) },
  };
  const rt = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false });
  const evilU = { value: 0 };
  const drawU = {
    tCells: { value: rt.texture }, uGrid: cellU.uGrid, uCell: cellU.uCell, uDpr: { value: 1 }, uH: { value: 1 },
    uInk: { value: new THREE.Vector3(...tok("--c-ink")) }, uPaper: { value: new THREE.Vector3(...tok("--c-cream")) },
    uEvilInk: { value: new THREE.Vector3(...tok("--c-evil-ink")) }, uEvilGround: { value: new THREE.Vector3(...tok("--c-evil-ground")) },
    uEvil: evilU,
    uFoam: { value: new THREE.Vector3(...tok("--c-foam")) }, uEvilFoam: { value: new THREE.Vector3(...tok("--c-evil-foam")) },
    uGlow: { value: new THREE.Vector3(...tok("--c-glow")) }, uEvilGlow: { value: new THREE.Vector3(...tok("--c-evil-glow")) },
    uView: { value: new THREE.Vector2(1, 1) },
    uThinkTint: { value: new THREE.Vector3(...rgbOr(root.getPropertyValue("--c-cream"), [0.94, 0.89, 0.81])) }, uThink: { value: 0 },
  };
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geo = new THREE.PlaneGeometry(2, 2);
  const cellScene = new THREE.Scene();
  cellScene.add(new THREE.Mesh(geo, new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: CELL_FRAG, uniforms: cellU, depthTest: false })));
  const drawScene = new THREE.Scene();
  drawScene.add(new THREE.Mesh(geo, new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: DRAW_FRAG, uniforms: drawU, depthTest: false })));

  let W = 0, H = 0;
  const resize = () => {
    W = window.innerWidth; H = window.innerHeight;
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(W, H, false);
    const cell = W < 761 ? 8 : 10;
    cellU.uCell.value = cell;
    cellU.uGrid.value.set(Math.ceil(W / cell), Math.ceil(H / cell));
    rt.setSize(cellU.uGrid.value.x, cellU.uGrid.value.y);
    drawU.uDpr.value = dpr;
    drawU.uH.value = H * dpr;
    drawU.uView.value.set(W, H);
  };
  resize();
  window.addEventListener("resize", resize);

  const now = () => (performance.now() - t0) / 1000;
  const push = (e: Omit<Ev, "t0" | "y"> & { y: number }) => {
    if (opts.reduced) return;
    evs.push({ ...e, y: e.y + window.scrollY * 0.3, t0: now() });
    if (evs.length > MAX_E) evs.shift();
  };
  // plus aucun éclat en dents de scie (il dessinait des traits droits) : toutes les rides sont des arcs de carrés
  water.ripple = (x, y, amp = 1, _sharp = false, r0 = 30) => push({ x, y, amp, type: RING, size: r0, seed: 0 });
  water.foam = (x, y, size = 40, amp = 1) => {
    push({ x, y, amp, type: FOAM, size, seed: Math.random() });
  };
  water.setSeal = (x, y, r) => seal.set(x, y, r);
  water.setNeck = (x, y, r, amp) => {
    const a = opts.reduced ? 0 : amp;
    Object.assign(water.neckNow, { x, y, r, amp: a });
    neck.set(x, y, r, water.neckOverlay ? 0 : a);
  };
  water.ok = true;

  // le curseur (ou le doigt) trempé dans l'eau : une ride tous les 70 px parcourus, donc plus nombreuses quand il
  // va vite, et une seule quand il s'arrête. 6/12 (testeurs : « l'effet autour de la souris rend le texte
  // illisible ») : aucune ride ne naît sur un texte, un lien, un bouton, une feuille ou un panneau, seulement sur l'eau
  let lx = -1, ly = -1, acc = 0, stopTimer = 0;
  const drop = (x: number, y: number, a: number) =>
    push({ x, y, amp: a, type: DROP, size: 0, seed: 0 });
  const onMove = (e: PointerEvent) => {
    if (overTextAt(e.target, e.clientX, e.clientY)) { lx = e.clientX; ly = e.clientY; acc = 0; window.clearTimeout(stopTimer); return; }
    if (lx >= 0) acc += Math.hypot(e.clientX - lx, e.clientY - ly);
    lx = e.clientX; ly = e.clientY;
    if (acc > 60) { acc = 0; drop(lx, ly, 1); }
    window.clearTimeout(stopTimer);
    stopTimer = window.setTimeout(() => drop(lx, ly, 0.9), 160);
  };
  // un clic sur l'eau : la même ride, un peu plus forte (plus d'anneau crème qui passait sous le texte)
  const onDown = (e: PointerEvent) => {
    if (overTextAt(e.target, e.clientX, e.clientY)) return;
    drop(e.clientX, e.clientY, 1.2);
  };
  window.addEventListener("pointermove", onMove, { passive: true });
  window.addEventListener("pointerdown", onDown, { passive: true });

  // écume sporadique : de temps en temps, un amas éclot quelque part (jamais à intervalle fixe)
    const frame = () => {
    const t = opts.reduced ? 2 : now();
    const sy = window.scrollY;
    // douzième retour (« que ces taches couvrent l'ensemble du fond, on les voit évoluer au fil du scroll ») : les
    // flaques sont posées sur une grille qui couvre tout l'écran (une par case, décalée au hasard), donc la densité
    // est égale partout ; leur forme (taille, place, creux) avance avec le défilement, plus une dérive lente
    const cols = Math.max(2, Math.round(W / 380)), rows = Math.max(3, Math.round(H / 300));
    const cw = W / cols, ch = H / rows, sy0 = sy * 0.3;
    const rBase = Math.min(cw, ch) * 0.36;
    for (let i = 0; i < 16; i++) {
      if (i >= cols * rows) { cellU.uPatch.value[i].set(0, 0, 0, 0); continue; }
      const cx = i % cols, cy = Math.floor(i / cols);
      const seed = Math.abs(Math.sin((i + 1) * 12.9898) * 43758.5453) % 1;
      const ph = (opts.reduced ? 0 : t * 0.035) + sy / 1400 + seed * 6.28;
      const x = (cx + 0.5 + (seed - 0.5) * 0.5) * cw + Math.cos(ph * 1.3 * 6.28) * cw * 0.16;
      const y = (cy + 0.5 + (((seed * 7.3) % 1) - 0.5) * 0.5) * ch + Math.sin(ph * 6.28) * ch * 0.16;
      const r = rBase * (0.62 + 0.38 * Math.sin(ph * 0.9 * 6.28 + seed * 3));
      cellU.uPatch.value[i].set(x, y + sy0, r, 0.5 + 0.5 * Math.sin(t * 0.7 + seed * 6.28));
    }
    evilU.value = water.evil;
    cellU.uEvil.value = water.evil;
    cellU.uTime.value = t;
    cellU.uScroll.value = sy;
    for (let i = 0; i < MAX_E; i++) {
      const e = evs[i];
      if (e) { cellU.uEv.value[i].set(e.x, e.y, t - e.t0, e.amp); cellU.uEvMeta.value[i].set(e.type, e.size, e.seed); }
      else cellU.uEv.value[i].set(0, 0, 99, 0);
    }
    cellU.uNeck.value.copy(neck);
    cellU.uNeckK.value.set(0.38 - 0.2 * water.think, 2.4 + 1.2 * water.think);
    drawU.uThink.value = water.think;
    renderer.setRenderTarget(rt);
    renderer.render(cellScene, cam);
    renderer.setRenderTarget(null);
    renderer.render(drawScene, cam);
  };
  return { frame, dispose: () => { renderer.dispose(); rt.dispose(); window.removeEventListener("resize", resize); window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerdown", onDown); } };
}
