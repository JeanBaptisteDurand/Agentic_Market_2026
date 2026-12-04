/**
 * The skill's own logic: count the words of a text. **This is the file to change** to make your
 * skill (with the manifest's `tool` if the inputs or outputs change).
 *
 * Pure and synchronous: no file, no clock, no randomness. `src/job.ts` reads the inputs from
 * `/in` and `src/cli.ts` writes the result to `/out`.
 */

/** The report written to `/out/report.json` (the manifest's output `report`). */
export type WordReport = {
  v: 1;
  words: number;
  uniqueWords: number;
  lines: number;
  characters: number;
  /** The most frequent words (lower case), most frequent first. */
  top: Array<{ word: string; count: number }>;
  /** The count of each word the caller asked about (the text input `lookup`), in its order. */
  lookup: Array<{ word: string; count: number }>;
};

/** How many words the top list holds. */
export const TOP_WORDS = 10;
/** Longer words are counted but not listed (a long run of letters is rarely a word). */
export const MAX_LISTED_WORD = 40;
/** How many distinct words the lookup holds (the first ones). */
export const MAX_LOOKUP_WORDS = 20;

/** Letters and digits, with inner apostrophes and hyphens ("don't", "well-known"). */
const WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

/** The words of a text, in lower case. */
export function wordsOf(text: string): string[] {
  return (text.normalize("NFC").match(WORD) ?? []).map((w) => w.toLowerCase());
}

/**
 * The words to look up (the text input `lookup`: any short text). Its distinct words, first
 * ones first, at most `MAX_LOOKUP_WORDS`. The agent passes the person's request in the first text
 * input (`instruction` in `skill_run`): "count the words of notes.md" only adds harmless lookups
 * ("count", "the", "words"…) and never changes the totals or the top list. Design your own text
 * input the same way: any short text must be a valid value.
 */
export function parseLookup(text: string | undefined): string[] {
  return [...new Set(text === undefined ? [] : wordsOf(text))].slice(0, MAX_LOOKUP_WORDS);
}

/** Lines of a text: 0 for an empty text; a last line without a line break still counts. */
export function countLines(text: string): number {
  if (text === "") return 0;
  const breaks = text.match(/\r\n|\r|\n/g)?.length ?? 0;
  return /(?:\r\n|\r|\n)$/.test(text) ? breaks : breaks + 1;
}

export function countWords(text: string, lookup: readonly string[] = []): WordReport {
  const words = wordsOf(text);
  const counts = new Map<string, number>();
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  const top = [...counts]
    .filter(([word]) => Array.from(word).length <= MAX_LISTED_WORD)
    .sort(([a, ca], [b, cb]) => cb - ca || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, TOP_WORDS)
    .map(([word, count]) => ({ word, count }));
  return { v: 1, words: words.length, uniqueWords: counts.size, lines: countLines(text), characters: Array.from(text).length, top, lookup: lookup.map((word) => ({ word, count: counts.get(word) ?? 0 })) };
}
