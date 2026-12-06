/**
 * Scans the text of one file, line by line, with the rules of `src/rules.ts`, and gives its
 * findings with masked excerpts. Pure and synchronous.
 *
 * The masking is the promise of the report: an excerpt never holds a found value whole. Only the
 * public prefix of a format is kept (`AKIA`, `ghp_`, the first line of a key block), the rest of
 * the value becomes `****`, and so does every other place of that value on the line.
 */
import { PEM_BEGIN, PEM_END, PEM_MAX_LINES, PEM_MIN_BODY, assignmentMatches, hexKeyMatches, pemBodyChars, tokenMatches, urlCredentialMatches, type Confidence, type Kind, type Match } from "./rules.ts";

/** One finding in a file: its line (from 1), its kind and an excerpt of the line with the value masked. */
export type LineFinding = {
  line: number;
  kind: Kind;
  confidence: Confidence;
  excerpt: string;
  /** The value found, to group the places of one secret: never written to the report. */
  value: string;
};

/** What replaces the hidden part of a value. */
export const MASK = "****";
/** The longest excerpt, in characters (plus `…` at a cut end). */
export const EXCERPT_CHARS = 160;
/** How much of the line before a value an excerpt shows, at most. */
const EXCERPT_BEFORE = 48;

/** Control, zero-width and bidi characters: shown as a space in an excerpt. */
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g;

export function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/** A private key block starting on line `i`: masked from the end of its first line's marker. */
function pemMatch(lines: readonly string[], i: number): Match | null {
  const line = lines[i] ?? "";
  const begin = PEM_BEGIN.exec(line);
  if (begin === null) return null;
  const headerEnd = begin.index + begin[0].length;
  const rest = line.slice(headerEnd);
  const endOnLine = PEM_END.exec(rest);
  let body = endOnLine === null ? rest : rest.slice(0, endOnLine.index);
  const end = endOnLine === null ? line.length : headerEnd + endOnLine.index;
  if (endOnLine === null) {
    for (let j = i + 1; j < lines.length && j <= i + PEM_MAX_LINES; j++) {
      const next = lines[j] ?? "";
      const endHere = PEM_END.exec(next);
      body += `\n${endHere === null ? next : next.slice(0, endHere.index)}`;
      if (endHere !== null) break;
    }
  }
  if (pemBodyChars(body) < PEM_MIN_BODY) return null;
  const encrypted = (begin[1] ?? "").includes("ENCRYPTED");
  // the value that groups places of one key: its base64 body, never shown
  const value = body.replace(/\\[nr]/g, "").replace(/[^A-Za-z0-9+/=]/g, "");
  return { kind: "private-key", confidence: encrypted ? "medium" : "high", start: begin.index, end, visible: begin[0].length, value };
}

const overlaps = (a: Match, b: Match) => a.start < b.end && b.start < a.end;

/** The line with every found value masked, and where each index of the line lands in it. */
function maskLine(line: string, matches: readonly Match[]): { text: string; at: (index: number) => number } {
  const hidden: Array<[number, number]> = [];
  const starts = new Set(matches.map((m) => m.start));
  for (const m of matches) {
    if (m.end > m.start + m.visible) hidden.push([m.start + m.visible, m.end]);
    // the same value elsewhere on the line (under another name, in a comment) is masked whole,
    // unless that place is a finding itself (it then keeps its own public prefix)
    if (m.value.length >= 6) {
      for (let at = line.indexOf(m.value); at !== -1; at = line.indexOf(m.value, at + 1)) if (!starts.has(at)) hidden.push([at, at + m.value.length]);
    }
  }
  hidden.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of hidden) {
    const last = merged.at(-1);
    if (last !== undefined && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  let text = "";
  let pos = 0;
  for (const [s, e] of merged) {
    text += line.slice(pos, s) + MASK;
    pos = e;
  }
  text += line.slice(pos);
  const at = (index: number): number => {
    let shift = 0;
    for (const [s, e] of merged) {
      if (index < s) break;
      if (index < e) return s + shift;
      shift += MASK.length - (e - s);
    }
    return index + shift;
  };
  return { text, at };
}

/** At most `EXCERPT_CHARS` characters of the masked line around `pos`, with `…` where it was cut. */
function excerptAt(masked: string, pos: number): string {
  let from = Math.max(0, pos - EXCERPT_BEFORE);
  const to = Math.min(masked.length, from + EXCERPT_CHARS);
  from = Math.max(0, Math.min(from, to - EXCERPT_CHARS));
  const text = masked.slice(from, to).replace(INVISIBLE, " ").replace(/\s+/g, " ").trim();
  return `${from > 0 ? "…" : ""}${text}${to < masked.length ? "…" : ""}`;
}

/** The values of one line, the more specific rules first; a value inside an earlier one is not counted twice. */
export function lineMatches(lines: readonly string[], i: number): Match[] {
  const line = lines[i] ?? "";
  const matches: Match[] = [];
  const add = (candidates: readonly Match[]) => {
    for (const c of candidates) if (!matches.some((m) => overlaps(m, c))) matches.push(c);
  };
  const pem = pemMatch(lines, i);
  if (pem !== null) add([pem]);
  add(tokenMatches(line));
  add(urlCredentialMatches(line));
  add(hexKeyMatches(line));
  add(assignmentMatches(line));
  return matches.sort((a, b) => a.start - b.start);
}

/** The findings of one file's text, in line order. */
export function scanText(text: string): { findings: LineFinding[]; lines: number } {
  const lines = splitLines(text);
  const findings: LineFinding[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "") continue;
    const matches = lineMatches(lines, i);
    if (matches.length === 0) continue;
    const masked = maskLine(line, matches);
    for (const m of matches) findings.push({ line: i + 1, kind: m.kind, confidence: m.confidence, excerpt: excerptAt(masked.text, masked.at(m.start)), value: m.value });
  }
  return { findings, lines: text === "" ? 0 : lines.length - (/(?:\r\n|\r|\n)$/.test(text) ? 1 : 0) };
}
