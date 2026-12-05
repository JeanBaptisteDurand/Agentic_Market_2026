// Le phoque vivant fait de points : le vrai modèle (public/phoque.glb, n° 8 exporté de Blender) rendu par three.js
// dans une cible basse résolution (une cellule de trame par texel), puis repassé par une trame Bayer 4 x 4 à deux
// encres (sebg, n° 6, analyse § 3 : light = pow(lum, 1/2.2), encre claire si light > bayer4, sinon encre sombre).
// Le contour d'une cellule vient de la silhouette (alpha des quatre voisines), comme le trait Freestyle du n° 8.
// Les points vivent même immobiles : seuil qui respire, bruit lent qui fait scintiller l'amalgame, dispersion au
// grab et au plongeon (uScatter), impression ligne par ligne (uPrint), fonte dans l'eau sous la ligne (uWater).
// API three lues via Context7 (/mrdoob/three.js : GLTFLoader depuis three/addons, WebGLRenderTarget puis passe
// plein cadre ShaderMaterial) et skills threejs-postprocessing, threejs-loaders.
// Paupières : il n'y en a pas dans le glb ; elles sont fabriquées ici (coques de sphère 1,12 x l'œil, pivot au centre
// de l'œil), pour fermer, plisser et mettre en biais (directions.md, « Le phoque, ce qui vaut pour les deux »).
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

export type Pose = {
  yaw: number; pitch: number; roll: number; // tête, radians
  eyeX: number; eyeY: number; // regard, radians
  lidL: number; lidR: number; // paupière haute, 0 ouverte, 1 fermée
  lowL: number; lowR: number; // paupière basse (plisser), 0 à 1
  tilt: number; // biais des paupières (froncer, malveillant), radians, coin intérieur vers le bas
  whisker: number; // frémissement des vibrisses
  happy?: number; // yeux en « ^ » (content, fier)
};

export type Frame = {
  cols: number; rows: number;
  light: [number, number, number]; dark: [number, number, number];
  waterRow: number; depthRows: number; // ligne d'eau en rangées depuis le haut de la boîte, profondeur de fonte
  print: number; scatter: number; time: number; evil: boolean; still: boolean;
};

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tScene; // la tête seule (sans vibrisses)
uniform sampler2D tWhisk; // la même vue, vibrisses marquées en vert pur
uniform vec2 uGrid;
uniform vec3 uLight;
uniform vec3 uDark;
uniform float uWaterRow;
uniform float uDepthRows;
uniform float uPrint;
uniform float uScatter;
uniform float uTime;
uniform float uBreath;
uniform float uEvil;
// les yeux, dessinés à plat (huitième tour) : centre (cellules), axes X et Y projetés (cellules), visibilité
uniform vec4 uEyeC[2];   // centre x, y, visibilité 0..1, côté (+1 / -1)
uniform vec4 uEyeA[2];   // axe X (x, y), axe Y (x, y)
uniform vec4 uLid[2];    // haut 0..1, bas 0..1, biais, content 0..1
uniform vec4 uEyeS[2];   // l'orbite visible (devant de l'œil), en cellules : sert aux yeux fermés
uniform vec2 uGaze;      // regard -1..1
varying vec2 vUv;

float bayer2(vec2 a) { a = floor(a); return fract(dot(a, vec2(0.5, a.y * 0.75))); }
float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec2 hash2(vec2 p) { return vec2(hash(p), hash(p + 17.31)); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float alphaAt(vec2 cell) { return texture2D(tScene, (cell + 0.5) / uGrid).a; }
// silhouette de la tête seule (sans yeux ni paupières) : le liseré ne détoure jamais les yeux
float headAt(vec2 cell) {
  vec4 w = texture2D(tWhisk, (cell + 0.5) / uGrid);
  bool green = w.a > 0.5 && w.g / w.a > 0.9 && w.r / w.a < 0.1 && w.b / w.a < 0.1;
  return green ? alphaAt(cell) : w.a;
}
bool whiskAt(vec2 cell) { vec4 w = texture2D(tWhisk, (cell + 0.5) / uGrid); return w.a > 0.5 && w.g / w.a > 0.9 && w.r / w.a < 0.1 && w.b / w.a < 0.1; }

void main() {
  vec2 cell = floor(gl_FragCoord.xy);
  float rowTop = uGrid.y - 1.0 - cell.y; // rangée depuis le haut
  float b = bayer4(cell) + 0.5 / 16.0;

  // impression ligne par ligne (uPrint de sebg), bord bruité par la trame
  if (rowTop / uGrid.y > uPrint + (b - 0.5) * 0.12) discard;

  // dispersion : chaque cellule va chercher sa couleur un peu plus loin, quelques cellules s'envolent
  vec2 src = cell;
  if (uScatter > 0.001) {
    vec2 h = hash2(cell);
    vec2 dir = (h - 0.5) * 2.0;
    // la dispersion ne touche que les bords : le visage reste lisible pendant la nage
    float inner = min(min(headAt(cell + vec2(5, 0)), headAt(cell - vec2(5, 0))), min(headAt(cell + vec2(0, 5)), headAt(cell - vec2(0, 5))));
    float sc = uScatter * (inner > 0.5 ? 0.12 : 1.0);
    src = cell + floor(dir * sc * 14.0 + 0.5);
    if (hash(cell * 1.37 + 3.1) < sc * 0.42) discard;
  }

  // les yeux, par-dessus la trame : une ellipse d'encre pleine (aplatie selon la rotation de la tête), deux reflets
  // nets qui glissent avec le regard, des paupières qui sont des coupes (droite, en biais, plissement, arc, clin)
  for (int k = 0; k < 2; k++) {
    vec4 C = uEyeC[k];
    if (C.z < 0.05) continue;
    vec4 A = uEyeA[k];
    mat2 M = mat2(A.x, A.y, A.z, A.w);           // colonnes : axe X, axe Y
    float det = M[0][0] * M[1][1] - M[1][0] * M[0][1];
    if (abs(det) < 0.5) continue;
    vec4 L = uLid[k];
    float side = C.w;
    // fermé (sommeil, réflexion, clignement, clin) : retouche 17 bis. On se place sur l'orbite visible (uEyeS, le
    // devant de l'œil), avec la même taille de face pour les deux yeux : toute la zone passe en papier (plus de
    // disque sombre d'un côté, qui faisait un clin d'œil), puis un seul arc « ‿ » d'encre, le même des deux côtés
    if (L.x > 0.88 && L.w < 0.5) {
      float ry = length(M[1]);
      float rx = max(length(M[0]), ry * 0.92);
      vec2 qs = (cell + 0.5 - uEyeS[k].xy) / vec2(rx, ry);
      float rs = dot(qs, qs);
      if (rs > 1.3) continue;
      // 2026-12-05 : l'œil fermé ne peint jamais sur la truffe (encre pleine, noire dans la scène) ; dans la pose du
      // sommeil (roulis + tangage), l'orbite visible de l'œil gauche, vu de trois quarts, glissait sur le nez et sa zone
      // de papier l'effaçait
      vec4 under = texture2D(tScene, (cell + 0.5) / uGrid);
      if (under.a > 0.5 && max(under.r, max(under.g, under.b)) < 0.05) continue;
      float arcS = qs.y - (-0.05 - 0.4 * qs.x * qs.x);
      // retouche 17 ter : l'arc garde au moins ~1,6 cellule d'épaisseur, même sur une petite tête (téléphone)
      if (abs(qs.x) < 0.95 && abs(arcS) < max(0.2, 0.8 / ry)) { gl_FragColor = vec4(uDark, 1.0); return; }
      gl_FragColor = vec4(uLight, 1.0); return;
    }
    vec2 dcell = cell + 0.5 - C.xy;
    vec2 q = vec2(M[1][1] * dcell.x - M[1][0] * dcell.y, -M[0][1] * dcell.x + M[0][0] * dcell.y) / det; // repère de l'œil
    float rr = dot(q, q);
    if (rr > 1.6) continue;
    // content : un arc « ^ » épais au lieu du disque
    if (L.w > 0.5) {
      float arc = q.y - (0.25 - 0.55 * q.x * q.x);
      if (abs(q.x) < 0.95 && abs(arc) < 0.26) { gl_FragColor = vec4(uDark, 1.0); return; }
      continue;
    }
    if (rr > 1.0) continue;
    // coupe haute (avec biais côté nez : au piège, le coin intérieur descend), coupe basse (plissement)
    float topCut = 1.0 - 2.0 * L.x + L.z * (q.x * side) - L.z * 0.35;
    float lowCut = -1.0 + 2.0 * L.y;
    // un œil plissé garde toujours une fente lisible (sinon les deux coupes se croisent et l'œil disparaît)
    if (topCut - lowCut < 0.36) { float mid = clamp((topCut + lowCut) * 0.5, -0.4, 0.4); topCut = mid + 0.18; lowCut = mid - 0.18; }
    if (q.y > topCut || q.y < lowCut) continue;
    // reflets : 1 à 2 cellules, qui glissent un peu avec le regard
    float px = length(M[0]);                         // rayon en cellules selon X
    float py_ = length(M[1]);
    float hr = clamp(min(px, py_) * 0.22, 1.0, 2.3); // un œil de profil, étroit, garde des reflets petits
    vec2 h1 = C.xy + M * (vec2(-0.32, 0.38) + uGaze * vec2(0.22, 0.15));
    vec2 h2 = C.xy + M * (vec2(0.12, 0.5) + uGaze * vec2(0.18, 0.12)); // les deux reflets en haut, côté lumière
    if (length(cell + 0.5 - h1) < hr || length(cell + 0.5 - h2) < max(1.0, hr * 0.55)) { gl_FragColor = vec4(uLight, 1.0); return; }
    gl_FragColor = vec4(uDark, 1.0); return;
  }

  // vibrisses (quatrième tour : « la mascotte a perdu ses moustaches ») : épaissies d'une cellule, encre sombre sur
  // le museau, encre claire au-dessus de l'eau pour qu'on les voie dépasser de la tête
  float a = alphaAt(src);
  // sur le museau, la vibrisse garde une cellule (sinon elle fait une grille) ; hors de la tête elle en prend deux
  // au piège, les vibrisses ne se dessinent qu'hors de la tête (sur la face, elles faisaient une bande sombre)
  // une cellule d'épaisseur : on ne garde que le bord haut du trait rendu (à 1440 il faisait des barres épaisses)
  bool wk = whiskAt(src) && !whiskAt(src + vec2(0, 1));
  if (wk && (a < 0.5 || uEvil < 0.5)) {
    gl_FragColor = vec4(a > 0.5 ? uDark : uLight, 1.0); return;
  }
  if (a < 0.5) discard;
  vec4 c = texture2D(tScene, (src + 0.5) / uGrid);

  // silhouette franche : un liseré clair de deux cellules détache la tête de l'eau sombre (lisible à 390 px),
  // puis un contour d'encre d'une cellule à l'intérieur
  float hm = headAt(src);
  if (hm > 0.5) {
    float e1 = min(min(headAt(src + vec2(1, 0)), headAt(src - vec2(1, 0))), min(headAt(src + vec2(0, 1)), headAt(src - vec2(0, 1))));
    float e2 = min(min(headAt(src + vec2(2, 0)), headAt(src - vec2(2, 0))), min(headAt(src + vec2(0, 2)), headAt(src - vec2(0, 2))));
    float e3 = min(min(headAt(src + vec2(3, 0)), headAt(src - vec2(3, 0))), min(headAt(src + vec2(0, 3)), headAt(src - vec2(0, 3))));
    // une cellule voisine qui n'est que l'œil (hors de la tête) ne compte pas comme le dehors
    if (e1 < 0.5 && alphaAt(src + vec2(1, 0)) + alphaAt(src - vec2(1, 0)) + alphaAt(src + vec2(0, 1)) + alphaAt(src - vec2(0, 1)) < 3.5) {
      if (uBreath > 0.5 && hash(cell + floor(uTime * 1.3 + hash(cell) * 9.0)) < 0.12) discard;
      gl_FragColor = vec4(uLight, 1.0); return;
    }
    if (e2 < 0.5 && e1 < 0.5) { gl_FragColor = vec4(uLight, 1.0); return; }
    if (e2 < 0.5) { gl_FragColor = vec4(uLight, 1.0); return; }
    if (e3 < 0.5) { gl_FragColor = vec4(uDark, 1.0); return; }
  }
  // reflets des yeux et liseré autour de l'œil : repères bleu pur du rendu, toujours papier
  vec3 cc = c.rgb / max(a, 0.001);
  if (cc.b > 0.96 && cc.r < 0.04) { gl_FragColor = vec4(uLight, 1.0); return; }

  // volumes lisibles : une rampe toon à quatre paliers (encre pleine, trame claire, trame dense, papier plein),
  // la trame Bayer seulement dans les transitions ; aucun bruit, aucun scintillement
  float lum = dot(cc, vec3(0.2126, 0.7152, 0.0722));
  float light = clamp((pow(lum, 1.0 / 2.2) - 0.1) / 0.72, 0.0, 1.0); // calée sur face.png : dos tramé, museau plein
  // l'albédo crème (museau, joues, cerne des yeux) reste crème plein quelle que soit la lumière
  vec4 alb = texture2D(tWhisk, (src + 0.5) / uGrid);
  vec3 ac = alb.rgb / max(alb.a, 0.001);
  bool albGreen = ac.g > 0.9 && ac.r < 0.1 && ac.b < 0.1;
  float albL = albGreen ? 0.0 : dot(ac, vec3(0.2126, 0.7152, 0.0722));
  if (alb.a > 0.5 && albL > 0.62 && lum > 0.2) light = max(light, 0.9); // jamais sur l'œil, la truffe ni les coussinets (sombres)
  light = mix(light, smoothstep(0.02, 0.3, light) * 0.6 + 0.4 * step(0.02, light), uEvil);
  float d = clamp((rowTop - uWaterRow) / max(uDepthRows, 1.0), 0.0, 1.0);
  light *= 1.0 - d;
  float lv = light * 3.0;
  float lo = floor(lv), f = lv - lo;
  float level = lo + (f > 0.38 && f < 0.62 ? step(b, (f - 0.38) / 0.24) : step(0.5, f)); // 0 à 3
  float on;
  if (level < 0.5) on = 0.0;
  else if (level < 1.5) on = step(bayer4(cell) + 0.03, 0.25);   // un point sur quatre
  else if (level < 2.5) on = step(bayer4(cell) + 0.03, 0.75);   // trois points sur quatre
  else on = 1.0;
  gl_FragColor = vec4(on > 0.5 ? uLight : uDark, 1.0);
}
`;

export type SealGL = {
  canvas: HTMLCanvasElement;
  render: (pose: Pose, f: Frame, poseChanged: boolean) => void;
  dispose: () => void;
};

export function webglAvailable() {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch { return false; }
}

// ?pose=face, ?pose=gauche ou ?pose=droite fige l'angle de base pour comparer avec les rendus de contrôle
const POSE = new URLSearchParams(window.location.search).get("pose");
const BASE_YAW = POSE === "face" ? 0 : POSE === "gauche" ? -1.1 : POSE === "droite" ? 1.0 : -0.42;
const LID_OPEN = THREE.MathUtils.degToRad(-78);
const LID_SHUT = THREE.MathUtils.degToRad(92);
const LOW_OPEN = THREE.MathUtils.degToRad(78);
const LOW_SHUT = THREE.MathUtils.degToRad(8);

export async function createSealGL(canvas: HTMLCanvasElement): Promise<SealGL> {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, premultipliedAlpha: false, powerPreference: "low-power" });
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.NoToneMapping;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(20, 125 / 106, 0.1, 20);
  camera.position.set(0, 0.02, 3.55);
  camera.lookAt(0, -0.04, 0);

  // lumières du script (clé chaude en haut à gauche, douce froide à droite, contre-jour) ; au piège, clé par dessous
  const key = new THREE.DirectionalLight(0xfff4e6, 2.6);
  key.position.set(-0.8, 1.1, 2.8); // de face et un peu au-dessus : le museau crème reçoit la lumière, le crâne la perd
  const fill = new THREE.DirectionalLight(0xe6eeff, 0.3);
  fill.position.set(2.4, 0.4, 1.6);
  const rim = new THREE.DirectionalLight(0xffffff, 0.9);
  rim.position.set(0.5, 1.5, -2.5);
  const under = new THREE.DirectionalLight(0xffffff, 0);
  under.position.set(0.2, -2.6, 1.6);
  const amb = new THREE.AmbientLight(0xffffff, 0.3);
  scene.add(key, fill, rim, under, amb);

  const gltf = await new GLTFLoader().loadAsync("/phoque.glb");
  const head = new THREE.Group(); // pivot de la tête, au cou
  const root = gltf.scene;
  head.add(root);
  root.position.set(0, 0.06, 0);
  head.position.set(0, -0.06, 0);
  scene.add(head);

  let skin: THREE.Material | null = null;
  const eyes: Record<"L" | "R", THREE.Object3D | null> = { L: null, R: null };
  let whiskers: THREE.Object3D | null = null;
  // un repère que la trame lit sans hésiter (bleu pur) : reflets et liseré des yeux restent papier
  const mark = new THREE.MeshBasicMaterial({ color: new THREE.Color(0, 0, 1) });
  root.traverse((o) => {
    if (o.name.startsWith("reflet_")) { o.scale.setScalar(o.name.startsWith("reflet_grand") ? 1.45 : 1.3); o.traverse((m) => { if ((m as THREE.Mesh).isMesh) (m as THREE.Mesh).material = mark; }); }
    if ((o as THREE.Mesh).isMesh) {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial;
      if (m.name === "peau") skin = m;
    }
    if (o.name === "oeil_g") eyes.L = o; // gauche du phoque, x > 0
    if (o.name === "oeil_d") eyes.R = o;
    // les yeux : noir plein (sans reflet de lumière ni piqueté), un peu plus grands
    if ((o.name === "oeil_g" || o.name === "oeil_d") && (o as THREE.Mesh).isMesh) { (o as THREE.Mesh).material = new THREE.MeshBasicMaterial({ color: 0x000000 }); o.scale.setScalar(1.18); }
    if (o.name === "vibrisses") whiskers = o;
    // la truffe en encre pleine (ombrée, elle se tramait et se lisait comme une orbite)
    if (o.name === "truffe") o.traverse((m) => { if ((m as THREE.Mesh).isMesh) (m as THREE.Mesh).material = new THREE.MeshBasicMaterial({ color: 0x000000 }); });
    // les coussinets des babines : un gris moyen que la trame rend en points épars (en noir plein, ils faisaient
    // une rangée de dents)
    if (o.name === "coussinets") o.traverse((m) => { if ((m as THREE.Mesh).isMesh) (m as THREE.Mesh).material = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.16, 0.17, 0.2) }); });
  });
  if (!skin) skin = new THREE.MeshStandardMaterial({ color: 0x67615a, roughness: 0.85 });
  // la peau garde ses couleurs de sommet (dos gris bleu, museau et cerne des yeux crème) ; les paupières prennent le crème du cerne
  if ((skin as THREE.MeshStandardMaterial).isMeshStandardMaterial) (skin as THREE.MeshStandardMaterial).vertexColors = true;
  const lidMat = new THREE.MeshStandardMaterial({ color: new THREE.Color("#f3ecdc"), roughness: 0.85 }); // la couleur du cerne

  // paupières : coques de sphère un peu plus grandes que l'œil (1,12), aplaties comme lui (z 0,7), pivot au centre
  const lids: Record<"L" | "R", { tiltG: THREE.Group; top: THREE.Mesh; low: THREE.Mesh; side: number }> = {} as never;
  const topGeo = new THREE.SphereGeometry(0.112, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2);
  const lowGeo = new THREE.SphereGeometry(0.11, 28, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
  (["L", "R"] as const).forEach((k) => {
    const eye = eyes[k];
    if (!eye) return;
    const tiltG = new THREE.Group();
    tiltG.position.copy(eye.position);
    tiltG.scale.set(1.18, 1.18, 0.74 * 1.18); // à la taille de l'œil agrandi
    const top = new THREE.Mesh(topGeo, lidMat);
    const low = new THREE.Mesh(lowGeo, lidMat);
    tiltG.add(top, low);
    eye.parent!.add(tiltG);
    lids[k] = { tiltG, top, low, side: Math.sign(eye.position.x) || 1 };
  });

  // retouche 17 bis : le centre de chaque œil est celui de sa géométrie (l'origine du nœud de l'œil droit est
  // décalée : l'œil dessiné à plat tombait à côté de l'orbite, qui restait un disque sombre, yeux fermés compris)
  scene.updateMatrixWorld(true);
  const eyeCtr: Record<"L" | "R", THREE.Vector3 | null> = { L: null, R: null };
  (["L", "R"] as const).forEach((k) => {
    const e = eyes[k];
    if (!e || !e.parent) return;
    const box = new THREE.Box3().setFromObject(e);
    if (box.isEmpty()) return;
    eyeCtr[k] = e.parent.worldToLocal(box.getCenter(new THREE.Vector3()));
  });
  (window as unknown as { __eyeCtr: unknown }).__eyeCtr = (["L", "R"] as const).map((k) => [eyes[k]?.position.toArray().map((n) => +n.toFixed(3)), eyeCtr[k]?.toArray().map((n) => +n.toFixed(3))]);
  // les globes, leurs reflets et les paupières 3D sortent du rendu tramé : les yeux sont dessinés à plat
  (["L", "R"] as const).forEach((k) => { if (eyes[k]) eyes[k]!.visible = false; if (lids[k]) lids[k].tiltG.visible = false; });
  const tmpC = new THREE.Vector3(), tmpX = new THREE.Vector3(), tmpY = new THREE.Vector3(), tmpN = new THREE.Vector3(), headC = new THREE.Vector3(), camDir = new THREE.Vector3();
  const toCell = (v: THREE.Vector3, cols: number, rows: number) => { v.project(camera); return new THREE.Vector2((v.x + 1) / 2 * cols, (v.y + 1) / 2 * rows); };
  const EYE_SOCKET = -0.3; // l'orbite visible, mesurée sur les captures (de trois quarts, elle est plus près du nez)
  const EYE_R = 0.092; // environ 65 % du cerne crème peint autour de l'œil

  // cible : une cellule de trame par texel, filtrage au plus proche
  const rt = new THREE.WebGLRenderTarget(4, 4, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true });
  const rtW = new THREE.WebGLRenderTarget(4, 4, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true });
  const green = new THREE.MeshBasicMaterial({ color: new THREE.Color(0, 1, 0) });
  // la passe de silhouette porte aussi l'albédo de la tête (couleurs de sommet sans lumière) : les zones crème
  // (museau, joues, cerne des yeux) sortent en crème plein à toutes les poses
  const albedo = new THREE.MeshBasicMaterial({ vertexColors: true });
  let headMesh: THREE.Mesh | null = null;
  root.traverse((o) => { if (o.name === "tete" && (o as THREE.Mesh).isMesh) headMesh = o as THREE.Mesh; if (o.name === "tete") o.traverse((m) => { if (!headMesh && (m as THREE.Mesh).isMesh) headMesh = m as THREE.Mesh; }); });
  const uniforms = {
    tScene: { value: rt.texture },
    tWhisk: { value: rtW.texture },
    uGrid: { value: new THREE.Vector2(4, 4) },
    uLight: { value: new THREE.Vector3() },
    uDark: { value: new THREE.Vector3() },
    uWaterRow: { value: 1e4 },
    uDepthRows: { value: 30 },
    uPrint: { value: 1 },
    uScatter: { value: 0 },
    uTime: { value: 0 },
    uBreath: { value: 1 },
    uEvil: { value: 0 },
    uEyeC: { value: [new THREE.Vector4(), new THREE.Vector4()] },
    uEyeA: { value: [new THREE.Vector4(), new THREE.Vector4()] },
    uEyeS: { value: [new THREE.Vector4(), new THREE.Vector4()] },
    uLid: { value: [new THREE.Vector4(), new THREE.Vector4()] },
    uGaze: { value: new THREE.Vector2() },
  };
  const quadScene = new THREE.Scene();
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms, depthTest: false, depthWrite: false, transparent: true }));
  quadScene.add(quad);

  let size = "";
  const render = (p: Pose, f: Frame, poseChanged: boolean) => {
    const s = `${f.cols}x${f.rows}`;
    if (s !== size) {
      size = s;
      renderer.setSize(f.cols, f.rows, false);
      rt.setSize(f.cols, f.rows);
      rtW.setSize(f.cols, f.rows);
      uniforms.uGrid.value.set(f.cols, f.rows);
      camera.aspect = f.cols / f.rows;
      camera.updateProjectionMatrix();
      poseChanged = true;
    }
    if (poseChanged) {
      head.rotation.set(p.pitch, BASE_YAW + p.yaw, p.roll, "YXZ");
      (["L", "R"] as const).forEach((k) => {
        const e = eyes[k];
        if (e) e.rotation.set(p.eyeY, p.eyeX, 0);
        const l = lids[k];
        if (!l) return;
        const lid = k === "L" ? p.lidL : p.lidR;
        const low = k === "L" ? p.lowL : p.lowR;
        l.tiltG.rotation.z = l.side * p.tilt;
        l.top.rotation.x = THREE.MathUtils.lerp(LID_OPEN, LID_SHUT, lid);
        l.low.rotation.x = THREE.MathUtils.lerp(LOW_OPEN, LOW_SHUT, low);
      });
      if (whiskers) whiskers.rotation.z = p.whisker;
      key.intensity = f.evil ? 0.4 : 2.6;
      under.intensity = f.evil ? 3.4 : 0;
      // deux rendus : la tête seule, puis la même vue avec les vibrisses en repère vert (elles passent devant)
      if (whiskers) whiskers.visible = false;
      renderer.setRenderTarget(rt);
      renderer.clear();
      renderer.render(scene, camera);
      if (whiskers) {
        whiskers.visible = true;
        // passe de silhouette : sans yeux ni paupières
        const keep = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
        whiskers.traverse((m) => { if ((m as THREE.Mesh).isMesh) { keep.set(m as THREE.Mesh, (m as THREE.Mesh).material); (m as THREE.Mesh).material = green; } });
        const hm = headMesh as THREE.Mesh | null;
        if (hm) { keep.set(hm, hm.material); hm.material = albedo; }
        renderer.setRenderTarget(rtW);
        renderer.clear();
        renderer.render(scene, camera);
        keep.forEach((mat, m) => (m.material = mat));
      }
      renderer.setRenderTarget(null);
    }
    // projection des yeux, à chaque image : centre, axes de la tête au niveau de l'œil, visibilité
    head.updateMatrixWorld(true);
    head.getWorldPosition(headC);
    camera.getWorldPosition(camDir);
    (["L", "R"] as const).forEach((k, i) => {
      const e = eyes[k];
      if (!e) { uniforms.uEyeC.value[i].set(0, 0, 0, 1); return; }
      const ec = eyeCtr[k];
      if (ec && e.parent) tmpC.copy(ec).applyMatrix4(e.parent.matrixWorld); else e.getWorldPosition(tmpC);
      tmpN.copy(tmpC).sub(headC).normalize();                       // normale de la tête à l'œil
      const toCam = camDir.clone().sub(tmpC).normalize();
      const facing = tmpN.dot(toCam);
      const vis = THREE.MathUtils.smoothstep(facing, 0.12, 0.3);   // au-delà d'environ 80°, l'œil disparaît proprement
      // axes : perpendiculaires à la normale, X horizontal de la tête, Y vertical
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(head.getWorldQuaternion(new THREE.Quaternion()));
      const up = new THREE.Vector3().crossVectors(tmpN, right).normalize();
      const rx = new THREE.Vector3().crossVectors(up, tmpN).normalize();
      tmpX.copy(tmpC).addScaledVector(rx, EYE_R); tmpY.copy(tmpC).addScaledVector(up, EYE_R * 1.08);
      const c = toCell(tmpC.clone(), f.cols, f.rows), ax = toCell(tmpX, f.cols, f.rows).sub(c), ay = toCell(tmpY, f.cols, f.rows).sub(c);
      uniforms.uEyeC.value[i].set(c.x, c.y, vis, Math.sign(e.position.x) || 1);
      // plus l'œil est de profil, plus son orbite visible se rapproche du nez (de face : aucun décalage)
      const prof = THREE.MathUtils.clamp(1 - ax.length() / Math.max(ay.length(), 0.001), 0, 1);
      const sk = toCell(tmpC.clone().addScaledVector(tmpN, EYE_SOCKET * prof), f.cols, f.rows);
      // 2026-12-05 : le décalage vers le nez reste dans l'œil (aucun : l’arc reste sur l’œil, la truffe reste visible)
      const shift = sk.clone().sub(c), maxShift = 0;
      if (shift.length() > maxShift) sk.copy(c).addScaledVector(shift.normalize(), maxShift);
      uniforms.uEyeS.value[i].set(sk.x, sk.y, 0, 0);
      uniforms.uEyeA.value[i].set(ax.x, ax.y, ay.x, ay.y);
      uniforms.uLid.value[i].set(k === "L" ? p.lidL : p.lidR, k === "L" ? p.lowL : p.lowR, p.tilt * 1.6, p.happy ?? 0);
    });
    (window as unknown as { __eyes: unknown }).__eyes = uniforms.uEyeC.value.map((v, i) => [v.x, v.y, v.z, v.w, uniforms.uEyeA.value[i].x, uniforms.uEyeA.value[i].y, uniforms.uEyeA.value[i].z, uniforms.uEyeA.value[i].w].map((n) => +n.toFixed(2))); // lecture seule pour les regards
    uniforms.uGaze.value.set(THREE.MathUtils.clamp(p.eyeX / 0.42, -1, 1), THREE.MathUtils.clamp(p.eyeY / 0.32, -1, 1));
    // encres écrites telles quelles (valeurs sRGB exactes du rendu n° 8) : le ShaderMaterial ne convertit pas sa sortie
    uniforms.uLight.value.set(f.light[0] / 255, f.light[1] / 255, f.light[2] / 255);
    uniforms.uDark.value.set(f.dark[0] / 255, f.dark[1] / 255, f.dark[2] / 255);
    uniforms.uWaterRow.value = f.waterRow;
    uniforms.uDepthRows.value = f.depthRows;
    uniforms.uPrint.value = f.print;
    uniforms.uScatter.value = f.scatter;
    uniforms.uTime.value = f.time;
    uniforms.uBreath.value = f.still ? 0 : 1;
    uniforms.uEvil.value = f.evil ? 1 : 0;
    renderer.clear();
    renderer.render(quadScene, quadCam);
  };

  return {
    canvas,
    render,
    dispose: () => { renderer.dispose(); rt.dispose(); rtW.dispose(); },
  };
}
