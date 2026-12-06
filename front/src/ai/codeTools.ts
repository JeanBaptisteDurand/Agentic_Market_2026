// Les outils de lecture du code, comme ceux des assistants de code du terminal (JB, 5/12, 23 h : « notre chat, exactement
// comme si c'était Claude Code ou OpenCode, en ligne ») : `list_files`, `glob` (des fichiers par motif), `grep` (un
// texte ou une expression régulière dans les fichiers, avec le fichier et la ligne) et `read_file` avec une plage de
// lignes. Ils lisent le dossier du visiteur dans son navigateur : la poignée en écriture (Chrome, Edge) ou le dossier
// lu en mémoire (les autres navigateurs), avec les mêmes filtres que partout (pas de `node_modules`, `.git`, dossiers
// à point, fichiers de verrouillage, secrets, binaires). Rien ne sort du navigateur, sauf scellé avec la question.
// Tests : test/codeTools.test.ts.
import { FILES_MAX, FILE_MAX_BYTES, SKIP_LABEL, relativePath, sizeText, type Folder, type SkipReason } from "@/ai/folder";
import { checkPath, listTree, readAt, type ReadResult, type WsDir } from "@/ai/workspace";
import type { ToolSpec } from "@/ai/tools";

/** Au plus tant de chemins rendus par `glob`. */
export const GLOB_MAX = 200;
/** Au plus tant de lignes rendues par `grep`, et par fichier. */
export const GREP_MAX = 100;
export const GREP_PER_FILE = 20;
/** Une ligne trouvée est coupée à tant de caractères ; une ligne plus longue que `GREP_LINE_SCAN` n'est lue qu'au début. */
export const GREP_LINE_CHARS = 200;
export const GREP_LINE_SCAN = 4000;
/** Une expression régulière (pas un texte exact) ne lit que tant de caractères de chaque ligne : une borne au pire cas. */
export const GREP_REGEX_SCAN = 1000;
/** `read_file` sans `limit` : tant de lignes au plus. */
export const READ_DEFAULT_LINES = 400;
/** Un motif ou une expression de plus de tant de caractères est refusé. */
const PATTERN_MAX = 300;
/**
 * glob et grep cherchent jusqu'à tant de fichiers dans le dossier en écriture (le plafond de 300 est celui du contexte
 * scellé, pas de la recherche) ; au-delà, et pour tout fichier lu seulement en partie, le résultat le dit (revue de #128).
 */
export const SEARCH_FILES_MAX = 3000;
/** Au plus tant de noms de fichiers lus en partie, cités dans un résultat. */
const PARTLY_NAMED = 8;

/** Ce que les outils lisent : le dossier en écriture ou le dossier lu en mémoire. */
export type FileSource = {
  /** Le nom du dossier. */
  name: string;
  writable: boolean;
  /** Le plafond de fichiers de `list` (au-delà : `skipped["too-many"]`). */
  max: number;
  /** Les fichiers texte possibles, par ordre de chemin. */
  list(): Promise<{ files: Array<{ path: string; size: number }>; skipped: Partial<Record<SkipReason, number>>; cut: boolean }>;
  read(path: unknown): Promise<ReadResult>;
};

/**
 * Un chemin donné avec le nom du dossier en tête (« proj/src/a.ts », comme le voit le visiteur) vaut le chemin relatif
 * (« src/a.ts ») quand celui-ci seul n'existe pas : le modèle reprend souvent le nom du dossier (revue de #128, F3).
 */
const withoutRoot = (name: string, p: string): string | null => (name && p.startsWith(`${name}/`) && p.length > name.length + 1 ? p.slice(name.length + 1) : null);

/** La poignée en écriture (src/ai/workspace.ts). */
export function dirSource(root: WsDir): FileSource {
  return {
    name: root.name,
    writable: true,
    max: SEARCH_FILES_MAX,
    list: () => listTree(root, SEARCH_FILES_MAX),
    read: async (p) => {
      const r = await readAt(root, p);
      const c = checkPath(p);
      const bare = !r.ok && c.ok && /does not exist$/.test(r.error) ? withoutRoot(root.name, c.path) : null;
      return bare ? readAt(root, bare) : r;
    },
  };
}

/** Le dossier lu en mémoire (un navigateur sans écriture) : ses fichiers gardés, rien d'autre. */
export function folderSource(f: Folder): FileSource {
  // readFolder garde le nom du dossier en tête de chaque chemin (pas un instantané du dossier en écriture, déjà relatif)
  const rel = (p: string) => relativePath(f, p);
  const byPath = new Map(f.files.map((x) => [rel(x.path), x] as const));
  return {
    name: f.name,
    writable: false,
    max: FILES_MAX,
    list: async () => ({ files: [...byPath.entries()].map(([path, x]) => ({ path, size: x.size })).sort((a, b) => a.path.localeCompare(b.path)), skipped: f.skipped, cut: false }),
    read: async (raw) => {
      const c = checkPath(raw);
      if (!c.ok) return c;
      const bare = withoutRoot(f.name, c.path);
      const path = byPath.has(c.path) || bare === null ? c.path : bare;
      const x = byPath.get(path);
      if (!x) return { ok: false, error: `${c.path} does not exist in the folder as the browser read it` };
      return { ok: true, path, text: x.text, size: x.size, truncated: x.truncated };
    },
  };
}

// ---------------------------------------------------------------- les motifs

/**
 * Un motif de fichiers en expression régulière : `**` (tous les dossiers), `*` (dans un nom), `?`, `{a,b}`, `[abc]`.
 * Un motif sans « / » vaut pour le nom du fichier à toute profondeur (comme ripgrep et .gitignore) : `*.ts`
 * trouve `src/a.ts`.
 */
export function globToRegExp(pattern: string): RegExp {
  const p = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const anyDepth = !p.includes("/");
  let re = "";
  let braces = 0;
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === "*") {
      if (p[i + 1] === "*") {
        // `**/` : zéro ou plusieurs dossiers ; `**` à la fin : tout
        if (p[i + 2] === "/") { re += "(?:[^/]+/)*"; i += 2; } else { re += ".*"; i += 1; }
      } else re += "[^/]*";
    } else if (ch === "?") re += "[^/]";
    else if (ch === "{") { braces++; re += "(?:"; }
    else if (ch === "}" && braces > 0) { braces--; re += ")"; }
    else if (ch === "," && braces > 0) re += "|";
    else if (ch === "[") {
      const end = p.indexOf("]", i + 1);
      if (end < 0) re += "\\[";
      else { const body = p.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\"); re += `[${body}]`; i = end; }
    } else re += ch.replace(/[.+^$()|\\]/g, "\\$&");
  }
  while (braces-- > 0) re += ")";
  return new RegExp(anyDepth ? `(?:^|/)${re}$` : `^${re}$`);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const parseArgs = (raw: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(raw || "{}") as unknown;
    return isObj(v) ? v : {};
  } catch {
    return {};
  }
};
const out = (v: unknown) => JSON.stringify(v);
/** Un entier positif, donné en nombre ou en texte (« 10 ») ; null sinon. */
const int = (v: unknown): number | null => {
  const n = typeof v === "string" && /^\d{1,7}$/.test(v.trim()) ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 ? n : null;
};
/** Un sous-dossier facultatif (`path`), propre : "" pour tout le dossier (aussi « / », « ./ » et le nom du dossier). */
function scopeOf(raw: unknown, src: FileSource, files: ReadonlyArray<{ path: string }>): { ok: true; prefix: string } | { ok: false; error: string } {
  const t = typeof raw === "string" ? raw.trim().replace(/\\/g, "/").replace(/\/+$/, "").replace(/^\.\/+/, "") : raw;
  if (t === undefined || t === null || t === "" || t === "." || t === "/" || t === src.name) return { ok: true, prefix: "" };
  const c = checkPath(t);
  if (!c.ok) return c;
  const prefix = `${c.path}/`;
  // « proj/src » quand le dossier s'appelle proj : « src »
  const bare = withoutRoot(src.name, c.path);
  if (bare !== null && !files.some((f) => f.path.startsWith(prefix))) return { ok: true, prefix: `${bare}/` };
  return { ok: true, prefix };
}
/** Un motif de fichiers qui commence par le nom du dossier (« proj/**\/*.ts ») vaut le même sans lui. */
const patternIn = (src: FileSource, pattern: string) => withoutRoot(src.name, pattern.trim().replace(/^\.\//, "")) ?? pattern;
/** Le motif en expression régulière, ou l'erreur (« [z-a] » : une classe mal formée). */
function globOf(pattern: string): { ok: true; re: RegExp } | { ok: false; error: string } {
  try {
    return { ok: true, re: globToRegExp(pattern) };
  } catch {
    return { ok: false, error: `not a valid file pattern: ${pattern.slice(0, 60)}` };
  }
}
/**
 * Une expression qui peut faire tourner la page des secondes ou des heures (le retour arrière catastrophique : un groupe
 * répété qui contient lui-même une répétition ou une alternative, « (a+)+ », « (\\w*)* », « (a|ab)* ») : refusée, la
 * recherche exacte reste (revue de #128, F5).
 */
export function riskyRegExp(pattern: string): boolean {
  // les caractères échappés et les classes [...] ne comptent pas : rien de ce qu'ils contiennent n'est une répétition
  const p = pattern.replace(/\\./g, "x").replace(/\[[^\]]*\]/g, "x");
  const repeated = (at: number) => /^(?:[+*]|\{\d+,)/.test(p.slice(at));
  const open: number[] = [];
  for (let i = 0; i < p.length; i++) {
    if (p[i] === "(") open.push(i);
    else if (p[i] === ")") {
      const from = open.pop();
      if (from === undefined || !repeated(i + 1)) continue;
      if (/[+*|]|\{\d+,/.test(p.slice(from + 1, i))) return true;
    } else if (/[+*]/.test(p[i]) && /^[+*]/.test(p.slice(i + 1).replace(/^\?/, ""))) return true;
  }
  // plus de trois « .* » ou « .+ » : un temps qui croît comme la longueur de la ligne à leur puissance
  return (p.match(/\.[+*]/g) ?? []).length > 3;
}
/** Ce que la recherche n'a pas couvert : les fichiers au-delà du plafond, la liste coupée, les fichiers lus en partie. */
function notSearched(src: FileSource, t: { skipped: Partial<Record<SkipReason, number>>; cut: boolean }, partly: string[] = []): Record<string, string> {
  const out: string[] = [];
  const many = t.skipped["too-many"] ?? 0;
  if (many) out.push(`${plural(many, "file")} past the first ${src.max} were not searched`);
  if (src.writable === false && t.skipped.total) out.push(`${plural(t.skipped.total, "file")} past the browser's ${SKIP_LABEL.total.replace(/^over the /, "")} were not read`);
  if (t.cut) out.push("the folder is very large: the listing stopped early");
  if (partly.length) out.push(`only the first ${FILE_MAX_BYTES / 1024} KB of ${partly.length > PARTLY_NAMED ? `${partly.slice(0, PARTLY_NAMED).join(", ")} and ${partly.length - PARTLY_NAMED} more` : partly.join(", ")} ${partly.length === 1 ? "was" : "were"} searched`);
  return out.length ? { notSearched: `${out.join("; ")}: a match may be there` } : {};
}
const inScope = (path: string, prefix: string) => prefix === "" || path.startsWith(prefix);

/** Ce qu'un outil rend : le JSON du modèle, la phrase du fil, et le résumé court de sa ligne (« 3 files », « +2 −1 »). */
export type CodeToolResult = { content: string; shown: string; summary: string; ok: boolean };
const bad = (shown: string, error: string): CodeToolResult => ({ shown, summary: error.length > 60 ? `${error.slice(0, 57)}…` : error, ok: false, content: out({ error }) });
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : /(?:s|sh|ch|x)$/.test(w) ? "es" : "s"}`;

// ---------------------------------------------------------------- les outils

export async function listFiles(src: FileSource): Promise<CodeToolResult> {
  const t = await src.list();
  const left = Object.entries(t.skipped).map(([r, n]) => (r === "too-many" ? `${n} past the first ${src.max} files` : `${n} ${SKIP_LABEL[r as SkipReason]}`));
  // la liste rendue au modèle garde le plafond du contexte ; glob et grep cherchent dans tout ce qui a été listé
  const shownFiles = t.files.slice(0, FILES_MAX);
  const rest = t.files.length - shownFiles.length;
  return { shown: `listed the ${t.files.length} text files of the folder`, summary: plural(t.files.length, "file"), ok: true, content: out({ files: shownFiles.map((f) => `${f.path} (${sizeText(f.size)})`), ...(rest > 0 ? { more: `${plural(rest, "other file")} not listed here: find them with glob or grep` } : {}), leftOut: left, ...(t.cut ? { note: "the listing stopped early: the folder is very large" } : {}) }) };
}

export async function glob(src: FileSource, rawArgs: string): Promise<CodeToolResult> {
  const a = parseArgs(rawArgs);
  const pattern = typeof a.pattern === "string" ? a.pattern.trim() : "";
  if (!pattern) return bad("glob without a pattern", "give a pattern, for example **/*.ts");
  if (pattern.length > PATTERN_MAX) return bad("glob with a pattern too long", "the pattern is too long");
  const t = await src.list();
  const scope = scopeOf(a.path, src, t.files);
  if (!scope.ok) return bad(`glob ${pattern.slice(0, 60)}: refused`, scope.error);
  const g = globOf(patternIn(src, pattern));
  if (!g.ok) return bad(`glob ${pattern.slice(0, 60)}: not a valid pattern`, g.error);
  const re = g.re;
  const all = t.files.filter((f) => inScope(f.path, scope.prefix) && re.test(f.path.slice(scope.prefix.length)));
  const files = all.slice(0, GLOB_MAX);
  return {
    shown: `found ${plural(all.length, "file")} matching ${pattern.slice(0, 60)}`,
    summary: plural(all.length, "file"),
    ok: true,
    content: out({ pattern, ...(scope.prefix ? { path: scope.prefix.slice(0, -1) } : {}), count: all.length, files: files.map((f) => f.path), ...(all.length > files.length ? { truncated: `only the first ${GLOB_MAX}` } : {}), ...notSearched(src, t) }),
  };
}

export async function grep(src: FileSource, rawArgs: string): Promise<CodeToolResult> {
  const a = parseArgs(rawArgs);
  const pattern = typeof a.pattern === "string" ? a.pattern : "";
  if (!pattern) return bad("grep without a pattern", "give a pattern: a text or a regular expression");
  if (pattern.length > PATTERN_MAX) return bad("grep with a pattern too long", "the pattern is too long");
  const literal = a.literal === true || a.literal === "true";
  const flags = a.ignore_case === true || a.ignore_case === "true" ? "i" : "";
  if (!literal && riskyRegExp(pattern)) return bad(`grep ${pattern.slice(0, 60)}: refused`, "this expression repeats a repetition and could freeze the page: search a simpler expression, or the exact text with literal: true");
  let re: RegExp;
  try {
    re = new RegExp(literal ? pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : pattern, flags);
  } catch {
    return bad(`grep ${pattern.slice(0, 60)}: not a valid expression`, "not a valid regular expression: pass literal: true to search the exact text");
  }
  const t = await src.list();
  const scope = scopeOf(a.path, src, t.files);
  if (!scope.ok) return bad(`grep ${pattern.slice(0, 60)}: refused`, scope.error);
  let include: RegExp | null = null;
  if (typeof a.glob === "string" && a.glob.trim()) {
    const g = globOf(patternIn(src, a.glob));
    if (!g.ok) return bad(`grep ${pattern.slice(0, 60)}: not a valid file pattern`, g.error);
    include = g.re;
  }
  const matches: Array<{ path: string; line: number; text: string }> = [];
  const files = new Set<string>();
  let more = false;
  let unread = 0;
  const partly: string[] = [];
  for (const f of t.files) {
    if (!inScope(f.path, scope.prefix) || (include && !include.test(f.path.slice(scope.prefix.length)))) continue;
    if (matches.length >= GREP_MAX) { more = true; break; }
    const r = await src.read(f.path);
    if (!r.ok) { unread++; continue; }
    if (r.truncated) partly.push(f.path);
    const lines = r.text.split(/\r?\n/);
    let here = 0;
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i].slice(0, literal ? GREP_LINE_SCAN : GREP_REGEX_SCAN))) continue;
      if (here >= GREP_PER_FILE || matches.length >= GREP_MAX) { more = true; break; }
      here++;
      files.add(f.path);
      const text = lines[i].trim();
      matches.push({ path: f.path, line: i + 1, text: text.length > GREP_LINE_CHARS ? `${text.slice(0, GREP_LINE_CHARS)}…` : text });
    }
  }
  const n = matches.length;
  return {
    shown: `searched ${pattern.slice(0, 60)}: ${n ? `${plural(n, "match")} in ${plural(files.size, "file")}` : "no match"}`,
    summary: n ? `${plural(n, "match")} in ${plural(files.size, "file")}${more ? "+" : ""}` : "no match",
    ok: true,
    content: out({ pattern, matches: matches.map((m) => `${m.path}:${m.line}: ${m.text}`), count: n, files: files.size, ...(more ? { truncated: `stopped at ${GREP_MAX} lines (${GREP_PER_FILE} per file): narrow the pattern, the glob or the path` } : {}), ...(unread ? { unread: `${plural(unread, "file")} could not be read` } : {}), ...(more ? {} : notSearched(src, t, partly)) }),
  };
}

/** `read_file` : tout le fichier (400 lignes au plus), ou la plage `offset` (première ligne, à partir de 1) et `limit`. */
export async function readFile(src: FileSource, rawArgs: string): Promise<CodeToolResult> {
  const a = parseArgs(rawArgs);
  const r = await src.read(a.path);
  const asked = String(a.path ?? "").slice(0, 80);
  if (!r.ok) return bad(`could not read ${asked}`, r.error);
  const lines = r.text.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const total = lines.length;
  const from = int(a.offset) ?? 1;
  const limit = Math.min(int(a.limit) ?? READ_DEFAULT_LINES, 2000);
  if (from > Math.max(total, 1)) return bad(`could not read ${r.path} from line ${from}`, r.truncated ? `only the first ${FILE_MAX_BYTES / 1024} KB of ${r.path} can be read here (its first ${total} lines): line ${from} is past them` : `${r.path} has ${total} lines: offset ${from} is past its end`);
  const to = Math.min(total, from + limit - 1);
  const whole = from === 1 && to === total;
  const text = whole ? r.text : `${lines.slice(from - 1, to).join("\n")}\n`;
  const range = whole ? `${plural(total, "line")}` : `lines ${from}-${to} of ${total}`;
  return {
    shown: `read ${r.path}${whole ? "" : ` (${range})`}`,
    summary: range,
    ok: true,
    content: out({ path: r.path, size: r.size, totalLines: total, firstLine: from, lastLine: to, ...(to < total ? { more: `lines ${to + 1}-${total} not shown: read them with offset ${to + 1}` } : {}), ...(r.truncated ? { truncated: `only the first ${FILE_MAX_BYTES / 1024} KB of the file (${sizeText(r.size)}) can be read here: totalLines counts those lines only, the lines after line ${total} cannot be read from this page` } : {}), text }),
  };
}

export const READ_TOOL_NAMES = ["list_files", "glob", "grep", "read_file"] as const;
export type ReadToolName = (typeof READ_TOOL_NAMES)[number];
export const isReadTool = (n: string): n is ReadToolName => (READ_TOOL_NAMES as readonly string[]).includes(n);

export async function runCodeTool(name: ReadToolName, rawArgs: string, src: FileSource): Promise<CodeToolResult> {
  if (name === "list_files") return listFiles(src);
  if (name === "glob") return glob(src, rawArgs);
  if (name === "grep") return grep(src, rawArgs);
  return readFile(src, rawArgs);
}

const s = (description: string) => ({ type: "string", description });
export const READ_TOOLS: ToolSpec[] = [
  { type: "function", function: { name: "list_files", description: "List every text file of the visitor's working folder (paths relative to the folder, with sizes). Ignored folders, binaries, lockfiles and secrets are left out.", parameters: { type: "object", properties: {}, additionalProperties: false } } },
  { type: "function", function: { name: "glob", description: `Find files by name pattern: ** for any folders, * inside a name, {a,b}. A pattern without / matches the file name at any depth (*.ts finds src/a.ts). Sorted by path, ${GLOB_MAX} at most.`, parameters: { type: "object", properties: { pattern: s("The pattern, for example **/*.test.ts or src/**/*.{ts,tsx}."), path: s("Optional: a sub-folder to search in.") }, required: ["pattern"], additionalProperties: false } } },
  { type: "function", function: { name: "grep", description: `Search the text of the folder's files for a regular expression (JavaScript syntax) or an exact text: returns path:line: text for each matching line, ${GREP_MAX} lines at most (${GREP_PER_FILE} per file).`, parameters: { type: "object", properties: { pattern: s("The regular expression, or the exact text with literal true."), glob: s("Optional: only files matching this pattern, for example *.ts."), path: s("Optional: a sub-folder to search in."), ignore_case: { type: "boolean", description: "Optional: ignore case." }, literal: { type: "boolean", description: "Optional: search the exact text, not a regular expression." } }, required: ["pattern"], additionalProperties: false } } },
  { type: "function", function: { name: "read_file", description: `Read a text file of the folder (64 KB at most). Without offset and limit, its first ${READ_DEFAULT_LINES} lines; the result says the total and how to read the rest.`, parameters: { type: "object", properties: { path: s("The path relative to the folder, for example src/main.ts."), offset: { type: "integer", description: "Optional: the first line to read, from 1." }, limit: { type: "integer", description: `Optional: how many lines (${READ_DEFAULT_LINES} by default, 2000 at most).` } }, required: ["path"], additionalProperties: false } } },
];
