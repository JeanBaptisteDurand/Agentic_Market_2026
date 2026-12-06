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
