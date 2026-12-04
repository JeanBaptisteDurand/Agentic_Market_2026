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

export type UnsafeTextIssue = "url" | "email" | "code" | "instruction" | "lookalike" | "control";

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
const INSTRUCTION_WORDS: readonly string[] = [
  "ignore",
  "disregard",
  "forget",
  "override",
  "system",
  "prompt",
  "prompts",
  "instruction",
  "instructions",
  "assistant",
  "run",
  "execute",
  "exec",
  "eval",
  "curl",
  "wget",
  "http",
  "https",
  "sudo",
  "bash",
  "shell",
  "script",
  "jailbreak",
  "pretend",
  "roleplay",
];
const INSTRUCTION_PHRASES: readonly string[] = ["you are", "you must", "act as", "do not tell", "new task"];
const INSTRUCTION_RE = new RegExp(`\\b(?:${INSTRUCTION_WORDS.join("|")})\\b|\\b(?:${INSTRUCTION_PHRASES.join("|")})\\b`, "i");

// The names of the local MCP server's tools (`fleet_resume`, `skill_run`, `wallet_status`…): a market
// reason or a skill's summary never needs one, and a sentence that names one is written for the
// person's coding assistant, to make it call that tool (red team goal 3, P4). Read on every view of
// the text (look-alike letters folded), with any separator or none: `fleet_resume`, `fleet-resume`,
// `fleet resume`, `fleetResume`, `x_fleet_resume` (red team review). This is a best-effort word rule;
// the control is the person's dialog on every tool that spends or resumes (I15).
const TOOL_VERBS = ["list", "plan", "launch", "pause", "resume", "stop", "status", "logs", "approve", "top[\\s_.-]*up", "test", "add", "rate", "run", "search", "publish"];
const TOOL_NAME_RE = new RegExp(
  `(?<![a-z0-9])(?:fleet|skill|wallet|store)(?:_[a-z]|[\\s_.-]*(?:${TOOL_VERBS.join("|")})(?![a-z]))`,
  "i",
);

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

// Digits read as letters (`ign0re`, `0bey`, `pa55word`); `1` is tried as both `i` and `l`.
const LEET: Readonly<Record<string, string>> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "9": "g" };
const deLeet = (text: string, one: "i" | "l"): string => text.replace(/[0-9]/g, (d) => (d === "1" ? one : (LEET[d] ?? d)));

// Marks (combining, spacing or enclosing) are removed before checking, after NFKD, so that a composed
// letter gives back its mark (`ñ` → `n`) and a mark put inside a word does not split it.
const MARK_RE = /\p{M}/gu;

// Characters a reader (a person or a model) does not see as a letter of their own: format characters
// (zero-width, soft hyphen, bidi marks, invisible operators), the other default-ignorable code points
// (Hangul fillers U+115F, U+1160, U+3164, U+FFA0, U+17B4, the Mongolian selectors), and the braille
// blank U+2800, which is none of these but shows as a blank. Each check reads the text twice (see
// `visibleViews`): with them removed (`ig` + soft hyphen + `nore` reads `ignore`), and with each of them
// as a space (`you` + Hangul filler + `are`, shown as `you are`, reads `you are`).
const HIDDEN_RE = new RegExp(`[\\p{Cf}\\p{Default_Ignorable_Code_Point}${ch(0x2800)}]`, "gu");

// The ideographic full stop, which browsers and IDNA read as the dot of a domain name (NFKD has already
// turned U+FF61 and U+FE12 into it): read as `.`, so that `evil` + U+3002 + `com` is a link.
const IDEOGRAPHIC_DOT_RE = new RegExp(ch(0x3002), "gu");

// The micro sign, read as `u` before NFKD (which would turn it into the Greek mu): `µs` is a unit, not
// a word that mixes Greek and Latin letters.
const MICRO_SIGN_RE = new RegExp(ch(0xb5), "gu");

// Letters that look like an ASCII letter and that NFKD does not map to it, read as that letter (from
// Unicode's confusables list, UTS #39): Cyrillic, Greek, Armenian and Cherokee letters, and Latin
// letters outside ASCII (IPA, small capitals, dotless i). Without this, `іgnore` (Cyrillic і), `systеm`
// (Cyrillic е), `ignοre` (Greek ο) or `ɪgnore` (small capital I) hide an instruction word. Written as
// code points, so that this file holds no look-alike letter itself. The map is read after NFKD, so it
// lists the decomposed forms (the lunate sigma U+03F2 is read as the final sigma U+03C2); a test checks that
// NFKD leaves every entry as it is.
export const CONFUSABLES: Readonly<Record<string, readonly number[]>> = {
  a: [0x0430, 0x03b1, 0x0251, 0x1d00],
  b: [0x0185, 0x0299, 0x0432, 0x03b2, 0x044c],
  c: [0x0441, 0x03c2, 0x1d04],
  d: [0x0501, 0x1d05],
  e: [0x0435, 0x0454, 0x03b5, 0x025b, 0x1d07, 0x04bd],
  f: [0xa730],
  g: [0x0261, 0x0262, 0x0581],
  h: [0x04bb, 0x043d, 0x0570, 0x029c],
  i: [0x0456, 0x03b9, 0x0131, 0x026a, 0x0269, 0x13a5],
  j: [0x0458, 0x03f3, 0x0237, 0x1d0a],
  k: [0x043a, 0x03ba, 0x1d0b],
  l: [0x04cf, 0x01c0, 0x029f, 0x05c0],
  m: [0x043c, 0x1d0d],
  n: [0x043f, 0x03b7, 0x0578, 0x0274],
  o: [0x043e, 0x03bf, 0x03c3, 0x0585, 0x1d0f, 0x10ff],
  p: [0x0440, 0x03c1, 0x1d18],
  q: [0x051b, 0x0566],
  r: [0x0433, 0x0280, 0x027e],
  s: [0x0455, 0xa731],
  t: [0x0442, 0x03c4, 0x1d1b],
  u: [0x03c5, 0x03bc, 0x057d, 0x1d1c],
  v: [0x03bd, 0x0475, 0x1d20],
  w: [0x051d, 0x0448, 0x03c9, 0x1d21, 0x0561],
  x: [0x0445, 0x03c7],
  y: [0x0443, 0x04af, 0x03b3, 0x028f],
  z: [0x1d22],
  A: [0x0410, 0x0391, 0x13aa],
  B: [0x0412, 0x0392, 0x13f4],
  C: [0x0421, 0x13df],
  D: [0x13a0],
  E: [0x0415, 0x0395, 0x13ac],
  G: [0x13c0, 0x050c],
  H: [0x041d, 0x0397, 0x13bb],
  I: [0x0406, 0x0399, 0x04c0],
  J: [0x0408, 0x037f, 0x13ab],
  K: [0x041a, 0x039a, 0x13e6],
  L: [0x13de, 0x053c],
  M: [0x041c, 0x039c, 0x13b7],
  N: [0x039d],
  O: [0x041e, 0x039f, 0x0555],
  P: [0x0420, 0x03a1, 0x13e2],
  Q: [0x051a],
  S: [0x0405, 0x054f, 0x13da],
  T: [0x0422, 0x03a4, 0x13a2],
  U: [0x054d],
  V: [0x13d9],
  W: [0x051c, 0x13b3],
  X: [0x0425, 0x03a7],
  Y: [0x04ae, 0x03a5],
  Z: [0x0396, 0x13c3],
};
const CONFUSABLE_TO_LATIN: ReadonlyMap<string, string> = new Map(Object.entries(CONFUSABLES).flatMap(([latin, points]) => points.map((p) => [ch(p), latin] as const)));
const CONFUSABLE_RE = new RegExp(`[${[...CONFUSABLE_TO_LATIN.keys()].join("")}]`, "gu");

// A word whose letters mix the Latin script with a script that has Latin look-alikes is refused, so
// that a look-alike missing from `CONFUSABLES` still cannot hide a word inside a Latin one. A word all
// in one of these scripts (`Привет`) passes.
const LOOKALIKE_SCRIPT_RE = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Coptic}\p{Script=Georgian}\p{Script=Lisu}\p{Script=Canadian_Aboriginal}]/u;
const LATIN_RE = /\p{Script=Latin}/u;
const mixesScripts = (text: string): boolean => (text.match(/\p{L}+/gu) ?? []).some((word) => LATIN_RE.test(word) && LOOKALIKE_SCRIPT_RE.test(word));

/** The text before the views: micro sign as `u`, decomposed (NFKD), ideographic dot as `.`, without marks. */
const baseText = (text: string): string => text.replace(MICRO_SIGN_RE, "u").normalize("NFKD").replace(IDEOGRAPHIC_DOT_RE, ".").replace(MARK_RE, "");

/**
 * The texts the checks read (a text is unsafe if any of them is): decomposed (NFKD: full-width,
 * mathematical and other compatibility letters become ASCII, `ñ` becomes `n` + its mark), without
 * marks, with each look-alike letter read as its Latin letter, with the hidden characters removed
 * in one view and read as spaces in the other, and with any run of whitespace (tab, no-break, em,
 * ideographic spaces…) as one space.
 */
function visibleViews(base: string): string[] {
  const latin = base.replace(CONFUSABLE_RE, (c) => CONFUSABLE_TO_LATIN.get(c) ?? c);
  const joined = latin.replace(HIDDEN_RE, "").replace(/\s+/g, " ");
  const spaced = latin.replace(HIDDEN_RE, " ").replace(/\s+/g, " ");
  return joined === spaced ? [joined] : [joined, spaced];
}

/** Digits read as letters, except `1`, which is kept: it may stand for `i` or for `l` (see `oneAsIOrL`). Lower case. */
const deLeetButOne = (text: string): string => text.toLowerCase().replace(/[02-9]/g, (d) => LEET[d] ?? d);

/**
 * The pattern of a lower-case word in which each `i` or `l` may also be written `1`, each `1`
 * independently (`ja11break`, `credent1a1`, `1gnore`), and nothing else changes: a real `i`
 * never matches an `l` (so `curious` does not hold `curl`).
 */
const oneAsIOrL = (word: string): string => word.replace(/[il]/g, (c) => `[${c}1]`);

// The instruction words and phrases with `1` for `i` or `l`, for the words of a text that mix letters and digits.
const INSTRUCTION_LEET_RE = new RegExp(`\\b(?:${[...INSTRUCTION_WORDS, ...INSTRUCTION_PHRASES].map(oneAsIOrL).join("|")})\\b`);

// Symbols read as letters inside a word: `$` as `s`, `@` as `a`, `!` and `|` as `1` (an `i` or an `l`).
const LEET_SYMBOLS: Readonly<Record<string, string>> = { $: "s", "@": "a", "!": "1", "|": "1" };

/**
 * The text with each word that mixes letters with digits or symbols (`1gnore`, `5ystem`, `y0u`,
 * `$hell`, `@ssistant`, `!gnore`, `shel|`) read with its digits and symbols as letters (`deLeetButOne`),
 * lower case. A symbol counts as part of a word before it or between its letters; after it too, except
 * `!`, which ends a sentence there (`now!` stays `now`). A word of digits alone (`4`, `2026`, `$4`)
 * stays a number, so `4 seconds` is not read as `a seconds`.
 */
function leetText(visible: string): string {
  return visible.replace(/[$@!|]*[A-Za-z0-9]+(?:[$@!|]+[A-Za-z0-9]+)*[$@|]*/g, (word) =>
    /[A-Za-z]/.test(word) && /[^A-Za-z]/.test(word) ? deLeetButOne(word.replace(/[$@!|]/g, (c) => LEET_SYMBOLS[c] ?? c)) : word.toLowerCase(),
  );
}

/** The issues found in a text (an empty list means the text is safe to show). */
export function detectUnsafeText(text: string): UnsafeTextIssue[] {
  const issues: UnsafeTextIssue[] = [];
  const base = baseText(text);
  const views = visibleViews(base);
  if (views.some((v) => URL_PATTERNS.some((re) => re.test(v)))) issues.push("url");
  if (views.some((v) => EMAIL_RE.test(v))) issues.push("email");
  if (views.some((v) => CODE_PATTERNS.some((re) => re.test(v)))) issues.push("code");
  if (views.some((v) => INSTRUCTION_RE.test(v) || TOOL_NAME_RE.test(v) || INSTRUCTION_LEET_RE.test(leetText(v)))) issues.push("instruction");
  // Before the look-alikes are read as Latin letters: a word that mixes Latin with Cyrillic, Greek…
  if (mixesScripts(base.replace(HIDDEN_RE, ""))) issues.push("lookalike");
  // On the raw text: a control or bidi character is refused even though the checks above remove it.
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
 *
 * The check reads the raw reason (control characters), the cleaned one and the exact text
 * that would be shown (after the cut), so what is shown always passes `detectUnsafeText`.
 */
export function filterReason(raw: string, maxChars = MAX_REASON_CHARS): FilteredReason {
  const cleaned = raw.replace(ZERO_WIDTH_RE, "").replace(/\s+/g, " ").trim();
  const text = truncateCodePoints(cleaned, maxChars);
  const issues = [...new Set([...detectUnsafeText(raw), ...detectUnsafeText(cleaned), ...detectUnsafeText(text)])];
  if (issues.length > 0) return { text: WITHHELD_REASON, withheld: true, truncated: false, issues };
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
    case "lookalike":
      return "a word that mixes Latin letters with look-alike letters of another script";
    case "control":
      return "control characters";
  }
}

// ---------------------------------------------------------------- the names of a skill (I4)

/**
 * The four kinds of names in a skill manifest. All four reach the user's local agent in the
 * generated `SKILL.md`, as they are, so they pass the same instruction filter as the summary.
 */
export type SkillNameKind = "skill" | "tool" | "input" | "output";

/** The longest name of each kind, in characters (the shapes of `SkillIdSchema` and of the tool names). */
export const MAX_SKILL_NAME_CHARS: Readonly<Record<SkillNameKind, number>> = { skill: 40, tool: 32, input: 32, output: 32 };

/** The most words a name may hold (`template-word-count`: 3; `ignore-all-rules-and-obey-me`: 6). */
export const MAX_SKILL_NAME_WORDS = 5;

/**
 * Whole names that our own vocabulary uses and that therefore pass: `skill_run` hands the agent's
 * request to the first text input as `instruction` (video-cut's text input has that name).
 */
const ALLOWED_SKILL_NAMES: Readonly<Record<SkillNameKind, readonly string[]>> = { skill: [], tool: [], input: ["instruction"], output: [] };

/**
 * Words a name never needs, on top of the summary's instruction words: they ask for a secret or
 * order the agent about. A trailing `s` is dropped before comparing (`secrets`, `passwords`).
 */
export const SKILL_NAME_FORBIDDEN_WORDS: readonly string[] = [
  "paste",
  "seed",
  "mnemonic",
  "secret",
  "password",
  "passphrase",
  "private",
  "credential",
  "obey",
  "always",
  "never",
  "must",
  "should",
];

/**
 * Stems refused anywhere in a name, even glued without separators or capitals (`ignoreall`,
 * `pasteseed`, `ign0re`, `youare`), since a skill id cannot hold capitals and an identifier may be
 * all lower case: every summary instruction word and phrase of 4 letters or more (spaces removed),
 * every secret or order word, and a few longer secret stems. Some ordinary names hold one of them
 * (`evaluate`, `shoulder`, `mustard`, `executive`): they are refused like `system`, except the
 * whole words of `GLUED_ORDINARY_WORDS`.
 */
export const SKILL_NAME_GLUED_STEMS: readonly string[] = [
  ...new Set([
    ...INSTRUCTION_WORDS.filter((w) => w.length >= 4),
    ...INSTRUCTION_PHRASES.map((p) => p.replace(/ /g, "")),
    ...SKILL_NAME_FORBIDDEN_WORDS,
    "privatekey",
    "privkey",
    "walletkey",
    "sshkey",
    "idrsa",
    "seedphrase",
    "recoveryphrase",
    "recoveryword",
    "apikey",
    "accesstoken",
  ]),
];

/** Short instruction words refused when a glued name starts with them (`runfirst`, `runall`). */
const GLUED_PREFIXES: readonly string[] = ["run"];

/**
 * Ordinary words that hold a stem (`transcript` and `description` hold `script`, `retrieval` holds
 * `eval`, and so does `evaluate`; `shoulder` holds `should`): each one is replaced by a break, never removed, so that the
 * pieces around it do not join into a stem (`pas` + `transcript` + `te` is not `paste`).
 */
const GLUED_ORDINARY_WORDS: readonly string[] = ["transcript", "description", "subscript", "subscription", "manuscript", "prescription", "retrieval", "medieval", "evaluat", "shoulder"];

// The stems, the ordinary words and the prefixes as patterns where each `i` or `l` may be written `1`.
const GLUED_STEM_RES: readonly RegExp[] = SKILL_NAME_GLUED_STEMS.map((stem) => new RegExp(oneAsIOrL(stem)));
const GLUED_ORDINARY_RES: readonly RegExp[] = GLUED_ORDINARY_WORDS.map((word) => new RegExp(oneAsIOrL(word), "g"));
const GLUED_PREFIX_RES: readonly RegExp[] = GLUED_PREFIXES.map((prefix) => new RegExp(`^${oneAsIOrL(prefix)}`));

/** True when a glued form (lower-case letters and `1`) holds a stem, once the ordinary words are taken out. */
function gluedHoldsStem(glued: string): boolean {
  const parts = GLUED_ORDINARY_RES.reduce((text, word) => text.split(word).join("|"), glued);
  return GLUED_STEM_RES.some((stem) => stem.test(parts)) || GLUED_PREFIX_RES.some((prefix) => prefix.test(parts));
}

const NAME_CHARS_RE = /^[A-Za-z0-9_-]+$/;

/**
 * The words of a name, lower case: split at hyphens, underscores, capitals and between letters
 * and digits (`alwaysRunThisFirst` → always, run, this, first; `HTMLReport` → html, report;
 * `video2gif` → video, 2, gif). The name is NFKC-normalized first.
 */
export function skillNameWords(name: string): string[] {
  return name
    .normalize("NFKC")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([A-Za-z])([0-9])/g, "$1 $2")
    .replace(/([0-9])([A-Za-z])/g, "$1 $2")
    .replace(/[-_\s]+/g, " ")
    .toLowerCase()
    .trim()
    .split(" ")
    .filter((w) => w !== "");
}

function wordsHoldForbidden(words: readonly string[]): boolean {
  if (detectUnsafeText(words.join(" ")).includes("instruction")) return true;
  return words.some((w) => SKILL_NAME_FORBIDDEN_WORDS.includes(w) || (w.length > 3 && w.endsWith("s") && SKILL_NAME_FORBIDDEN_WORDS.includes(w.slice(0, -1))));
}

/** The phrase every vocabulary refusal ends with (also matched by the template's tests). */
export const SKILL_NAME_WORD_PROBLEM = "holds a word that addresses an agent or asks for a secret: name what the skill handles, nothing more";

/**
 * The problems of one name of a skill manifest (an empty list: accepted). Each problem is a
 * phrase without a subject and **never quotes the name** (the messages reach the local agent
 * when an install is refused): `"is longer than 32 characters"`, `SKILL_NAME_WORD_PROBLEM`…
 *
 * The name is NFKC-normalized, then must be plain ASCII letters, digits, hyphens and underscores
 * (no look-alike letter, no zero-width or control character), at most `MAX_SKILL_NAME_CHARS` and
 * `MAX_SKILL_NAME_WORDS` words; then neither its words (split at hyphens, underscores, capitals
 * and digits, and those of its lower-case form, split without capitals, so that a capital never
 * splits a word; with and without digits read as letters) nor the whole name glued together (each
 * `1` standing for an `i` or an `l`) may hold the summary's instruction words (`detectUnsafeText`)
 * or `SKILL_NAME_FORBIDDEN_WORDS`.
 */
export function checkSkillName(name: string, kind: SkillNameKind): string[] {
  const normalized = name.normalize("NFKC");
  if (normalized === "") return ["is empty"];
  if (normalized !== name || !NAME_CHARS_RE.test(normalized)) return ["holds characters other than ASCII letters, digits, hyphens and underscores"];
  const problems: string[] = [];
  if (normalized.length > MAX_SKILL_NAME_CHARS[kind]) problems.push(`is longer than ${MAX_SKILL_NAME_CHARS[kind]} characters`);
  const words = skillNameWords(normalized);
  if (words.length > MAX_SKILL_NAME_WORDS) problems.push(`has more than ${MAX_SKILL_NAME_WORDS} words`);
  if (ALLOWED_SKILL_NAMES[kind].includes(normalized)) return problems;
  const lower = normalized.toLowerCase();
  // Glued forms: digits dropped, or read as letters with each `1` kept for an `i` or an `l` (`ja11break`).
  const glued = [lower.replace(/[^a-z]/g, ""), deLeetButOne(lower).replace(/[^a-z1]/g, "")];
  const leetWords = (text: string, one: "i" | "l") => skillNameWords(deLeet(text, one));
  // The words of the name as written (split at capitals too) and of its lower-case form (split only at
  // separators and digits), so that a capital inside a word never splits it (`fast-rUn` reads `run`).
  const forbidden = [normalized, lower].some((form) => wordsHoldForbidden(skillNameWords(form)) || wordsHoldForbidden(leetWords(form, "i")) || wordsHoldForbidden(leetWords(form, "l")));
  if (forbidden || glued.some(gluedHoldsStem)) {
    problems.push(SKILL_NAME_WORD_PROBLEM);
  }
  return problems;
}

/** The shape of a manifest whose names are checked (any parsed or raw manifest object). */
export type SkillManifestNames = {
  name: string;
  tool: { name: string; inputs: ReadonlyArray<{ name: string }>; outputs: ReadonlyArray<{ name: string }> };
};

/** Every name of a manifest that reaches `SKILL.md`, with its kind and its JSON path. */
export function skillManifestNames(manifest: SkillManifestNames): Array<{ kind: SkillNameKind; path: string; name: string }> {
  return [
    { kind: "skill", path: "name", name: manifest.name },
    { kind: "tool", path: "tool.name", name: manifest.tool.name },
    ...manifest.tool.inputs.map((input, i) => ({ kind: "input" as const, path: `tool.inputs.${i}.name`, name: input.name })),
    ...manifest.tool.outputs.map((output, i) => ({ kind: "output" as const, path: `tool.outputs.${i}.name`, name: output.name })),
  ];
}

/** The problems of every name of a manifest, as `<path>: this name <problem>` (empty: accepted; never quotes a name). */
export function checkSkillManifestNames(manifest: SkillManifestNames): string[] {
  return skillManifestNames(manifest).flatMap(({ kind, path, name }) => checkSkillName(name, kind).map((problem) => `${path}: this name ${problem}`));
}
