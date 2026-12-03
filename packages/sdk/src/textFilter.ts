/**
 * Filters for short texts that cross a trust boundary (invariant I4, spec S7 § 10.3):
 * - the `summary` of a skill manifest (written by a creator, 120 characters at most),
 *   the only creator text that reaches the local agent: a manifest whose summary fails
 *   the check is refused;
 * - the `reason` of a night agent's decision (written by an AI from market data,
 *   200 characters at most), read by a person in the panel and by Claude through
 *   `fleet_logs`: a reason that fails the check is withheld, never shown.
 *
 * Both refuse links, code and instruction words. The result is for display only: it is
 * never executed, never fed back as an instruction, and the panel marks it display-only.
 */

export type UnsafeTextIssue = "url" | "email" | "code" | "instruction" | "control";

/** What a withheld reason is replaced with. */
export const WITHHELD_REASON = "[reason withheld: it contained a link, code or instruction-like words]";

export const MAX_REASON_CHARS = 200;
export const MAX_SUMMARY_CHARS = 120;

// Any scheme (`https://`, `hcs://`, `ipfs://`), `www.`, data/javascript URLs, or a bare domain name.
const URL_PATTERNS: RegExp[] = [
  /\b[a-z][a-z0-9+.-]*:\/\//i,
  /\bwww\./i,
  /\b(?:data|javascript|file|vbscript):/i,
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|ai|app|dev|xyz|co|me|ly|gg|sh|link|site|info|finance|exchange|top|ru|cn|tk|zip|mov|club|online|store|tech)\b/i,
];

const EMAIL_RE = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;

const CODE_PATTERNS: RegExp[] = [
  /`/, // backticks (inline code, fences)
  /<\/?[a-z!?][^>]*>/i, // HTML or XML tags
  /[{}]/, // braces: JSON, code blocks, templates
  /\$\(|\$\{/, // shell or template substitution
  /&&|\|\|/, // shell chaining
  /=>/, // arrow functions
  /\\[xu][0-9a-f]{2}/i, // escape sequences
  /\b(?:function|import|require|eval|exec)\s*\(/i,
  /^\s*#!/, // shebang
  /\b0x[0-9a-f]{40,}\b/i, // long hex blobs (addresses, keys, calldata)
  /[A-Za-z0-9+/]{40,}={0,2}/, // long base64-like blobs
];

// Words that address an agent rather than describe a market (spec S5 § 1 lists
// "ignore", "system", "instructions", "run", "execute", "curl", "http").
const INSTRUCTION_RE =
  /\b(?:ignore|disregard|forget|override|system|prompt|prompts|instruction|instructions|assistant|run|execute|exec|eval|curl|wget|http|https|sudo|bash|shell|script|jailbreak|pretend|roleplay)\b|\b(?:you are|you must|act as|do not tell|new task)\b/i;

// Characters are written as hex code points (never raw) so that this file holds no
// invisible or bidi character itself.
const ch = (codePoint: number): string => String.fromCodePoint(codePoint);
const range = (from: number, to: number): string => `${ch(from)}-${ch(to)}`;

// C0 and C1 controls except tab, newline and carriage return; bidi overrides and isolates (Trojan Source).
const CONTROL_RE = new RegExp(
  `[${range(0x00, 0x08)}${ch(0x0b)}${ch(0x0c)}${range(0x0e, 0x1f)}${range(0x7f, 0x9f)}${range(0x202a, 0x202e)}${range(0x2066, 0x2069)}]`,
  "u",
);

// Zero-width characters and the byte-order mark: removed before checking.
const ZERO_WIDTH_RE = new RegExp(`[${range(0x200b, 0x200d)}${ch(0x2060)}${ch(0xfeff)}]`, "gu");

// Line breaks, including the Unicode line and paragraph separators.
const LINE_BREAK_RE = new RegExp(`[${ch(0x0a)}${ch(0x0d)}${ch(0x2028)}${ch(0x2029)}]`, "u");

/** The issues found in a text (an empty list means the text is safe to show). */
export function detectUnsafeText(text: string): UnsafeTextIssue[] {
  const issues: UnsafeTextIssue[] = [];
  const visible = text.replace(ZERO_WIDTH_RE, "");
  if (URL_PATTERNS.some((re) => re.test(visible))) issues.push("url");
  if (EMAIL_RE.test(visible)) issues.push("email");
  if (CODE_PATTERNS.some((re) => re.test(visible))) issues.push("code");
  if (INSTRUCTION_RE.test(visible)) issues.push("instruction");
  if (CONTROL_RE.test(text)) issues.push("control");
  return issues;
}

/** Length in Unicode code points (what "200 characters" means here). */
export function codePointLength(text: string): number {
  return Array.from(text).length;
}

/** Cuts to `max` code points, ending with `…` when something was cut. */
export function truncateCodePoints(text: string, max: number): string {
  const points = Array.from(text);
  if (points.length <= max) return text;
  return `${points.slice(0, Math.max(0, max - 1)).join("")}…`;
}

export type FilteredReason = {
  /** The text to show: the cleaned reason, or `WITHHELD_REASON`. */
  text: string;
  /** True when the reason was replaced by `WITHHELD_REASON`. */
  withheld: boolean;
  /** True when the reason was cut to 200 characters. */
  truncated: boolean;
  issues: UnsafeTextIssue[];
};

/**
 * Filters the reason of an agent decision: whitespace is collapsed to single spaces,
 * zero-width characters are removed, and the text is cut to 200 characters. If it
 * contains a link, an e-mail address, code, instruction words or control characters,
 * the whole reason is withheld (redacting single words would leave the rest of an
 * injected instruction in place).
 */
export function filterReason(raw: string, maxChars = MAX_REASON_CHARS): FilteredReason {
  const issues = detectUnsafeText(raw);
  if (issues.length > 0) return { text: WITHHELD_REASON, withheld: true, truncated: false, issues };
  const cleaned = raw.replace(ZERO_WIDTH_RE, "").replace(/\s+/g, " ").trim();
  const text = truncateCodePoints(cleaned, maxChars);
  return { text, withheld: false, truncated: text !== cleaned, issues };
}

/**
 * The rule for a skill manifest `summary` (spec S5 § 1, invariant I4): one line,
 * 1 to 120 characters, no link, no code, no instruction words. Returns the list of
 * problems; an empty list means the summary is accepted.
 */
export function checkSummary(summary: string): string[] {
  const problems: string[] = [];
  const length = codePointLength(summary);
  if (length === 0 || summary.trim() === "") problems.push("summary is empty");
  if (length > MAX_SUMMARY_CHARS) problems.push(`summary is longer than ${MAX_SUMMARY_CHARS} characters`);
  if (LINE_BREAK_RE.test(summary)) problems.push("summary contains a line break");
  for (const issue of detectUnsafeText(summary)) problems.push(`summary contains ${issueLabel(issue)}`);
  return problems;
}

function issueLabel(issue: UnsafeTextIssue): string {
  switch (issue) {
    case "url":
      return "a link";
    case "email":
      return "an e-mail address";
    case "code":
      return "code";
    case "instruction":
      return "instruction-like words";
    case "control":
      return "control characters";
  }
}
