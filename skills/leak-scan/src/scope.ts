/**
 * The person's request (the text input `scope`, where `skill_run` puts the agent's words): the
 * paths it names to include or to skip. Pure and synchronous.
 *
 * Any short text is a valid request, and it can only narrow the scan to paths that exist: a word
 * counts only after a word that says include (`only`, `just`, `in`, `under`, French `seulement`,
 * `dans`…; also `backend only`) or skip (`skip`, `ignore`, `except`, `without`, `not`, `sauf`,
 * `sans`…), and only when it matches at least one path. "Find keys in my repo" or "Test input."
 * change nothing; "only the backend, skip tests" scans the files under `backend/` that are not
 * tests. A word that matches no path is listed in `unmatched` and changes nothing. The request
 * never changes the rules or the masking. The paths it sees are a bundle's relative paths, and the
 * gate's names of the other files (`files-3.yaml`), whose extension is the file's: so for files
 * sent one by one, the request filters by extension (only env files, `skip *.md`), and the
 * person's agent chooses which files to send.
 *
 * A term matches a path when it is: a glob (`*.test.ts`, `docs/*`); a sub-path (`src/api`); a name
 * starting with a dot (an extension or a dot file: `.md`, `.gitignore`); a name with a dot
 * (`config.ts`, a whole folder or file name); or a word, equal to a part of a folder or file name,
 * split at `.`, `-` and `_`, singular or plural (`tests` matches `test/`, `app.test.ts`, `test_db.py`).
 */

/** Words that put the next terms in the scan. */
const INCLUDE_WORDS = new Set(["only", "just", "include", "includes", "including", "in", "inside", "within", "under", "seulement", "uniquement", "juste", "dans", "inclure", "sous"]);
/** Words that put the terms before them in the scan when nothing else did (`backend only`). */
const INCLUDE_AFTER = new Set(["only", "seulement", "uniquement"]);
/** Words that put the next terms out of the scan. */
const EXCLUDE_WORDS = new Set(["skip", "skipping", "ignore", "ignoring", "exclude", "excluding", "except", "without", "not", "no", "but", "minus", "sauf", "sans", "hors", "ignorer", "exclure", "pas", "excepté", "excepte"]);
/** Words never taken as a path (they name the task, not a folder). */
const NEVER_TERMS = new Set([
  "the", "a", "an", "and", "or", "of", "my", "our", "your", "this", "that", "these", "those", "all", "any", "everything", "for", "to",
  "from", "with", "please", "files", "file", "folder", "folders", "directory", "directories", "dir", "dirs", "code", "repo", "project",
  "secrets", "secret", "keys", "key", "tokens", "token", "passwords", "password", "leaks", "leak", "credentials", "scan", "check", "find",
  "le", "la", "les", "l", "un", "une", "des", "du", "de", "d", "et", "ou", "mon", "ma", "mes", "notre", "nos", "ce", "cette", "ces",
  "tout", "tous", "fichier", "fichiers", "dossier", "dossiers", "projet",
]);

export const MAX_TERMS = 20;
const MAX_TERM_CHARS = 64;
export const MAX_UNMATCHED = 10;

export type ScopeTerms = { include: string[]; exclude: string[] };

export type ScopeResult = {
  /** The terms applied (each matched at least one path), in the request's order. */
  include: string[];
  exclude: string[];
  /** Terms after an include or skip word that matched no path (they changed nothing). */
  unmatched: string[];
  /** For each path given, true when it is scanned. */
  keep: boolean[];
};

/** The include and skip terms of a request, lower case, without repeats. */
export function parseScope(request: string | undefined): ScopeTerms {
  const include: string[] = [];
  const exclude: string[] = [];
  if (request === undefined) return { include, exclude };
  let mode: "include" | "exclude" | null = null;
  let pending: string[] = [];
  for (const raw of request.normalize("NFC").split(/[\s,'’]+/)) {
    const ends = /[.;!?]$/.test(raw);
    const token = raw.replace(/^[("'`[{<]+/, "").replace(/[)"'`\]}>.;:!?]+$/, "").toLowerCase();
    if (INCLUDE_AFTER.has(token) && mode === null && pending.length > 0) include.push(...pending);
    if (INCLUDE_WORDS.has(token)) mode = "include";
    else if (EXCLUDE_WORDS.has(token)) mode = "exclude";
    else if (token.length >= 2 && token.length <= MAX_TERM_CHARS && !NEVER_TERMS.has(token) && /^[\p{L}\p{N}._/*?-]+$/u.test(token)) {
      if (mode === "include") include.push(token);
      else if (mode === "exclude") exclude.push(token);
      else pending.push(token);
    }
    if (mode !== null) pending = [];
    if (ends) {
      mode = null;
      pending = [];
    }
  }
  const unique = (terms: string[]) => [...new Set(terms)].slice(0, MAX_TERMS);
  return { include: unique(include), exclude: unique(exclude) };
}

function globRegExp(glob: string): RegExp {
  let body = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === "*" && glob[i + 1] === "*") {
      body += ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") body += "[^/]*";
    else if (c === "?") body += "[^/]";
    else body += c.replace(/[.+^${}()|[\]\\/]/g, "\\$&");
  }
  return new RegExp(`^(?:.*/)?${body}(?:/.*)?$`);
}

/** The singular and plural of a word: `tests` → tests, test; `doc` → doc, docs. */
function variants(word: string): Set<string> {
  const out = new Set([word, `${word}s`]);
  if (word.length > 3 && word.endsWith("s")) out.add(word.slice(0, -1));
  return out;
}

/** True when the term names this path (see the module comment). Both are compared in lower case. */
export function termMatches(term: string, path: string): boolean {
  const p = path.toLowerCase();
  const t = term.toLowerCase().replace(/^(?:\.\/)+/, "").replace(/^\/+/, "");
  if (t === "") return false;
  if (/[*?]/.test(t)) return (t.match(/[*?]/g)?.length ?? 0) <= 3 && globRegExp(t).test(p);
  const segments = p.split("/");
  if (t.includes("/")) {
    const sub = t.replace(/\/+$/, "");
    return p === sub || p.startsWith(`${sub}/`) || p.includes(`/${sub}/`) || p.endsWith(`/${sub}`);
  }
  const base = segments.at(-1) ?? "";
  if (t.startsWith(".")) return base === t || base.endsWith(t) || base.startsWith(`${t}.`);
  if (t.includes(".")) return segments.includes(t);
  const names = variants(t);
  return segments.some((segment) => segment.split(/[._-]+/).some((part) => names.has(part)));
}

/** The request applied to the paths: what is scanned, and which terms counted. */
export function applyScope(terms: ScopeTerms, paths: readonly string[]): ScopeResult {
  const used = (term: string) => paths.some((p) => termMatches(term, p));
  const include = terms.include.filter(used);
  const exclude = terms.exclude.filter(used);
  const unmatched = [...terms.include, ...terms.exclude].filter((t) => !include.includes(t) && !exclude.includes(t)).slice(0, MAX_UNMATCHED);
  const keep = paths.map((p) => (include.length === 0 || include.some((t) => termMatches(t, p))) && !exclude.some((t) => termMatches(t, p)));
  return { include, exclude, unmatched, keep };
}
