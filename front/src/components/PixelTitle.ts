// Les grands titres se construisent en pixels (douzième retour), et ces pixels épousent exactement la police
// (treizième retour : « elle devrait parfaitement épouser mes fonts »). Plus de copie du titre redessinée dans une
// toile : c'est le vrai texte du DOM, dans sa vraie police, qui est révélé à travers un masque CSS (mask-image) en
// cases de 2 px CSS, à la résolution de l'écran. Chaque case s'allume dans l'ordre d'une trame de Bayer 8 × 8 qui
// balaie de gauche à droite, et le grain passe du gros au fin (8, 4, puis 2 px) à mesure que le titre se forme ;
// aucun pixel ne peut sortir du dessin des lettres, puisque ce sont les lettres. À la fin, le masque est retiré :
// le titre est le texte réel, sans saut de largeur, de place ni de graisse. Le texte reste lisible par les
// lecteurs d'écran tout du long ; en mouvement réduit, rien ne bouge. ?px=0.4 fige la construction (captures).
// 5/12 (lane front) : la politique de sécurité du site refuse les images data: (img-src 'self'). Le masque est donc
// peint par une worklet de peinture CSS (px-worklet.js, servie sous /assets/, mask-image: paint(px-mask)), même
// trame, même grain ;
// sans worklet (Firefox, Safari), la toile en data: sert seulement si la politique de la page l'admet (en
// développement) ; sinon le titre paraît sans construction, comme en mouvement réduit.
import { prefersReduced } from "@/lib/utils";
import workletUrl from "./px-worklet.js?url";

type CssWithPaint = { paintWorklet?: { addModule: (url: string) => Promise<void> } };
const paintWorklet = typeof CSS !== "undefined" ? (CSS as unknown as CssWithPaint).paintWorklet : undefined;
/** La worklet chargée (ou null : pas de worklet dans ce navigateur, ou son chargement a échoué). */
const worklet: Promise<boolean> = paintWorklet ? paintWorklet.addModule(workletUrl).then(() => true, () => false) : Promise.resolve(false);

/** La politique de la page (balise meta de la construction) admet-elle les images data: ? Sans politique : oui. */
function dataImagesAllowed(): boolean {
  const meta = document.querySelector<HTMLMetaElement>('meta[http-equiv="Content-Security-Policy"]');
  if (!meta) return true;
  const img = meta.content.split(";").map((d) => d.trim().split(/\s+/)).find((d) => d[0] === "img-src") ?? meta.content.split(";").map((d) => d.trim().split(/\s+/)).find((d) => d[0] === "default-src");
  return !!img && img.includes("data:");
}
type Mode = "worklet" | "canvas" | "none";
let mode: Mode = "none";

const SEL = "h1, [data-pixel], .lock-title, .gotcha, .sf-num, .vs-big, .c-proof .figure, .end-title";
const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21];
// ?pxslow=8 ralentit la construction (preuves sur une machine lente, où une capture prend plusieurs secondes)
const SLOW = parseFloat(new URLSearchParams(location.search).get("pxslow") ?? "1") || 1;
const FREEZE = (() => { const v = new URLSearchParams(location.search).get("px"); return v === null ? null : parseFloat(v); })();

function build(el: HTMLElement, duration: number) {
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4 || mode === "none") { el.classList.add("px-on"); return; }
  // le masque couvre la boîte du titre, débordement des jambages compris
  const padY = Math.ceil(r.height * 0.25);
  const W = Math.ceil(Math.max(r.width, el.scrollWidth)) + 24, H = Math.ceil(r.height) + padY * 2; // une ligne qui déborde de sa boîte reste dans le masque
  const cv = mode === "canvas" ? document.createElement("canvas") : null;
  if (cv) { cv.width = W; cv.height = H; }
  const c = cv?.getContext("2d") ?? null;
  const style = el.style;
  const setMask = (url: string) => {
    for (const k of ["maskImage", "webkitMaskImage"] as const) (style as unknown as Record<string, string>)[k] = `url(${url})`;
    for (const k of ["maskSize", "webkitMaskSize"] as const) (style as unknown as Record<string, string>)[k] = `${W}px ${H}px`;
    for (const k of ["maskPosition", "webkitMaskPosition"] as const) (style as unknown as Record<string, string>)[k] = `0 ${-padY}px`;
    for (const k of ["maskRepeat", "webkitMaskRepeat"] as const) (style as unknown as Record<string, string>)[k] = "no-repeat";
  };
  const clearMask = () => {
    for (const k of ["maskImage", "webkitMaskImage", "maskSize", "webkitMaskSize", "maskPosition", "webkitMaskPosition", "maskRepeat", "webkitMaskRepeat"]) (style as unknown as Record<string, string>)[k] = "";
    style.removeProperty("--px-p");
    el.classList.remove("px-building");
  };
  el.classList.add("px-building", "px-on");
  const t0 = performance.now();
  if (!c) {
    // la worklet : le masque est une image peinte, la page ne fait que changer l'avancée
    style.setProperty("--px-p", "0");
    for (const k of ["maskImage", "webkitMaskImage"] as const) (style as unknown as Record<string, string>)[k] = "paint(px-mask)";
    for (const k of ["maskSize", "webkitMaskSize"] as const) (style as unknown as Record<string, string>)[k] = `${W}px ${H}px`;
    for (const k of ["maskPosition", "webkitMaskPosition"] as const) (style as unknown as Record<string, string>)[k] = `0 ${-padY}px`;
    for (const k of ["maskRepeat", "webkitMaskRepeat"] as const) (style as unknown as Record<string, string>)[k] = "no-repeat";
  }
  const paint = (p: number) => {
    if (!c) { style.setProperty("--px-p", p.toFixed(4)); return; }
    c.clearRect(0, 0, W, H);
    c.fillStyle = "#000";
    // le grain s'affine en avançant : 8 px, puis 4, puis 2 (deux pixels CSS, à la résolution de l'écran)
    const cell = p < 0.35 ? 8 : p < 0.65 ? 4 : 2;
    const cols = Math.ceil(W / cell), rows = Math.ceil(H / cell);
    for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
      const thr = (BAYER[(cy % 8) * 8 + (cx % 8)] / 64) * 0.45 + (cx / cols) * 0.5;
      if (p * 1.05 > thr) c.fillRect(cx * cell, cy * cell, cell, cell);
    }
    setMask((cv as HTMLCanvasElement).toDataURL());
  };
  paint(FREEZE ?? 0);
  if (FREEZE !== null) return;
  const step = () => {
    const p = Math.min(1, (performance.now() - t0) / (duration * SLOW * 1000));
    if (p >= 1) { clearMask(); return; }
    paint(p);
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function startPixelTitles() {
  // dix-huitième retour : les titres restaient visibles en entier avant leur construction (le premier rendu les
  // montrait déjà, la révélation passait inaperçue) ; main.tsx les cache (classe px-wait) jusqu'à leur tour
  if (prefersReduced()) { document.documentElement.classList.remove("px-wait"); return () => {}; }
  let stopped = false;
  let stop = () => { stopped = true; };
  void worklet.then((ok) => {
    if (stopped) return;
    mode = ok ? "worklet" : dataImagesAllowed() ? "canvas" : "none";
    stop = watchTitles();
  });
  return () => stop();
}

function watchTitles() {
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const el = e.target as HTMLElement;
      if (!e.isIntersecting || el.dataset.pxDone) continue;
      el.dataset.pxDone = "1";
      // un bloc (colonne, carte, message) se dissout plus vite qu'un titre ; data-px-delay décale l'entrée
      const dur = el.tagName === "H1" ? 1.8 : el.matches(".mk-col") ? 0.8 : el.matches(".mk-you, .mk-card") ? 0.45 : 1.15;
      const delay = parseFloat(el.dataset.pxDelay ?? "0") * 1000;
      if (delay) { el.classList.add("px-building"); el.style.visibility = "hidden"; window.setTimeout(() => { el.style.visibility = ""; build(el, dur); }, delay); }
      else build(el, dur);
    }
  }, { threshold: 0.4 });
  const watch = () => document.querySelectorAll<HTMLElement>(SEL).forEach((el) => { if (!el.dataset.pxWatch) { el.dataset.pxWatch = "1"; io.observe(el); } });
  watch();
  // des titres paraissent plus tard (Gotcha, Sorry, la console du marché) : surveillés quand le DOM change
  const mo = new MutationObserver(watch);
  mo.observe(document.querySelector("main") ?? document.body, { childList: true, subtree: true });
  return () => { io.disconnect(); mo.disconnect(); };
}
