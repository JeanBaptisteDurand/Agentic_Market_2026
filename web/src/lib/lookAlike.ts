/**
 * Look-alike skill ids (red team goal 2, "What remains" 2: ASCII typosquatting). Skill ids are
 * first come, first served in `SkillRegistry` and limited to `[a-z0-9-]`, so Unicode look-alikes
 * are impossible, but `videocut`, `video-cuts` or `vidoe-cut` can sit next to `video-cut`. A person
 * who types the wrong id would install the other skill. So an id is "close" to another when:
 * - both are the same once their separators are removed (`video-cut` and `videocut`, `video--cut`), or
 * - their edit distance is 1 or 2 (insert, delete, replace one character, or swap two neighbours),
 *   counted on the ids as typed or once their separators are removed (`videocut-x` is one edit
 *   from `video-cut` once both are squashed, a separator moved plus one typo).
 *
 * The same rule as `packages/cli/src/mcp/lookAlike.ts` (the site cannot import the CLI);
 * web/test/redteamLookAlike.test.tsx checks that both agree on every pair of a list of ids.
 */

/** The id without its separators (`-`, and `_` or `.` should a future schema allow them). */
export const squashSkillId = (id: string): string => id.toLowerCase().replace(/[-_.]/g, "");

/** Edit distance with swaps of two neighbours (optimal string alignment), stopping early past `limit`. */
export function editDistance(a: string, b: string, limit = 2): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i++) {
    const row: number[] = new Array(b.length + 1).fill(0);
    row[0] = i;
    rows.push(row);
  }
  for (let j = 0; j <= b.length; j++) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    let best = Number.POSITIVE_INFINITY;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = d;
      if (d < best) best = d;
    }
    if (best > limit) return limit + 1;
  }
  return Math.min(rows[a.length]![b.length]!, limit + 1);
}

/** True when `a` and `b` are different ids that a person could take for one another. */
export function skillIdsLookAlike(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (x === y) return false;
  return distance(x, y) <= 2;
}

/** The smaller of the edit distances of the ids as typed and of their squashed forms (0 = same once squashed). */
function distance(a: string, b: string): number {
  return Math.min(editDistance(a, b, 2), editDistance(squashSkillId(a), squashSkillId(b), 2));
}

/** The ids of `others` that `id` looks like (itself excluded), closest first, then by name. */
export function lookAlikeSkillIds(id: string, others: readonly string[]): string[] {
  const near = [...new Set(others)].filter((other) => skillIdsLookAlike(id, other));
  const rank = (other: string) => (squashSkillId(other) === squashSkillId(id) ? 0 : distance(id.toLowerCase(), other.toLowerCase()));
  return near.sort((p, q) => rank(p) - rank(q) || p.localeCompare(q));
}
