/**
 * The text input `options`: the cost method and the quote currency to report in. It receives the
 * person's request as the agent words it ("compute my realized PnL from trades.csv with LIFO, in
 * USDT"), so any short text is valid: only the words below are read, every other word is ignored,
 * and an empty text means FIFO with the totals of the most traded quote currency first.
 *
 * - The method: the first of `fifo`, `lifo`, `average` (`avg`, `wac`, `acb`, "first in first
 *   out", "last in first out", "weighted average"…) in the text; FIFO when none is named.
 * - The quote currency: the code right after "in" ("in USDT", "in usdc", "in HBAR": a known quote
 *   currency, or any code written in capitals), else the first known quote currency in the text
 *   (`usdt`, `EUR`, `btc`…). Words such as `CSV`, `PNL` or `FIFO` are never taken for a currency.
 */
import { KNOWN_QUOTES } from "./values.ts";

export const METHODS = ["fifo", "lifo", "average"] as const;
export type Method = (typeof METHODS)[number];

export type Request = {
  method: Method;
  /** True when the text named a method (otherwise FIFO, the default). */
  methodNamed: boolean;
  /** True when the text named more than one method (the first one is used). */
  methodsConflict: boolean;
  /** The quote currency asked for, or null. */
  quote: string | null;
  /** Every word of the text that could be a currency code, upper case, in order: to pick among the file's quotes. */
  codes: string[];
};

const METHOD_PATTERNS: ReadonlyArray<[Method, RegExp]> = [
  ["fifo", /\bfifo\b|\bfirst[\s-]+in[\s,-]+first[\s-]+out\b/g],
  ["lifo", /\blifo\b|\blast[\s-]+in[\s,-]+first[\s-]+out\b/g],
  ["average", /\b(?:average|avg|wac|acb|pmp)\b/g],
];

/** Known quote currencies that are also common words, read only when written in capitals. */
const WORDS_TOO = new Set(["TRY", "RUB", "SOL", "ARS"]);
/** Capitalised words that are never a currency here. */
const NOT_CODES = new Set(["CSV", "TSV", "TXT", "JSON", "PDF", "PNL", "PL", "FIFO", "LIFO", "AVG", "WAC", "ACB", "PMP", "UTC", "GMT", "API", "ID", "OK"]);
const AFTER = new Set(["in", "en"]);
const KNOWN = new Set(KNOWN_QUOTES);

export function parseRequest(text: string | undefined): Request {
  const source = (text ?? "").normalize("NFKC");
  const lower = source.toLowerCase();
  const named: Array<{ method: Method; at: number }> = [];
  for (const [method, pattern] of METHOD_PATTERNS) {
    for (const match of lower.matchAll(pattern)) named.push({ method, at: match.index });
  }
  named.sort((a, b) => a.at - b.at);
  const method = named[0]?.method ?? "fifo";
  const methodsConflict = new Set(named.map((n) => n.method)).size > 1;

  const words = source.match(/[\p{L}\p{N}]+/gu) ?? [];
  let afterIn: string | null = null;
  let firstKnown: string | null = null;
  const codes: string[] = [];
  for (const [i, word] of words.entries()) {
    if (!/^[A-Za-z][A-Za-z0-9]{1,9}$/.test(word)) continue;
    const upper = word.toUpperCase();
    if (NOT_CODES.has(upper)) continue;
    if (!codes.includes(upper)) codes.push(upper);
    const capitals = word === upper;
    const known = KNOWN.has(upper) && (capitals || !WORDS_TOO.has(upper));
    if (afterIn === null && i > 0 && AFTER.has((words[i - 1] as string).toLowerCase()) && (known || capitals)) afterIn = upper;
    if (firstKnown === null && known) firstKnown = upper;
  }
  return { method, methodNamed: named.length > 0, methodsConflict, quote: afterIn ?? firstKnown, codes };
}
