/**
 * The report (the manifest's output `report`, written to `/out/report.json`): the inputs expanded
 * into files (`src/bundle.ts`), the person's request applied (`src/scope.ts`), each file scanned
 * (`src/scan.ts`), the findings counted, grouped by value and capped. Pure and synchronous: the
 * same inputs give the same bytes. No found value is ever written whole: only masked excerpts,
 * and a number per distinct value (`secret`), so the places of one key can be told apart.
 */
import { expandInputs, type InputFile, type InputSummary } from "./bundle.ts";
import { KINDS, type Confidence, type Kind } from "./rules.ts";
import { scanText } from "./scan.ts";
import { applyScope, parseScope } from "./scope.ts";

/** The most files scanned in one call (input files and bundle entries together). */
export const MAX_FILES = 200;
/** A larger file is skipped (`too-large`): minified or generated code. */
export const MAX_FILE_BYTES = 1_048_576;
/** The most findings listed (all are counted). */
export const MAX_FINDINGS = 1000;
/** The most skipped files listed (all are counted). */
export const MAX_SKIPPED_LISTED = 200;
/** The report stays under this many bytes (the gate config's limit for `report.json` is 2 MiB). */
export const MAX_REPORT_BYTES = 1_900_000;

export type SkipReason = "binary" | "too-large" | "over-limit" | "unreadable";

export type Finding = {
  /** The file: the gate's name of an input file (`files-2.ts`: the second file given, mapped back to its path by the person's CLI), or its path in a bundle. */
  file: string;
  line: number;
  kind: Kind;
  confidence: Confidence;
  /** The line around the value, the value masked (`****`) but for the public prefix of its format. */
  excerpt: string;
  /** The same number for every place of the same value in this report (1, 2…). */
  secret: number;
};

export type Skipped = { file: string; reason: SkipReason; bytes: number };

export type LeakReport = {
  v: 1;
  summary: {
    /** Every finding, listed or not. */
    findings: number;
    /** Distinct values found. */
    secrets: number;
    filesScanned: number;
    filesWithFindings: number;
    lines: number;
    bytes: number;
    skipped: number;
    /** Files left out by the request. */
    outOfScope: number;
    /** True when the list of findings or of skipped files was cut. */
    truncated: boolean;
  };
  /** Findings by kind (only the kinds found), in the order of `KINDS`. */
  counts: Partial<Record<Kind, number>>;
  confidence: Record<Confidence, number>;
  findings: Finding[];
  skipped: Skipped[];
  scope: { include: string[]; exclude: string[]; unmatched: string[] };
  inputs: InputSummary[];
  limits: { maxFiles: number; maxFileBytes: number; maxFindings: number };
};

/** The bytes written to `/out/report.json`. */
export function reportJson(report: LeakReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/** Scans the inputs as the request says and gives the report (under `maxBytes` once written). */
export function buildReport(inputs: readonly InputFile[], request: string | undefined, maxBytes = MAX_REPORT_BYTES): LeakReport {
  const { entries, inputs: summaries } = expandInputs(inputs);
  const scope = applyScope(parseScope(request), entries.map((e) => e.path));
  const findings: Finding[] = [];
  const skipped: Skipped[] = [];
  const secretIds = new Map<string, number>();
  const counts = new Map<Kind, number>();
  const confidence: Record<Confidence, number> = { high: 0, medium: 0, low: 0 };
  let total = 0;
  let filesScanned = 0;
  let filesWithFindings = 0;
  let lines = 0;
  let bytes = 0;
  let skippedTotal = 0;
  let outOfScope = 0;

  entries.forEach((entry, i) => {
    if (scope.keep[i] !== true) {
      outOfScope += 1;
      return;
    }
    let reason: SkipReason | null = null;
    if (entry.text === null) reason = entry.problem ?? "unreadable";
    else if (entry.bytes > MAX_FILE_BYTES) reason = "too-large";
    else if (filesScanned >= MAX_FILES) reason = "over-limit";
    if (reason !== null || entry.text === null) {
      skippedTotal += 1;
      if (skipped.length < MAX_SKIPPED_LISTED) skipped.push({ file: entry.path, reason: reason ?? "unreadable", bytes: entry.bytes });
      return;
    }
    filesScanned += 1;
    bytes += entry.bytes;
    const result = scanText(entry.text);
    lines += result.lines;
    if (result.findings.length > 0) filesWithFindings += 1;
    for (const f of result.findings) {
      total += 1;
      counts.set(f.kind, (counts.get(f.kind) ?? 0) + 1);
      confidence[f.confidence] += 1;
      let secret = secretIds.get(f.value);
      if (secret === undefined) {
        secret = secretIds.size + 1;
        secretIds.set(f.value, secret);
      }
      if (findings.length < MAX_FINDINGS) findings.push({ file: entry.path, line: f.line, kind: f.kind, confidence: f.confidence, excerpt: f.excerpt, secret });
    }
  });

  const report: LeakReport = {
    v: 1,
    summary: {
      findings: total,
      secrets: secretIds.size,
      filesScanned,
      filesWithFindings,
      lines,
      bytes,
      skipped: skippedTotal,
      outOfScope,
      truncated: findings.length < total || skipped.length < skippedTotal,
    },
    counts: Object.fromEntries(KINDS.filter((k) => counts.has(k)).map((k) => [k, counts.get(k)])) as Partial<Record<Kind, number>>,
    confidence,
    findings,
    skipped,
    scope: { include: scope.include, exclude: scope.exclude, unmatched: scope.unmatched },
    inputs: summaries,
    limits: { maxFiles: MAX_FILES, maxFileBytes: MAX_FILE_BYTES, maxFindings: MAX_FINDINGS },
  };
  // Long paths and excerpts could pass the gate's size limit: list fewer findings, never cut one.
  while (findings.length > 0 && Buffer.byteLength(reportJson(report), "utf8") > maxBytes) {
    findings.length = Math.floor(findings.length * 0.8);
    report.summary.truncated = true;
  }
  return report;
}
