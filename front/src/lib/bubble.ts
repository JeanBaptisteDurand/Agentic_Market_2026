// La bulle de Sealy, en règles pures (6/12, retours des testeurs) : elle s'écrit plus vite (90 lettres par seconde au
// lieu de 36) et elle reste affichée quand Sealy s'endort, jusqu'à ce que la suivante la remplace ; elle ne se cache
// que pendant une plongée (la nage d'une partie à l'autre) ou sans texte. Testé hors navigateur (test/landing.test.ts).

/** Lettres écrites par seconde. */
export const TYPE_CPS = 90;
/** Une syllabe de babil toutes les quatre lettres (le rythme d'avant, à la nouvelle vitesse). */
export const SYLLABLE_EVERY = 4;

/** La bulle se montre-t-elle ? Le sommeil ne la cache plus. */
export function bubbleShown(o: { dive: number; text: string; sleeping: boolean }): boolean {
  return o.dive < 0.12 && o.text.length > 0;
}

/** Combien de lettres sont écrites `ms` après le début ; `finish` (un clic, une touche) les écrit toutes. */
export function typedCount(ms: number, length: number, finish: boolean): number {
  if (finish) return length;
  return Math.max(0, Math.min(length, Math.floor((ms / 1000) * TYPE_CPS)));
}

/** La phrase posée par sealSay, retirée si elle est de celles qu'on tait (6/12 : le « Sorry » de la démo ne déborde
 *  plus sur le premier pas du schéma), gardée sinon. */
export function hushed<T extends { text: string }>(o: T | null, texts: readonly string[]): T | null {
  return o && texts.includes(o.text) ? null : o;
}
