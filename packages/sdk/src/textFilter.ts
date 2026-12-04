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

function gluedHoldsStem(glued: string): boolean {
  const parts = GLUED_ORDINARY_WORDS.reduce((text, word) => text.split(word).join("|"), glued);
  return SKILL_NAME_GLUED_STEMS.some((stem) => parts.includes(stem)) || GLUED_PREFIXES.some((prefix) => parts.startsWith(prefix));
}

// Digits read as letters (`ign0re`, `0bey`, `pa55word`); `1` is tried as both `i` and `l`.
const LEET: Readonly<Record<string, string>> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "9": "g" };
const deLeet = (text: string, one: "i" | "l"): string => text.replace(/[0-9]/g, (d) => (d === "1" ? one : (LEET[d] ?? d)));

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
 * and digits, with and without digits read as letters) nor the whole name glued together may hold
 * the summary's instruction words (`detectUnsafeText`) or `SKILL_NAME_FORBIDDEN_WORDS`.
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
  const glued = [lower.replace(/[^a-z]/g, ""), deLeet(lower, "i").replace(/[^a-z]/g, ""), deLeet(lower, "l").replace(/[^a-z]/g, "")];
  const leetWords = (one: "i" | "l") => skillNameWords(deLeet(normalized, one));
  if (wordsHoldForbidden(words) || wordsHoldForbidden(leetWords("i")) || wordsHoldForbidden(leetWords("l")) || glued.some(gluedHoldsStem)) {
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
