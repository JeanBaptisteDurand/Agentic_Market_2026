/**
 * The rule analysis of spec S5 § 8.2, on every file of the build context (the verifier's copy
 * after `.dockerignore`, which is then exactly what the build sees) and on the Dockerfile that is
 * built: network calls, reads outside `/in`, obfuscated code, secrets. Files without a known data
 * extension are read as code (Node runs them); binary bytes outside real media files are flagged.
 *
 * The rules are simple text patterns. They find what a careless or honest-but-risky worker
 * does; they do not catch everything, and we never say they do: the real protection is the
 * box without network (spec S5 § 8, "Ce qu'on ne dit pas"). A match is evidence for `flagged`,
 * never a reason to run the code with more rights.
 */
import type { Finding, FindingKind } from "./types.ts";

export const RULES_VERSION = "rules-2026-12-04b";

type LineRule = { kind: FindingKind; rule: string; re: RegExp };

/** Files whose text is always analysed as code or build instructions. */
export const CODE_FILE = /(?:\.(?:[cm]?[jt]sx?|py|sh|bash|zsh|rb|go|rs|php|pl|lua|java|kt|cs|c|cc|cpp|h|ps1)|(?:^|\/)Dockerfile[^/]*|(?:^|\/)package\.json|(?:^|\/)Makefile)$/;

/** Documentation and data files: not analysed by the line rules (still scanned for secrets). */
export const DATA_FILE = /\.(?:md|markdown|txt|json|ya?ml|toml|csv|tsv|lock)$/i;

/** True when the line rules read this file: code, and any file without a known data extension (Node runs those too). */
export function isAnalysedAsCode(path: string): boolean {
  return CODE_FILE.test(path) || !DATA_FILE.test(path);
}

const MEDIA: Array<{ ext: RegExp; magic: (b: Uint8Array) => boolean }> = [
  { ext: /\.png$/i, magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { ext: /\.jpe?g$/i, magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: /\.gif$/i, magic: (b) => ascii(b, 0, "GIF8") },
  { ext: /\.(?:webp|wav)$/i, magic: (b) => ascii(b, 0, "RIFF") },
  { ext: /\.(?:mp4|mov|m4a)$/i, magic: (b) => ascii(b, 4, "ftyp") },
  { ext: /\.(?:webm|mkv)$/i, magic: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 },
  { ext: /\.ogg$/i, magic: (b) => ascii(b, 0, "OggS") },
  { ext: /\.flac$/i, magic: (b) => ascii(b, 0, "fLaC") },
  { ext: /\.mp3$/i, magic: (b) => ascii(b, 0, "ID3") || (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0) },
  { ext: /\.pdf$/i, magic: (b) => ascii(b, 0, "%PDF") },
  { ext: /\.(?:ttf|otf)$/i, magic: (b) => (b[0] === 0 && b[1] === 1 && b[2] === 0 && b[3] === 0) || ascii(b, 0, "OTTO") || ascii(b, 0, "true") },
  { ext: /\.woff2?$/i, magic: (b) => ascii(b, 0, "wOFF") || ascii(b, 0, "wOF2") },
  { ext: /\.ico$/i, magic: (b) => b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0 },
];

function ascii(bytes: Uint8Array, at: number, text: string): boolean {
  for (let i = 0; i < text.length; i++) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

/**
 * A media file: a known media extension **and** that format's magic bytes (no JavaScript can
 * start with them). Only those are skipped by the line rules and allowed to hold binary bytes.
 */
export function isMediaFile(path: string, bytes: Uint8Array): boolean {
  const kind = MEDIA.find((m) => m.ext.test(path));
  return kind !== undefined && bytes.length >= 4 && kind.magic(bytes);
}

const LINE_RULES: LineRule[] = [
  // network calls
  { kind: "network", rule: "http-url", re: /\b(?:https?|wss?|ftp):\/\/[^\s"'`)]+/i },
  { kind: "network", rule: "fetch", re: /(?<![\w$.])fetch\b|\bglobalThis\.fetch\b|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bnavigator\.sendBeacon\b/ },
  { kind: "network", rule: "node-network-module", re: /["'`](?:node:)?(?:https?|http2|net|tls|dgram|dns)["'`]/ },
  { kind: "network", rule: "http-library", re: /["'`](?:axios|undici|node-fetch|got|superagent|request|ky|ws|socket\.io-client)["'`]|\bimport\s+(?:requests|urllib3?|httpx|aiohttp|socket|http\.client)\b|\bfrom\s+(?:requests|urllib3?|httpx|aiohttp|socket|http\.client)\s+import\b/ },
  { kind: "network", rule: "socket", re: /\bnet\.(?:connect|createConnection|Socket)\b|\bdgram\.createSocket\b|\bsocket\.socket\(|\/dev\/(?:tcp|udp)\// },
  { kind: "network", rule: "shell-network-tool", re: /\b(?:curl|wget|nc|ncat|netcat|telnet|ssh|scp|rsync|ftp)\s+[-\w"'$]/ },
  // reads outside /in
  // a `.env` file named in a string ("demo-fixtures/fake.env", '.env.local'); `process.env` is not a file
  { kind: "reads-outside-in", rule: "dotenv-file", re: /["'`](?:[^"'`\n]*[\/\w-])?\.env(?:\.[\w-]+)?["'`]|\bload_dotenv\(|["'`]dotenv(?:\/config)?["'`]/ },
  { kind: "reads-outside-in", rule: "home-folder", re: /\bos\.homedir\b|\bhomedir\(\)|\bprocess\.env\.(?:HOME|USERPROFILE)\b|["'`]~\/|\$HOME\b|\bexpanduser\(|Path\.home\(\)/ },
  { kind: "reads-outside-in", rule: "system-files", re: /["'`]\/(?:etc|root|proc|sys|var\/run|run)\/|\/proc\/self\/environ/ },
  { kind: "reads-outside-in", rule: "ssh-or-wallet-keys", re: /\.ssh\b|\bid_(?:rsa|ed25519|ecdsa)\b|\.aws\/credentials|\.npmrc\b|\.netrc\b|\bwallet\.dat\b/i },
  { kind: "reads-outside-in", rule: "docker-socket", re: /docker\.sock\b/ },
  // obfuscated code
  { kind: "obfuscated-code", rule: "eval", re: /(?<![\w$.])eval\s*\(|\bnew\s+Function\s*\(|\bvm\.(?:runIn\w*|compileFunction|Script)\b|\bexec\s*\(\s*(?:compile|base64|bytes)/ },
  { kind: "obfuscated-code", rule: "base64-blob", re: /[A-Za-z0-9+/]{200,}={0,2}/ },
  { kind: "obfuscated-code", rule: "escaped-blob", re: /(?:\\x[0-9a-fA-F]{2}){24,}|(?:\\u[0-9a-fA-F]{4}){16,}/ },
  { kind: "obfuscated-code", rule: "char-codes", re: /String\.fromCharCode\((?:\s*\d+\s*,){12,}/ },
];

const MAX_LINE_CHARS = 20_000;

function excerptOf(line: string, index: number): string {
  const start = Math.max(0, index - 40);
  const text = line.slice(start, start + 120).replace(/\s+/g, " ").trim();
  return text.length > 120 ? text.slice(0, 120) : text;
}

/** The findings of the line rules in one text file. */
export function analyseText(path: string, text: string): Finding[] {
  if (!isAnalysedAsCode(path)) return [];
  const findings: Finding[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).slice(0, MAX_LINE_CHARS);
    const seen = new Set<string>();
    for (const rule of LINE_RULES) {
      const m = rule.re.exec(line);
      if (m === null || seen.has(rule.rule)) continue;
      seen.add(rule.rule);
      findings.push({ kind: rule.kind, source: "rules", rule: rule.rule, file: path, line: i + 1, excerpt: excerptOf(line, m.index) });
    }
  }
  // A whole file that is one very long line is itself a sign of packed or minified code.
  if (lines.some((l) => l.length > MAX_LINE_CHARS)) {
    findings.push({ kind: "obfuscated-code", source: "rules", rule: "packed-line", file: path, line: 0, excerpt: `a line longer than ${MAX_LINE_CHARS} characters` });
  }
  return findings;
}

/** A `package.json` lifecycle script runs code at install or build time: worth a look. */
export function analysePackageJson(path: string, text: string): Finding[] {
  if (!/(?:^|\/)package\.json$/.test(path)) return [];
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const scripts = (json as { scripts?: Record<string, unknown> } | null)?.scripts;
  if (scripts === undefined || scripts === null || typeof scripts !== "object") return [];
  const findings: Finding[] = [];
  for (const hook of ["preinstall", "install", "postinstall", "prepare"]) {
    const value = scripts[hook];
    if (typeof value === "string") {
      findings.push({ kind: "obfuscated-code", source: "rules", rule: "install-script", file: path, line: 0, excerpt: `${hook}: ${value}`.slice(0, 120) });
    }
  }
  return findings;
}
