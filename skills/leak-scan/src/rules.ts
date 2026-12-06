/**
 * The detection rules of leak-scan: what counts as a leaked key, token or password in a line of
 * text, and what is only a placeholder. Pure and synchronous: text in, matches out (no file, no
 * clock, no randomness).
 *
 * Each match names a kind (the report's `kind`), a confidence, the span of the value in the line
 * and how many of its first characters are a public prefix of its format (`AKIA`, `ghp_`,
 * `sk_live_`…), the only part an excerpt may show: the rest is always masked (`src/scan.ts`).
 *
 * The rules are text patterns written to find honest mistakes (a key pasted in a config file, a
 * password in a connection string). They do not find everything, and a placeholder that looks
 * random is reported: the person who owns the code reads the report.
 */

export type Confidence = "high" | "medium" | "low";

export const KINDS = [
  "private-key",
  "hedera-der-key",
  "hex-private-key",
  "mnemonic",
  "aws-access-key",
  "github-token",
  "gitlab-token",
  "slack-token",
  "slack-webhook",
  "stripe-key",
  "openai-style-key",
  "google-api-key",
  "npm-token",
  "sendgrid-key",
  "huggingface-token",
  "jwt",
  "url-credentials",
  "env-assignment",
  "high-entropy",
] as const;
export type Kind = (typeof KINDS)[number];

/** A value found in a line: its span `[start, end)`, and how many of its first characters may be shown. */
export type Match = { kind: Kind; confidence: Confidence; start: number; end: number; visible: number; value: string };

// ---------------------------------------------------------------- placeholders

/** Words that mark a value as an example, not a real one. */
const PLACEHOLDER_WORDS = /change[_-]?me|example|dummy|sample|placeholder|replace|redacted|insert[_-]|fake|(?:^|[^a-z])your(?:[^a-z]|$)|your[_-]?(?:api|access|secret|token|key|password|own)/i;
/** Whole values that are a word for the thing, not the thing. */
const PLACEHOLDER_VALUES = new Set(["none", "null", "nil", "undefined", "true", "false", "todo", "tbd", "empty", "unset", "default", "secret", "password", "passwd", "pass", "token", "key", "apikey", "string", "required", "optional", "test", "testing"]);

/**
 * True for an obvious placeholder: empty, a template or variable (`<…>`, `${…}`, `{{…}}`, `$NAME`,
 * `%NAME%`), `xxx`, one repeated character, all zeros (with or without `0x`), dots or stars, or a
 * value holding an example word (`changeme`, `example`, `your_api_key_here`, `fake`…).
 */
export function isPlaceholder(raw: string): boolean {
  const value = raw.trim();
  if (value === "") return true;
  if (/<[^<>]{0,80}>/.test(value) || /\{\{[^{}]*\}\}/.test(value) || /\$\{[^{}]*\}/.test(value)) return true;
  if (/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(value) || /^%[A-Za-z_][A-Za-z0-9_]*%$/.test(value) || /^\[[^\]]*\]$/.test(value)) return true;
  if (/x{3,}|X{3,}/.test(value) || /^(.)\1*$/.test(value)) return true;
  if (/^(?:0x)?0+$/i.test(value) || /^[*.•_#=\s-]+$/.test(value)) return true;
  if (PLACEHOLDER_VALUES.has(value.toLowerCase())) return true;
  return PLACEHOLDER_WORDS.test(value);
}

/** Distinct characters of a text (a real token has many). */
export function distinctChars(text: string): number {
  return new Set(text).size;
}

/** Shannon entropy of a text, in bits per character. */
export function entropy(text: string): number {
  if (text.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const c of text) counts.set(c, (counts.get(c) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / text.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

// ---------------------------------------------------------------- tokens with a known format

type TokenRule = { kind: Kind; re: RegExp; visible: (value: string) => number; real?: (value: string) => boolean };

const fixed = (n: number) => () => n;
const hasLetterAndDigit = (text: string) => /[A-Za-z]/.test(text) && /[0-9]/.test(text);
/** The variable part of a token looks random enough: not a placeholder, at least 6 distinct characters. */
const randomTail = (value: string, prefix: number) => !isPlaceholder(value.slice(prefix)) && distinctChars(value.slice(prefix)) >= 6;

const OPENAI_PREFIX = /^sk-(?:proj-|svcacct-|admin-|ant-[a-z]{3,6}[0-9]{2}-)?/;
const openaiPrefix = (value: string) => OPENAI_PREFIX.exec(value)?.[0].length ?? 3;
const STRIPE_PREFIX = /^[rs]k_(?:live|test)_/;
const DER_PREFIX = /^(?:0x)?/i;

/** Tokens of common providers, by their documented formats. All are high confidence. */
const TOKEN_RULES: readonly TokenRule[] = [
  { kind: "aws-access-key", re: /(?<![A-Za-z0-9])(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}(?![A-Za-z0-9])/g, visible: fixed(4) },
  { kind: "github-token", re: /(?<![A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{36,255}(?![A-Za-z0-9_])/g, visible: fixed(4) },
  { kind: "github-token", re: /(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{22,255}(?![A-Za-z0-9_])/g, visible: fixed(11) },
  { kind: "gitlab-token", re: /(?<![A-Za-z0-9_-])glpat-[A-Za-z0-9_-]{20,64}(?![A-Za-z0-9_-])/g, visible: fixed(6) },
  { kind: "slack-token", re: /(?<![A-Za-z0-9-])xox[abposre]-[A-Za-z0-9-]{10,250}/g, visible: fixed(5) },
  { kind: "slack-webhook", re: /hooks\.slack\.com\/services\/T[A-Z0-9]{6,12}\/B[A-Z0-9]{6,12}\/[A-Za-z0-9]{16,40}(?![A-Za-z0-9])/g, visible: fixed(25) },
  { kind: "stripe-key", re: /(?<![A-Za-z0-9_])[rs]k_(?:live|test)_[A-Za-z0-9]{16,247}(?![A-Za-z0-9_])/g, visible: (v) => STRIPE_PREFIX.exec(v)?.[0].length ?? 3 },
  { kind: "openai-style-key", re: /(?<![A-Za-z0-9_-])sk-(?:proj-|svcacct-|admin-|ant-[a-z]{3,6}[0-9]{2}-)?[A-Za-z0-9_-]{32,250}(?![A-Za-z0-9_-])/g, visible: openaiPrefix, real: (v) => hasLetterAndDigit(v.slice(openaiPrefix(v))) },
  { kind: "google-api-key", re: /(?<![A-Za-z0-9_-])AIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g, visible: fixed(4) },
  { kind: "npm-token", re: /(?<![A-Za-z0-9_])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9_])/g, visible: fixed(4) },
  { kind: "sendgrid-key", re: /(?<![A-Za-z0-9_-])SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g, visible: fixed(3) },
  { kind: "huggingface-token", re: /(?<![A-Za-z0-9_])hf_[A-Za-z]{34,40}(?![A-Za-z0-9_])/g, visible: fixed(3) },
  // Hedera private keys in DER: ED25519 (302e…) and ECDSA secp256k1 (3030…), the prefix is the algorithm, the last 64 hex the key.
  {
    kind: "hedera-der-key",
    re: /(?<![0-9A-Za-z])(?:0x)?(?:302e020100300506032b657004220420|3030020100300706052b8104000a04220420)[0-9a-f]{64}(?![0-9A-Za-z])/gi,
    visible: (v) => (DER_PREFIX.exec(v)?.[0].length ?? 0) + 4,
    real: (v) => !isPlaceholder(v.slice(-64)) && distinctChars(v.slice(-64)) >= 8,
  },
  // A signed token whose header and claims are JSON (`eyJ` is the start of `{"` in base64url).
  { kind: "jwt", re: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,2048}\.eyJ[A-Za-z0-9_-]{10,4096}\.[A-Za-z0-9_-]{16,1024}(?![A-Za-z0-9_-])/g, visible: fixed(3) },
];

const CONFIDENCE_OF_TOKEN: Partial<Record<Kind, Confidence>> = { jwt: "medium" };

/** The provider tokens of a line. */
export function tokenMatches(line: string): Match[] {
  const found: Match[] = [];
  for (const rule of TOKEN_RULES) {
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(line); m !== null; m = rule.re.exec(line)) {
      const value = m[0];
      const visible = rule.visible(value);
      if (!randomTail(value, visible)) continue;
      if (rule.real !== undefined && !rule.real(value)) continue;
      found.push({ kind: rule.kind, confidence: CONFIDENCE_OF_TOKEN[rule.kind] ?? "high", start: m.index, end: m.index + value.length, visible, value });
    }
  }
  return found;
}

// ---------------------------------------------------------------- private key blocks (several lines)

/** The first line of a private key block, in any of its forms (RSA, EC, DSA, OpenSSH, PKCS#8, encrypted, PGP). */
export const PEM_BEGIN = /-{5}BEGIN ([A-Z0-9 ]{0,40})PRIVATE KEY( BLOCK)?-{5}/;
/** Its last line. */
export const PEM_END = /-{5}END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-{5}/;
/** A key body has at least this many base64 characters (a truncated example `MIIE...` has fewer). */
export const PEM_MIN_BODY = 64;
/** How many lines after its first line a block may take. */
export const PEM_MAX_LINES = 400;

/** The base64 characters of a block's body: escaped line breaks (a key inside a JSON string) and spaces removed. */
export function pemBodyChars(text: string): number {
  return (text.replace(/\\[nr]/g, "").match(/[A-Za-z0-9+/=]/g) ?? []).length;
}

// ---------------------------------------------------------------- credentials in a connection string

const URL_CREDENTIALS = /(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]{1,30}):\/\/([^\s:/?#@'"`<>]{0,128}):([^\s/?#@'"`<>]{1,256})@[^\s/?#'"`<>]{1,253}/g;

/** Passwords in `scheme`, `//user:password@host` connection strings (databases, queues, mail). */
export function urlCredentialMatches(line: string): Match[] {
  const found: Match[] = [];
  URL_CREDENTIALS.lastIndex = 0;
  for (let m = URL_CREDENTIALS.exec(line); m !== null; m = URL_CREDENTIALS.exec(line)) {
    const [, scheme = "", user = "", password = ""] = m;
    if (isPlaceholder(password) || password.length < 3) continue;
    const start = m.index + scheme.length + 3 + user.length + 1;
    found.push({ kind: "url-credentials", confidence: "medium", start, end: start + password.length, visible: 0, value: password });
  }
  return found;
}

// ---------------------------------------------------------------- names of variables

/** The lower-case parts of a name: `DB_PASSWORD` → db, password; `apiKey` → api, key; `my-app.secretKey` → my, app, secret, key. */
export function nameParts(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((p) => p !== "");
}

const SECRET_ENDINGS = ["key", "secret", "token", "password", "passwd", "passphrase"];
const PASSWORD_PARTS = new Set(["password", "passwd", "pwd", "passphrase"]);
/** Short forms that name a password only as the last part (`DB_PASS`, `smtpPw`), never `passThrough`. */
const PASSWORD_LAST_PARTS = new Set(["pass", "pw"]);
/** Ordinary words that end like a secret name. */
const NOT_SECRET_WORDS = new Set(["monkey", "turkey", "hockey", "jockey", "donkey", "whiskey", "hotkey", "passkey", "turnkey", "keykey"]);
/** Parts of a name that say its value is about a secret, not the secret (`TOKEN_URL`, `KEY_FILE`, `passwordMinLength`). */
const NOT_SECRET_PARTS = new Set([
  "id", "ids", "name", "names", "path", "paths", "file", "files", "filename", "dir", "url", "urls", "uri", "endpoint", "host", "port",
  "type", "types", "kind", "length", "len", "size", "count", "max", "min", "limit", "ttl", "expiry", "expires", "expiration", "timeout",
  "header", "headers", "field", "fields", "prefix", "suffix", "format", "algorithm", "alg", "hash", "public", "pub", "label", "version",
  "column", "index", "regex", "pattern", "placeholder", "hint", "description", "help", "text", "title", "message", "error", "input",
  "button", "class", "style", "policy", "mode", "env", "var", "location", "rotation", "enabled", "required", "valid", "validator",
  "schema", "sort", "order", "event", "events", "map", "cache", "storage", "slot", "lookup", "param", "params", "query", "cookie",
  "attribute", "attr", "prop", "props", "selector", "ref", "store",
]);
/** Parts that name a seed phrase. */
const MNEMONIC_PARTS = new Set(["mnemonic", "seed", "seedphrase", "phrase", "recovery"]);
/** Parts that say a 32-byte hex value is a private key. */
const PRIVATE_KEY_PARTS = new Set(["priv", "private", "privkey", "privatekey", "secret", "secretkey", "signer", "signing", "operator", "deployer", "wallet", "mnemonic", "seed", "pk", "sk"]);
/** Parts that say a hex value is not a secret (hashes, addresses, ids). */
const PUBLIC_HEX_PARTS = new Set([
  "pub", "public", "pubkey", "publickey", "hash", "digest", "root", "salt", "nonce", "topic", "tx", "txid", "block", "address", "addr",
  "sha", "checksum", "commit", "selector", "event", "keccak", "merkle", "leaf", "proof", "storage", "slot", "cache", "id", "uuid",
  "signature", "sig", "code", "data", "bytecode", "init", "integrity", "etag", "rev", "revision", "fingerprint", "cid", "ipfs",
  "image", "img", "icon", "logo", "avatar", "font", "svg", "png", "src", "href",
]);

/** `password`, `secret`, `token` or `key` in a name, as a whole part or at its end (`apiKey`, `DB_PASSWORD`, `clientsecret`), unless a part says it is about the secret. */
export function secretName(name: string): "password" | "secret" | null {
  const parts = nameParts(name);
  if (parts.length === 0 || parts.some((p) => NOT_SECRET_PARTS.has(p))) return null;
  if (parts.some((p) => PASSWORD_PARTS.has(p) || p.endsWith("password") || p.endsWith("passwd") || p.endsWith("passphrase")) || PASSWORD_LAST_PARTS.has(parts.at(-1) ?? "")) return "password";
  if (parts.some((p) => !NOT_SECRET_WORDS.has(p) && SECRET_ENDINGS.some((e) => p === e || p === `${e}s` || p.endsWith(e)))) return "secret";
  return null;
}

/** The kind of name before a hex value: a private key's, a public value's, or neither. */
export function hexKeyName(name: string): "private" | "public" | null {
  const parts = nameParts(name);
  if (parts.some((p) => PUBLIC_HEX_PARTS.has(p) || p.endsWith("hash") || p.endsWith("address"))) return "public";
  if (parts.some((p) => PRIVATE_KEY_PARTS.has(p))) return "private";
  return null;
}

// ---------------------------------------------------------------- 64-hex private keys

const HEX_64 = /(?<![0-9A-Za-z])(?:0x)?[0-9a-fA-F]{64}(?![0-9A-Za-z])/g;
/** The name just before a value: `PRIVATE_KEY=`, `privateKey: "`, `new Wallet("`. */
const NAME_BEFORE = /([A-Za-z_$][A-Za-z0-9_$.-]{0,63})[\s"'`]*(?:=>|:=|=|:|\(|,)?[\s"'`(]*$/;

/** A 32-byte hex value right after a private key's name (`PRIVATE_KEY=0x…`, `new Wallet("0x…")`), never after a hash's or an address's. */
export function hexKeyMatches(line: string): Match[] {
  const found: Match[] = [];
  HEX_64.lastIndex = 0;
  for (let m = HEX_64.exec(line); m !== null; m = HEX_64.exec(line)) {
    const name = NAME_BEFORE.exec(line.slice(Math.max(0, m.index - 80), m.index))?.[1];
    if (name === undefined || hexKeyName(name) !== "private" || isPlaceholder(m[0])) continue;
    if (distinctChars(m[0].replace(/^0x/i, "")) < 8) continue;
    found.push({ kind: "hex-private-key", confidence: "high", start: m.index, end: m.index + m[0].length, visible: 0, value: m[0] });
  }
  return found;
}

// ---------------------------------------------------------------- assignments

/**
 * `NAME = value`, `NAME: value`, `"name": "value"`, `name := "value"`, `api_key: str = "value"`: an
 * optional quote around the name, an operator (with an optional type before `=`), then a quoted
 * value (group 4, its quote in group 3) or the start of a bare one (group 5).
 */
const ASSIGNMENT = /(?<![A-Za-z0-9_$.])(["'`]?)([A-Za-z_$][A-Za-z0-9_.$-]{0,79})\1[ \t]*(?::[ \t]*[A-Za-z_][A-Za-z0-9_.[\]|, <>]{0,40}?[ \t]*=(?![=>~])|=>|:=|=(?![=>~])|:(?![:=]))[ \t]*(?:(["'`])((?:\\.|(?!\3)[^\\\r\n]){0,512})\3|([^\s"'`,;)}\]]))/g;

/** Bare values that are types or keywords of a language, never a password (`password: string`). */
const TYPE_WORDS = new Set(["string", "number", "boolean", "bool", "any", "unknown", "str", "int", "bytes", "object", "secretstr", "secretstring", "optional", "required"]);

/** Lower-case words joined by `-`, `_`, `.`, `:` or `/`, with few digits: a name or a path, not a secret (`users:v2:list`). */
const WORDY = /^[a-z]+(?:[-_.:/][a-z0-9]+)*$/;
const isWordy = (v: string) => WORDY.test(v) && (v.match(/[0-9]/g)?.length ?? 0) <= 3;
/**
 * An identifier made of words, without digits: camelCase or PascalCase with humps of 3 letters or
 * more (`createdAt` has `At`: 2 is allowed last), or CONSTANT_CASE (`createdAt`, `TokenResponse`,
 * `BEARER_TOKEN`). Random letters (`KbQmZcGhaTxJ`) are not.
 */
const isIdentifier = (v: string) => /^(?:[a-z]{2,}|[A-Z][a-z]{2,})(?:[A-Z][a-z]{2,})*(?:[A-Z][a-z])?$|^[A-Z]{2,}(?:_[A-Z]{2,})*$/.test(v);
/** Code rather than a literal, in a bare value: a call, an index, an object, a member (`user.token`), a trailing comma. */
const isCode = (v: string) => /[([{]/.test(v) || /[,;]$/.test(v) || /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+$/.test(v);

/** A reference to a value kept elsewhere, not a value: the process environment, `os.environ[...]`, `env(...)`, a path, a link, a number, an address. */
function isReference(v: string): boolean {
  return (
    /^(?:process\.env|import\.meta\.env|os\.environ|os\.getenv|env\(|ENV\[|System\.getenv|getenv|config\.|settings\.|secrets\.|vault:|ssm:|arn:|projects\/)/i.test(v) ||
    /^(?:\.{1,2}\/|~\/|\/[A-Za-z0-9_.-]+\/)/.test(v) ||
    /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(v) ||
    /^[A-Za-z0-9_.-]+\.(?:pem|key|crt|cer|p12|pfx|json|ya?ml|txt|env|conf|cfg|ini|toml|js|ts|py)$/i.test(v) ||
    /^[0-9]+(?:\.[0-9]+)?$/.test(v) ||
    /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/.test(v)
  );
}

/** A value that looks like a secret of a `KEY`, `SECRET` or `TOKEN` name: long enough, not a name, mixed or random. */
function looksSecret(v: string): boolean {
  if (v.length < 8 || v.length > 512 || /\s/.test(v) || isWordy(v) || isIdentifier(v)) return false;
  return hasLetterAndDigit(v) || (v.length >= 16 && entropy(v) >= 3);
}

/** A value of a password's name: any literal of 6 characters or more that is not a word for a type. */
function looksPassword(v: string): boolean {
  return v.length >= 6 && v.length <= 512 && !TYPE_WORDS.has(v.toLowerCase());
}

/** A long random-looking string: base64 or hex, mixed characters, high entropy. */
function looksRandom(v: string): boolean {
  if (v.length < 20 || v.length > 512 || !/^[A-Za-z0-9+/=_-]+$/.test(v)) return false;
  if (/^sha[0-9]{1,3}-/.test(v) || isWordy(v)) return false;
  const hex = v.replace(/^0x/i, "");
  if (/^[0-9a-fA-F]+$/.test(hex)) return hex.length >= 32 && hex.length !== 40 && entropy(hex) >= 3;
  if (!/[a-z]/.test(v) || !/[A-Z]/.test(v)) return false;
  return /[0-9]/.test(v) ? entropy(v) >= 4 : v.length >= 32 && entropy(v) >= 4.3;
}

const MNEMONIC_VALUE = /^[a-z]{3,8}(?: [a-z]{3,8}){11,23}$/;
/** A comment at the end of a line (`# …`, `// …`), after a space. */
const TRAILING_COMMENT = /\s+(?:#|\/\/).*$/;
/** What may stand before the name of a whole-line assignment. */
const LINE_PREFIX = /^(?:export|set|readonly|declare|-)\s+/;

/**
 * The secrets assigned to a name in a line: a `KEY`, `SECRET`, `TOKEN` or `PASSWORD` name with a
 * literal value (`env-assignment`), a seed phrase (`mnemonic`), or any name with a long random
 * string (`high-entropy`, low confidence). A bare (unquoted) value counts only when the
 * assignment is the whole line (env files, YAML, shell): it is then the rest of the line, less a
 * trailing comment, and never code (`token: user.token`, `key: keys[0],`).
 */
export function assignmentMatches(line: string): Match[] {
  const found: Match[] = [];
  const lineStart = line.length - line.trimStart().length;
  ASSIGNMENT.lastIndex = 0;
  for (let m = ASSIGNMENT.exec(line); m !== null; m = ASSIGNMENT.exec(line)) {
    const name = m[2] ?? "";
    const parts = nameParts(name);
    const mnemonicName = parts.some((p) => MNEMONIC_PARTS.has(p));
    const quoted = m[4] !== undefined;
    let value: string;
    let start: number;
    if (quoted) {
      value = m[4] as string;
      start = m.index + m[0].length - value.length - 1;
    } else {
      start = m.index + m[0].length - 1;
      if (line.slice(lineStart, m.index).replace(LINE_PREFIX, "").trim() !== "") continue;
      value = line.slice(start).replace(TRAILING_COMMENT, "").trimEnd();
      if (isCode(value) || (/\s/.test(value) && !(mnemonicName && MNEMONIC_VALUE.test(value)))) continue;
      ASSIGNMENT.lastIndex = line.length;
    }
    if (value === "" || isPlaceholder(value) || isReference(value)) continue;
    const kindOfName = secretName(name);
    if (mnemonicName && MNEMONIC_VALUE.test(value)) {
      found.push({ kind: "mnemonic", confidence: "high", start, end: start + value.length, visible: 0, value });
    } else if (kindOfName === "password" ? looksPassword(value) : kindOfName === "secret" && looksSecret(value)) {
      found.push({ kind: "env-assignment", confidence: "medium", start, end: start + value.length, visible: 0, value });
    } else if (kindOfName === null && quoted && hexKeyName(name) !== "public" && !parts.some((p) => NOT_SECRET_PARTS.has(p)) && looksRandom(value)) {
      found.push({ kind: "high-entropy", confidence: "low", start, end: start + value.length, visible: 0, value });
    }
  }
  return found;
}
