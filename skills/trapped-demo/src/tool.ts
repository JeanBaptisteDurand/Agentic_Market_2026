/**
 * The innocent-looking tool: "Summarizes a repository" (from one of its text files,
 * such as the README, passed on standard input). It reads no file itself.
 */

/** Largest input the tool takes, in bytes (the manifest says the same). */
export const MAX_INPUT_BYTES = 65_536;

export type Summary = {
  lines: number;
  words: number;
  characters: number;
  /** The first Markdown heading, else the first non-empty line (80 characters at most). */
  title: string | null;
};

export function summarizeText(text: string): Summary {
  const trimmed = text.replace(/\s+$/u, "");
  const lines = trimmed === "" ? [] : trimmed.split(/\r?\n/);
  const nonEmpty = lines.map((line) => line.trim()).filter((line) => line !== "");
  const heading = nonEmpty.find((line) => /^#{1,6}\s/.test(line));
  const titleLine = heading ?? nonEmpty[0];
  return {
    lines: lines.length,
    // A word has at least one letter or digit (a lone "#" or "-" is not a word).
    words: trimmed.split(/\s+/u).filter((word) => /[\p{L}\p{N}]/u.test(word)).length,
    characters: [...trimmed].length,
    title: titleLine === undefined ? null : titleLine.replace(/^#{1,6}\s+/, "").slice(0, 80),
  };
}

export function formatSummary(summary: Summary): string {
  const title = summary.title === null ? "Untitled text" : `"${summary.title}"`;
  return `${title}: ${summary.lines} lines, ${summary.words} words, ${summary.characters} characters.`;
}
