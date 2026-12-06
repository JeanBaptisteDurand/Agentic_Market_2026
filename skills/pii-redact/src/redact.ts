/**
 * The skill's logic: mask the personal data of a set of documents, and count what was masked.
 *
 * Each value found is replaced by a label of its kind and number, `[EMAIL 1]`, `[PHONE 2]`…: the
 * same value always gets the same label, across all the files of the call (numbered in order of
 * first appearance, file 1 first), so the redacted files still say who wrote to whom. The report
 * counts the labels by kind and by file and never holds a value.
 *
 * Pure and synchronous: no file, no clock, no randomness. `src/job.ts` reads the inputs from
 * `/in` and `src/cli.ts` writes the results to `/out`.
 */
import { KINDS, LABELS, PATTERN_DETECTORS, type Kind, type Span } from "./detect.ts";
import { findNames, namesFromRequest, type Name } from "./people.ts";

export type Counts = Record<Kind, number>;

/** One input document: the gate's file name (its extension says its type), its text. */
export type InputDocument = { file: string; text: string };

/**
 * The output `redacted` (`/out/redacted.json`): the documents in the order given, each masked,
 * each under its input's gate name (`file`) and its position in the call (1 for the first file).
 */
export type RedactedFiles = {
  v: 1;
  files: Array<{ position: number; file: string; text: string }>;
};

/** The output `report` (`/out/report.json`): counts only, never a value. */
export type RedactionReport = {
  v: 1;
  /** Per file, in the order given: the labels written, by kind. */
  files: Array<{ position: number; file: string; masked: Counts; total: number }>;
  /** All files together: the labels written, by kind. */
  masked: Counts;
  /** All files together: the distinct values, by kind (the highest label number). */
  distinct: Counts;
  /** The names taken from the request, in their order: the label each got and how often it was found (never the name). */
  names: Array<{ given: number; label: string | null; found: number }>;
};

export function zeroCounts(): Counts {
  return Object.fromEntries(KINDS.map((kind) => [kind, 0])) as Counts;
}

/**
 * The spans to replace in one text, in order: every pattern, then the names; where two spans
 * overlap, the one found first is kept (an e-mail holding a name stays one e-mail; the digits of
 * an IBAN are never a phone number).
 */
export function spansOf(text: string, names: readonly Name[]): Span[] {
  const taken = new Uint8Array(text.length);
  const kept: Span[] = [];
  const detectors = [...PATTERN_DETECTORS, (t: string) => findNames(t, names)];
  for (const detect of detectors) {
    for (const span of detect(text)) {
      if (span.end <= span.start) continue;
      if (taken.subarray(span.start, span.end).includes(1)) continue;
      taken.fill(1, span.start, span.end);
      kept.push(span);
    }
  }
  return kept.sort((a, b) => a.start - b.start);
}

/** Masks the documents (in the order given) and the names asked in the person's words (any text). */
export function redactDocuments(documents: readonly InputDocument[], request: string): { redacted: RedactedFiles; report: RedactionReport } {
  const names = namesFromRequest(request);
  const numbers = new Map<string, number>();
  const distinct = zeroCounts();
  const masked = zeroCounts();
  const nameLabels: Array<string | null> = names.map(() => null);
  const nameFound: number[] = names.map(() => 0);
  const files: RedactedFiles["files"] = [];
  const perFile: RedactionReport["files"] = [];

  documents.forEach((document, index) => {
    const counts = zeroCounts();
    const parts: string[] = [];
    let at = 0;
    for (const span of spansOf(document.text, names)) {
      const id = `${span.kind}:${span.value}`;
      let number = numbers.get(id);
      if (number === undefined) {
        distinct[span.kind] += 1;
        number = distinct[span.kind];
        numbers.set(id, number);
      }
      const label = `[${LABELS[span.kind]} ${number}]`;
      parts.push(document.text.slice(at, span.start), label);
      at = span.end;
      counts[span.kind] += 1;
      masked[span.kind] += 1;
      if (span.kind === "name") {
        const person = Number(span.value);
        nameLabels[person] = label;
        nameFound[person] = (nameFound[person] ?? 0) + 1;
      }
    }
    parts.push(document.text.slice(at));
    files.push({ position: index + 1, file: document.file, text: parts.join("") });
    perFile.push({ position: index + 1, file: document.file, masked: counts, total: KINDS.reduce((sum, kind) => sum + counts[kind], 0) });
  });

  return {
    redacted: { v: 1, files },
    report: { v: 1, files: perFile, masked, distinct, names: names.map((_, i) => ({ given: i + 1, label: nameLabels[i] ?? null, found: nameFound[i] ?? 0 })) },
  };
}
