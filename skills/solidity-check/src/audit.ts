/**
 * The skill's logic: Solidity sources in, a pre-audit report out (`/out/report.json`).
 *
 * The request text (the manifest's first text input, where `skill_run` puts the person's words)
 * only names files or contracts to look at first: a word that matches a file or a contract marks
 * its findings `focus` and lists them first within each severity, and brings a dependency or a test
 * into the check when it names it exactly. Any other text changes nothing.
 *
 * Pure and synchronous: no file, no clock, no randomness. The same inputs give the same bytes.
 */
import { CHECKS, Checker, SEVERITIES, projectOf, type CheckId, type Finding, type Severity } from "./checks.ts";
import { maskLines, readSolidity, type ParsedSource } from "./solidity.ts";
import { collectSources, notCheckedReason, type InputFile, type SkippedSource, type SourceText } from "./sources.ts";

/** The most sources checked in one call (the others are listed as skipped). */
export const MAX_SOURCES = 50;
/** The most findings listed (the counts cover them all). */
export const MAX_FINDINGS = 1000;
/** The most skipped sources listed (a standard JSON input may hold thousands). */
export const MAX_SKIPPED = 300;
/** The most request words read. */
export const MAX_FOCUS_WORDS = 40;

export const NOTICE =
  "A pre-audit: deterministic checks for common Solidity flaws, run in a sealed machine. It is not a professional audit and does not replace one: it does not judge the business logic, it reads one function at a time, it misses bugs, and some findings are false alarms to review. No finding does not mean the code is safe.";

export type ReadSource = { path: string; from: string; lines: number; contracts: string[]; pragma: string | null };

export type ReportFinding = Finding & { focus: boolean };

export type Report = {
  v: 1;
  kind: "solidity-pre-audit";
  notice: string;
  counts: Record<Severity, number> & { total: number };
  findings: ReportFinding[];
  /** Findings beyond `MAX_FINDINGS`, counted but not listed. */
  omitted: number;
  /** `skippedOmitted`: skipped sources beyond `MAX_SKIPPED`, counted but not listed. */
  files: { read: ReadSource[]; skipped: SkippedSource[]; skippedOmitted: number };
  focus: { files: string[]; contracts: string[] };
  checks: Array<{ id: CheckId; severity: Severity; what: string }>;
};

/** Words too common in a request to mark a file or a contract by a part of its name. */
const COMMON = new Set(["the", "and", "for", "with", "focus", "check", "please", "contract", "contracts", "file", "files", "sol", "solidity", "audit", "review", "security", "code", "only", "this", "that", "from", "about", "all", "functions", "function", "look", "into", "mainly"]);

/** The distinct words of the request (lower case, 2 characters or more), first ones first. */
export function focusWords(request: string | undefined): string[] {
  if (request === undefined) return [];
  const words = request
    .normalize("NFKC")
    .split(/[^A-Za-z0-9_$./-]+/)
    .map((w) => w.replace(/^[./-]+|[./-]+$/g, "").toLowerCase())
    .filter((w) => w.length >= 2);
  return [...new Set(words)].slice(0, MAX_FOCUS_WORDS);
}

/** The parts of a name: `TokenVault.sol` → token, vault; `vault_manager` → vault, manager. */
function nameParts(name: string): string[] {
  return name
    .replace(/\.sol$/i, "")
    .split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/)
    .map((p) => p.toLowerCase())
    .filter((p) => p.length >= 3);
}

type Focus = { exact: Set<string>; loose: Set<string> };

function focusOf(request: string | undefined): Focus {
  const words = focusWords(request);
  return { exact: new Set(words), loose: new Set(words.filter((w) => w.length >= 3 && !COMMON.has(w))) };
}

/** True when the request names this path exactly: the whole path, its file name, or the file name without `.sol`. */
function namesPath(focus: Focus, path: string): boolean {
  const lower = path.toLowerCase();
  const base = lower.split("/").at(-1) ?? lower;
  return focus.exact.has(lower) || focus.exact.has(base) || focus.exact.has(base.replace(/\.sol$/, ""));
}

function namesUnit(focus: Focus, name: string): boolean {
  return focus.exact.has(name.toLowerCase());
}

function touchesName(focus: Focus, name: string): boolean {
  return nameParts(name).some((p) => focus.loose.has(p));
}

const lineCount = (text: string) => (text === "" ? 0 : text.split(/\r\n|\r|\n/).length);

/** The report for the input files and the request. */
export function audit(files: readonly InputFile[], request?: string): Report {
  const focus = focusOf(request);
  const collected = collectSources(files);
  const skipped: SkippedSource[] = [...collected.skipped];
  const checked: Array<{ source: SourceText; parsed: ParsedSource }> = [];
  const namesOnly: ParsedSource[] = [];
  const seen = new Map<string, string>();
  for (const source of collected.sources) {
    const parsed = readSolidity(source.text);
    if (source.preamble && parsed.tokens.length === 0) continue; // a bundle's leading comments
    if (!parsed.looksLikeSolidity) {
      skipped.push({ path: source.path, from: source.from, reason: "not Solidity source (no pragma, contract, interface, library or function)" });
      continue;
    }
    let path = source.path;
    const before = seen.get(path);
    if (before !== undefined) {
      if (before === source.text) {
        skipped.push({ path, from: source.from, reason: "the same source was already read" });
        continue;
      }
      let n = 2;
      while (seen.has(`${source.path} (${n})`)) n++;
      path = `${source.path} (${n})`;
    }
    seen.set(path, source.text);
    const named = namesPath(focus, path) || parsed.units.some((u) => u.kind !== "file" && namesUnit(focus, u.name));
    const reason = named ? null : notCheckedReason(path, source.text);
    if (reason !== null) {
      skipped.push({ path, from: source.from, reason });
      namesOnly.push(parsed);
      continue;
    }
    if (checked.length >= MAX_SOURCES) {
      skipped.push({ path, from: source.from, reason: `over the limit of ${MAX_SOURCES} sources checked in one call` });
      namesOnly.push(parsed);
      continue;
    }
    parsed.maskedLines = maskLines(source.text);
    checked.push({ source: { ...source, path }, parsed });
  }

  const project = projectOf([...checked.map((c) => c.parsed), ...namesOnly]);
  for (const parsed of [...checked.map((c) => c.parsed), ...namesOnly]) Checker.register(parsed);
  const order = new Map(checked.map((c, k) => [c.source.path, k]));
  const focusFiles = new Set<string>();
  const focusContracts = new Set<string>();
  for (const { source, parsed } of checked) {
    const base = source.path.split("/").at(-1) ?? source.path;
    if (namesPath(focus, source.path) || touchesName(focus, base)) focusFiles.add(source.path);
    for (const unit of parsed.units) {
      if (unit.kind === "file" || !(namesUnit(focus, unit.name) || touchesName(focus, unit.name))) continue;
      focusContracts.add(unit.name);
      focusFiles.add(source.path); // the file of a focused contract: its pragma and file-level findings too
    }
  }

  const all: ReportFinding[] = checked
    .flatMap(({ source, parsed }) => new Checker(project, { path: source.path, parsed }).run())
    .map((f) => ({ ...f, focus: focusFiles.has(f.file) || (f.contract !== null && focusContracts.has(f.contract)) }));
  const rank = (s: Severity) => SEVERITIES.indexOf(s);
  all.sort((a, b) => rank(a.severity) - rank(b.severity) || Number(b.focus) - Number(a.focus) || (order.get(a.file) ?? 0) - (order.get(b.file) ?? 0) || a.line - b.line || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || (a.explanation < b.explanation ? -1 : a.explanation > b.explanation ? 1 : 0));
  const counts = { high: 0, medium: 0, low: 0, info: 0, total: all.length };
  for (const f of all) counts[f.severity]++;

  return {
    v: 1,
    kind: "solidity-pre-audit",
    notice: NOTICE,
    counts,
    findings: all.slice(0, MAX_FINDINGS),
    omitted: Math.max(0, all.length - MAX_FINDINGS),
    files: {
      read: checked.map(({ source, parsed }) => ({ path: source.path, from: source.from, lines: lineCount(source.text), contracts: parsed.units.filter((u) => u.kind !== "file").map((u) => u.name), pragma: parsed.pragmas[0]?.text ?? null })),
      skipped: skipped.slice(0, MAX_SKIPPED),
      skippedOmitted: Math.max(0, skipped.length - MAX_SKIPPED),
    },
    focus: { files: [...focusFiles], contracts: [...focusContracts].sort() },
    checks: (Object.keys(CHECKS) as CheckId[]).map((id) => ({ id, severity: CHECKS[id].severity, what: CHECKS[id].what })),
  };
}
