// L'ordre des compétences partout où la page les liste (Proofs, les interrupteurs du Chat, le catalogue du modèle) :
// /api/skills les range par reçus, qui changent d'une lecture à l'autre (site-4, 6/12). Ici un ordre fixe : video-cut
// d'abord, puis par nom, trapped-demo (la compétence piégée de la démo) en dernier.
const FIRST = "video-cut";
const LAST = "trapped-demo";
const rank = (id: string): number => (id === FIRST ? 0 : id === LAST ? 2 : 1);

/** video-cut first, then by name, trapped-demo last. */
export function bySkillOrder(a: { id: string }, b: { id: string }): number {
  return rank(a.id) - rank(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** A sorted copy. */
export const sortSkills = <T extends { id: string }>(list: readonly T[]): T[] => [...list].sort(bySkillOrder);
