// Un geste = un pas, quel que soit l'appareil (6/12, JB : « sur certains ordinateurs, un seul scroll saute The fix
// d'un coup » ; il faut que ce soit pareil partout). Un même geste se lit très différemment selon l'appareil : une
// molette crantée envoie un événement par cran (100 ou 120 px sous Windows ; 3 lignes sous Firefox, deltaMode 1 ; 4 px
// seulement pour un cran lent d'une souris de Mac, que Chrome marque d'un wheelDeltaY de 120), une molette haute
// résolution plusieurs petits par cran, un trackpad de Mac ou un pavé tactile de précision de Windows des dizaines de
// petits deltas puis une traîne d'inertie d'une seconde ou plus. Avant, un verrou de la durée du pas absorbait le début
// du geste, et la traîne, encore là quand il se levait, jouait un deuxième pas, puis un troisième.
// Règles pures, testées hors navigateur (test/scroll-steps.test.ts) ; src/lib/steps.ts les branche sur la page.
import type { KeyLike } from "@/lib/slides";

export const GESTURE = {
  /** px (normalisés) cumulés avant qu'un geste compte : un frôlement du trackpad ne fait pas de pas */
  threshold: 30,
  /** ms sans événement qui terminent un geste ; la traîne d'inertie (un événement toutes les 8 à 17 ms) en fait partie,
   *  et plusieurs crans à moins de 160 ms l'un de l'autre font un seul geste */
  gap: 160,
  /** px par ligne (deltaMode 1, Firefox) ; une page (deltaMode 2) vaut la hauteur de l'écran */
  line: 16,
  /** px de course verticale du doigt pour un glissement au téléphone */
  swipe: 40,
  /** un geste court (3 événements au plus, 4 px au moins) qui finit sous le seuil compte à sa fin : le cran lent d'une
   *  souris de Mac quand le navigateur ne le marque pas (Safari) */
  shortEvents: 3,
  shortMin: 4,
  /** ms de retard de la lecture de fin au-delà desquels la page était bloquée (une image longue) : les événements du
   *  geste ont pu être retenus puis rendus d'un coup (Chrome les fusionne, à l'heure du dernier) ; on attend alors un
   *  vrai silence de `gap` ms avant de finir le geste */
  late: 50,
  /** ms de silence qui finissent un geste en tout cas (filet, si la fin n'a jamais pu être lue) */
  maxGap: 1000,
} as const;

export type Dir = 1 | -1;

/** Le delta vertical d'un événement de molette, en px (lignes × 16, pages × la hauteur de l'écran). */
export function wheelPixels(deltaY: number, deltaMode: number, viewportH: number): number {
  return deltaMode === 1 ? deltaY * GESTURE.line : deltaMode === 2 ? deltaY * viewportH : deltaY;
}

/** Le navigateur dit qu'un événement est un cran de molette : des lignes ou des pages (Firefox), ou un wheelDeltaY
 *  multiple de 120 qui n'est pas 3 × deltaY (3 × deltaY est la marque d'un trackpad sous Chrome et Safari). */
export function isNotch(deltaY: number, deltaMode: number, wheelDeltaY?: number): boolean {
  if (deltaMode !== 0) return deltaY !== 0;
  if (!wheelDeltaY || !deltaY) return false;
  return Math.abs(wheelDeltaY) % 120 === 0 && Math.abs(Math.abs(wheelDeltaY) - 3 * Math.abs(deltaY)) > 1;
}

export type WheelSample = { px: number; t: number; notch?: boolean };

/**
 * Le lecteur de gestes de la molette. Un geste commence au premier événement et finit quand sa fin est lue (`end`, `gap`
 * ms après son dernier événement, la page libre : voir endDelay) ; pas avant, même si deux de ses événements sont
 * arrivés à plus de `gap` ms (une page bloquée retient la traîne puis la rend d'un coup). Il joue un pas, une seule
 * fois : dès que ses px cumulés passent le seuil, ou dès son premier cran marqué, ou à sa fin s'il est court (voir
 * GESTURE). Tout le reste du geste (les crans suivants, la traîne d'inertie) ne joue rien. Si le pas précédent joue
 * encore (busy) quand le geste compte, le geste est perdu : après un pas, rien ne compte tant que son animation n'est pas
 * finie ET que le geste qui l'a lancé n'est pas fini. Le sens : deltaY positif (vers le bas) = suivant (1).
 */
export function gestureReader(o: typeof GESTURE = GESTURE) {
  let open = false;
  let last = -Infinity;
  let acc = 0;
  let count = 0;
  let spent = false;
  const fire = (busy: boolean): Dir | 0 => {
    spent = true;
    return busy || !acc ? 0 : acc > 0 ? 1 : -1;
  };
  return {
    /** un événement de la molette ; rend le pas à jouer maintenant (1 suivant, −1 précédent) ou 0 */
    wheel(s: WheelSample, busy: boolean): Dir | 0 {
      if (!open || s.t - last > o.maxGap) { open = true; acc = 0; count = 0; spent = false; }
      last = s.t;
      count++;
      if (spent || !s.px) return 0;
      // le geste repart dans l'autre sens : on compte depuis là
      if (acc && Math.sign(s.px) !== Math.sign(acc)) acc = 0;
      acc += s.px;
      if (Math.abs(acc) >= o.threshold || s.notch) return fire(busy);
      return 0;
    },
    /** `gap` ms après le dernier événement : le geste est fini ; un geste court resté sous le seuil compte maintenant */
    end(t: number, busy: boolean): Dir | 0 {
      if (!open || t - last < o.gap) return 0;
      open = false;
      if (spent || count > o.shortEvents || Math.abs(acc) < o.shortMin) return 0;
      return fire(busy);
    },
    /** un geste est en cours (sa fin n'a pas encore été lue) */
    get open() { return open; },
  };
}
export type GestureReader = ReturnType<typeof gestureReader>;

/** Quand lire la fin d'un geste : `gap` + 10 ms après son dernier événement ; si la lecture arrive en retard de plus de
 *  `late` ms (la page était bloquée, des événements du geste peuvent encore attendre), on attend un nouveau `gap` ;
 *  après `maxGap` ms sans événement, on finit en tout cas. Rend le délai avant la prochaine lecture, ou null : lire. */
export function endDelay(now: number, due: number, lastEvent: number, o: typeof GESTURE = GESTURE): number | null {
  if (now - due > o.late && now - lastEvent < o.maxGap) return o.gap;
  return null;
}

/** Le glissement d'un doigt : un pas par contact, dès que le doigt a parcouru `min` px à la verticale (vers le haut :
 *  suivant) ; le reste du contact ne joue rien ; si le pas précédent joue encore, le contact est perdu. */
export function swipeReader(min: number = GESTURE.swipe) {
  let on = false;
  let spent = false;
  let y0 = 0;
  return {
    start(y: number) { on = true; spent = false; y0 = y; },
    move(y: number, busy: boolean): Dir | 0 {
      if (!on || spent) return 0;
      const dy = y - y0;
      if (Math.abs(dy) < min) return 0;
      spent = true;
      return busy ? 0 : dy < 0 ? 1 : -1;
    },
    /** un deuxième doigt (pincer) : ce contact ne joue pas de pas */
    cancel() { spent = true; },
    end() { on = false; },
  };
}

/** Les touches des pas de la page, sur un schéma comme ailleurs : ↓, Page suivante et Espace avancent ; ↑, Page
 *  précédente et Maj+Espace reculent. Espace sur un bouton ou un lien est à lui (onControl). Avec Alt, Ctrl ou Cmd, la
 *  touche reste au navigateur. ← et → ne sont pas ici : ce sont les flèches des schémas (slideControl.key). */
export function pageKeyDir(e: KeyLike, onControl = false): Dir | 0 {
  if (e.altKey || e.ctrlKey || e.metaKey) return 0;
  if (e.key === "ArrowDown" || e.key === "PageDown") return 1;
  if (e.key === "ArrowUp" || e.key === "PageUp") return -1;
  if (e.key === " " && !onControl) return e.shiftKey ? -1 : 1;
  return 0;
}

/** Un schéma qui prend les pas de la page tant qu'il tient l'écran (The fix, Built for Hedera) : `active` dit s'il est
 *  à l'écran et joue ses pas ; `move` joue Back (−1) ou Next (+1), comme ses boutons, et rend false à ses deux bouts
 *  (la page passe alors à l'arrêt voisin). */
export type StepHolder = { active: () => boolean; move: (d: Dir) => boolean };

/** Où va un pas : au schéma qui tient l'écran s'il le joue, sinon à la page. */
export function routeStep(d: Dir, holders: Iterable<StepHolder>): "schema" | "page" {
  for (const h of holders) if (h.active()) return h.move(d) ? "schema" : "page";
  return "page";
}

/** Le temps (en s) pendant lequel un pas de schéma retient la molette : court, pour que deux crans voulus à 400 ms
 *  jouent deux pas, comme deux clics sur Next ; la traîne d'un trackpad, elle, est déjà tenue par le geste. */
export const SCHEMA_HOLD = 0.3;
