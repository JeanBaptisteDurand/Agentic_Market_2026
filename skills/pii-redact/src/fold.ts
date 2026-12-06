/**
 * Folding: lower case and no accents, so that a name given as "Helene Dupont" finds "HÉLÈNE
 * DUPONT" and "hélène dupont", in composed or decomposed Unicode. The folded text keeps, for each
 * of its UTF-16 units, the index in the original text of the character it comes from: a match in
 * the folded text is mapped back to the exact span of the original, which is the one replaced.
 */

const MARKS = /\p{M}+/gu;
const cache = new Map<string, string>();

/**
 * The fold of one character (a code point): decomposed, marks removed, lower case. A fold longer
 * than the character (rare: some ligatures and scripts) is not used: its lower case, or itself.
 */
export function foldChar(char: string): string {
  const c = char.charCodeAt(0);
  if (c < 0x80) return c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : char;
  let folded = cache.get(char);
  if (folded === undefined) {
    folded = char.normalize("NFD").replace(MARKS, "").toLowerCase().normalize("NFD").replace(MARKS, "");
    if (folded.length > char.length) {
      const lower = char.toLowerCase();
      folded = lower.length <= char.length ? lower : char;
    }
    if (cache.size < 4096) cache.set(char, folded);
  }
  return folded;
}

/** The fold of a short text (a word, a name). */
export function foldWord(text: string): string {
  let out = "";
  for (const char of text) out += foldChar(char);
  return out;
}

export type FoldedText = {
  /** The folded text: never longer than the original. */
  text: string;
  /**
   * For each unit of `text`, the index in the original of the character it comes from, and one
   * more entry: the original's length. A match `[s, e)` of `text` is `[starts[s], starts[e])` of
   * the original, which then also covers the marks that followed its last letter.
   */
  starts: Int32Array;
};

/** Folds a whole text (up to a few megabytes) with its map back to the original. */
export function foldText(original: string): FoldedText {
  const units = new Uint16Array(original.length);
  const starts = new Int32Array(original.length + 1);
  let k = 0;
  for (let i = 0; i < original.length; ) {
    const c = original.charCodeAt(i);
    if (c < 0x80) {
      units[k] = c >= 65 && c <= 90 ? c + 32 : c;
      starts[k] = i;
      k += 1;
      i += 1;
      continue;
    }
    const size = c >= 0xd800 && c <= 0xdbff && i + 1 < original.length ? 2 : 1;
    const folded = foldChar(original.slice(i, i + size));
    for (let j = 0; j < folded.length; j++) {
      units[k] = folded.charCodeAt(j);
      starts[k] = i;
      k += 1;
    }
    i += size;
  }
  starts[k] = original.length;
  return { text: new TextDecoder("utf-16le").decode(units.subarray(0, k)), starts: starts.subarray(0, k + 1) };
}
