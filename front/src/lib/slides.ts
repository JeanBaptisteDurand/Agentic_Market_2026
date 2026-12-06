// Les flèches des deux schémas de l'accueil, « The fix » et « Built for Hedera » (6/12, retours des testeurs : « très,
// très long à défiler ») : la page passe chaque partie en un seul arrêt, et ses pas se parcourent avec les flèches
// (les boutons, ou ← et → du clavier). Règles pures, testées hors navigateur (test/landing.test.ts).

/** Le pas visé, borné aux deux bouts. */
export function clampStep(i: number, count: number): number {
  return Math.max(0, Math.min(count - 1, i));
}

/** Le pas où mène une touche, ou null si elle ne fait rien ici (← au premier pas, → au dernier, toute autre touche). */
export function stepForKey(key: string, i: number, count: number): number | null {
  if (key === "ArrowRight") return i < count - 1 ? i + 1 : null;
  if (key === "ArrowLeft") return i > 0 ? i - 1 : null;
  return null;
}

/** Les deux flèches aux deux bouts : « précédent » éteint au premier pas, « suivant » au dernier. */
export function arrowsState(i: number, count: number): { prev: boolean; next: boolean } {
  return { prev: i > 0, next: i < count - 1 };
}

/** Une touche venue d'un champ, d'onglets ou de Sealy (ses flèches le poussent) n'est pas pour les schémas. */
export const KEY_OWNERS = "input, textarea, select, [contenteditable], [role='tablist'], [data-seal-hit]";

/** La durée d'un pas de la page (en s), selon la distance à parcourir (en px) : courte, rien de neuf ne se dit pendant
 *  le trajet (0,45 à 0,8 s ; 0,75 à 1,25 s avant le 6/12). */
export function stepDuration(distance: number): number {
  return Math.min(0.8, 0.45 + distance / 9000);
}

/** 6/12 (retour de testeur : « limite une animation en boucle ») : tant que le visiteur ne touche pas aux flèches, un
 *  schéma avance seul d'un pas toutes les AUTO_MS ; il s'arrête au dernier pas, dès la première flèche, et en quittant
 *  la partie. `next` joue le pas suivant et rend false au dernier. */
export const AUTO_MS = 5000;
export function autoAdvance(next: () => boolean) {
  let t = 0;
  let touched = false;
  const stop = () => window.clearTimeout(t);
  const arm = () => {
    stop();
    if (touched) return;
    t = window.setTimeout(() => { if (document.hidden) arm(); else if (next()) arm(); }, AUTO_MS);
  };
  return {
    start: arm,
    stop,
    /** le visiteur a pris la main : plus d'avance seule pendant cette visite */
    touch: () => { touched = true; stop(); },
  };
}

/** Une touche et ses modificateurs (un KeyboardEvent suffit). */
export type KeyLike = { key: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean };
export const hasModifier = (e: KeyLike) => !!(e.altKey || e.ctrlKey || e.metaKey || e.shiftKey);

/** Ce que montrent les flèches : le pas (−1 tant que le schéma n'est pas à l'écran), le nombre de pas, si le lecteur a
 *  pris la main (Back, Next, ← ou → : l'indice se tait alors) et si le schéma avance seul (auto, 6/12). */
export type SlideView = { step: number; count: number; moved: boolean; auto?: boolean };

/** L'indice au-dessus des flèches : « auto » tant que le schéma avance seul (il dit que les flèches prennent la main),
 *  « keys » s'il attend le lecteur (il dit comment avancer), rien hors du schéma, au dernier pas, ni dès que le lecteur a
 *  pris la main. */
export function slideHint(v: SlideView): "auto" | "keys" | null {
  if (v.step < 0 || v.moved || v.step >= v.count - 1) return null;
  return v.auto ? "auto" : "keys";
}

/** Le pas d'un schéma et ses flèches (6/12, bug « Back ne fait rien ») : la scène pose le pas (set), les boutons le
 *  lisent par React (subscribe/view, donc leur `disabled` est celui que React connaît : avant, Back était écrit
 *  `disabled` dans le JSX et rallumé à la main dans le DOM, et React jetait ses clics), Back, Next, ← et → demandent le
 *  pas voisin (move, key), borné, rien avant l'arrivée du schéma. La scène branche ce qui joue un pas (bind).
 *  6/12 (Florent, autoAdvance) : à l'écran, le schéma avance seul d'un pas toutes les AUTO_MS (autoplay) ; le compteur
 *  suit, puisque la scène pose chaque pas ; le premier Back, Next, ← ou → prend la main pour la visite. */
export function slideControl(count: number) {
  let view: SlideView = { step: -1, count, moved: false, auto: false };
  let play: ((i: number, byReader: boolean) => void) | null = null;
  const subs = new Set<() => void>();
  const emit = (v: SlideView) => { view = v; subs.forEach((f) => f()); };
  // un pas joué seul n'est pas « du lecteur » : pas de son de pas, et l'indice reste
  let armed = false;
  const auto = autoAdvance(() => {
    if (!play || view.step < 0 || view.step >= count - 1) return false;
    play(view.step + 1, false);
    return view.step < count - 1;
  });
  /** le lecteur prend la main : le schéma n'avance plus seul de la visite, l'indice se tait */
  const take = () => {
    if (armed) { armed = false; auto.touch(); }
    if (!view.moved || view.auto) emit({ ...view, moved: true, auto: false });
  };
  const go = (k: number | null) => {
    if (k === null || !play) return false;
    take();
    play(k, true);
    return true;
  };
  return {
    count,
    get step() { return view.step; },
    view: () => view,
    subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
    /** la scène : le pas montré (−1 : hors du schéma, les deux flèches éteintes) */
    set: (i: number) => { if (i !== view.step) emit({ ...view, step: i }); },
    /** la scène : ce qui joue le pas choisi (null au démontage) */
    bind: (f: ((i: number, byReader: boolean) => void) | null) => { play = f; },
    /** la scène : le schéma est à l'écran (true : il avance seul, sauf si le lecteur a déjà pris la main) ou il le quitte
     *  (false : l'avance s'arrête ; elle reprend au retour). Jamais appelé en mouvement réduit (pas de flèches). */
    autoplay: (on: boolean) => {
      const a = on && !view.moved;
      if (a) { armed = true; auto.start(); } else if (armed) { armed = false; auto.stop(); }
      if (a !== !!view.auto) emit({ ...view, auto: a });
    },
    /** Back (−1) ou Next (+1) : false s'il n'y a rien à faire (avant l'arrivée, aux deux bouts) ; à un bout, le geste
     *  prend quand même la main (le schéma cesse d'avancer seul) */
    move: (d: number) => {
      if (view.step < 0 || !play) return false;
      take();
      const k = clampStep(view.step + d, count);
      return go(k === view.step ? null : k);
    },
    /** ← et → (les autres touches restent à la page) ; avec Alt, Ctrl, Cmd ou Maj, la touche reste au navigateur (RL-3 :
     *  Alt+← est son « précédent ») */
    key: (e: string | KeyLike) => {
      const k = typeof e === "string" ? { key: e } : e;
      if (view.step < 0 || hasModifier(k)) return false;
      return go(stepForKey(k.key, view.step, count));
    },
  };
}
export type SlideControl = ReturnType<typeof slideControl>;

// ---- les arrêts de la page (src/lib/steps.ts), règles pures ----

/** Un arrêt qui montre un bloc entier sous la navigation (6/12, F1) : son bas dans l'écran si possible, jamais son haut
 *  sous la navigation (le haut gagne si le bloc est plus haut que l'écran), jamais avant le début de sa partie. */
export function keepStop(top: number, blockTop: number, blockBottom: number, H: number, navH: number): number {
  return Math.max(top, Math.min(blockTop - navH - 12, blockBottom + 12 - H));
}

/** Les arrêts triés, sans doublon : deux arrêts d'une même partie à moins de 10 % d'écran n'en font qu'un, le plus
 *  bas (6/12, F4 : un geste entier pour 12 à 39 px, sans rien de neuf à l'écran). */
export function mergeStops<T extends { y: number; part: string }>(list: T[], H: number): T[] {
  const out: T[] = [];
  for (const s of list) {
    const last = out[out.length - 1];
    if (last && Math.abs(s.y - last.y) <= 4) continue;
    if (last && last.part === s.part && s.y - last.y < H * 0.1) { out[out.length - 1] = s; continue; }
    out.push(s);
  }
  return out;
}

/** L'arrêt d'où part le prochain pas après un défilement libre (barre, ancre, ?s=) : le dernier à la position ou
 *  au-dessus (6/12, F3 : le plus proche pouvait être celui du dessous, et le pas suivant sautait une partie). */
export function stopAbove(list: { y: number }[], y: number): number {
  let k = 0;
  for (let i = 0; i < list.length; i++) if (list[i].y <= y + 4) k = i;
  return k;
}

/** Le verrou d'un pas de la page (RL-1, 6/12) : pris pour la durée du pas, levé à sa fin, par la barre de défilement
 *  (release), ou au plus tard 0,25 s après la durée prévue. Avant, seule la fin de l'animation de Lenis le levait : un
 *  clic sur la barre pendant un pas arrêtait l'animation sans sa fin, et la page restait figée. Un ancien minuteur ne
 *  lève jamais le verrou d'un pas plus récent. */
export function stepLock(setTimer: (f: () => void, ms: number) => unknown = (f, ms) => setTimeout(f, ms)) {
  let gen = 0;
  let busy = false;
  return {
    get busy() { return busy; },
    /** prend le verrou ; rend la fonction qui le lève (pour ce pas seulement) */
    take(durationS: number): () => void {
      const g = ++gen;
      busy = true;
      const done = () => { if (g === gen) busy = false; };
      setTimer(done, (durationS + 0.25) * 1000);
      return done;
    },
    release() { gen++; busy = false; },
  };
}
