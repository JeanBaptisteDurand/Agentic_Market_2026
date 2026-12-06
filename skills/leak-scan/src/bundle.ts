/**
 * The files to scan, from the job's input files. Pure and synchronous.
 *
 * The gate writes each input under its own name, `files-<n><ext>` (the extension from the file's
 * media type): the caller's file names never reach the worker, and the report names a plain file
 * by that name (the person's CLI maps it back to the real path). Up to 20 files come that way. A
 * larger folder can travel as a **bundle**, one input that keeps the relative path of each file:
 * - a JSON object of relative paths to file texts: `{ "src/app.ts": "…", "config/prod.yaml": "…" }`;
 * - `{ "files": … }` holding such an object, or a list of `{ "path": …, "text": … }` (`content`,
 *   `contents`, `source` or `body` for the text; `file`, `name` or `filename` for the path);
 * - or the text `tail -n +1 <files>` prints: each file after a line `==> <path> <==`.
 * Any other input is one file, whatever its extension, named by the gate's name (`files-3.ts`).
 */

export type InputFile = { name: string; bytes: Uint8Array };

/** One file to scan: its text, or why it cannot be read (`binary`: not UTF-8 or holds a NUL byte; `unreadable`: a bundle entry without a text). */
export type Entry = { path: string; text: string | null; bytes: number; problem: "binary" | "unreadable" | null };

export type InputSummary = { file: string; as: "file" | "bundle"; files: number };

/** The longest path kept in the report, in characters. */
export const MAX_PATH_CHARS = 300;

const INVISIBLE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g;

/** A bundle's path as the report shows it: `/` separators, no leading `./`, no invisible character, 300 characters at most. */
export function cleanPath(raw: string, fallback: string): string {
  let path = raw.replace(INVISIBLE, "").replace(/\\/g, "/").replace(/\/{2,}/g, "/").trim().replace(/^(?:\.\/)+/, "");
  if (Array.from(path).length > MAX_PATH_CHARS) path = `${Array.from(path).slice(0, MAX_PATH_CHARS - 1).join("")}…`;
  return path === "" ? fallback : path;
}

const utf8Bytes = (text: string) => Buffer.byteLength(text, "utf8");

function textEntry(path: string, text: string): Entry {
  return { path, text: text.includes("\u0000") ? null : text, bytes: utf8Bytes(text), problem: text.includes("\u0000") ? "binary" : null };
}

/** UTF-8 text, or null (binary). A leading byte order mark is dropped. */
export function decodeText(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\u0000") ? null : text;
  } catch {
    return null;
  }
}

/** A key that reads like a relative path: a folder, an extension or a dot file. */
const PATH_LIKE = /\/|\.[A-Za-z0-9]{1,12}$|^\.[^./]/;
const PATH_FIELDS = ["path", "file", "name", "filename"] as const;
const TEXT_FIELDS = ["text", "content", "contents", "source", "body"] as const;

type RawEntry = { path: string | null; text: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `{ "path": …, "text": … }` (or its other field names), or null. */
function listItem(value: unknown): RawEntry | null {
  if (!isRecord(value)) return null;
  const path = PATH_FIELDS.map((f) => value[f]).find((v) => typeof v === "string");
  const field = TEXT_FIELDS.find((f) => Object.hasOwn(value, f));
  if (typeof path !== "string" || field === undefined) return null;
  return { path, text: value[field] };
}

/** The entries of a JSON bundle, or null when the JSON is not a bundle (it is then scanned as one file). */
export function jsonBundle(json: unknown): RawEntry[] | null {
  if (isRecord(json) && Object.hasOwn(json, "files")) {
    const files = json["files"];
    if (Array.isArray(files)) return files.map((item) => listItem(item) ?? { path: null, text: null });
    if (isRecord(files)) return Object.entries(files).map(([path, text]) => ({ path, text }));
    return null;
  }
  if (Array.isArray(json)) {
    if (json.length === 0) return null;
    const items = json.map(listItem);
    return items.every((item) => item !== null) ? (items as RawEntry[]) : null;
  }
  if (isRecord(json)) {
    const entries = Object.entries(json);
    if (entries.length === 0 || !entries.every(([, text]) => typeof text === "string")) return null;
    const pathLike = entries.filter(([path]) => PATH_LIKE.test(path)).length;
    const files = entries.some(([, text]) => (text as string).includes("\n")) || entries.every(([path]) => path.includes("/"));
    return pathLike * 2 >= entries.length && files ? entries.map(([path, text]) => ({ path, text })) : null;
  }
  return null;
}

const TAIL_HEADER = /^==> (.{1,1000}) <==$/;

/** The entries of a text made by `tail -n +1` (or `head`) on several files, or null. */
export function tailBundle(text: string): RawEntry[] | null {
  const lines = text.split(/\r\n|\r|\n/);
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first === -1 || !TAIL_HEADER.test(lines[first] ?? "")) return null;
  const entries: Array<{ path: string; lines: string[] }> = [];
  for (const line of lines.slice(first)) {
    const header = TAIL_HEADER.exec(line);
    if (header !== null) entries.push({ path: header[1] ?? "", lines: [] });
    else entries.at(-1)?.lines.push(line);
  }
  // tail prints a blank line before each header after the first, and the last line break of a file ends its text
  return entries.map(({ path, lines: body }) => ({ path, text: (body.at(-1) === "" ? body.slice(0, -1) : body).join("\n") }));
}

/** The files to scan, in the order given (a bundle's files in its own order), and what each input was. */
export function expandInputs(inputs: readonly InputFile[]): { entries: Entry[]; inputs: InputSummary[] } {
  const entries: Entry[] = [];
  const summaries: InputSummary[] = [];
  for (const input of inputs) {
    const text = decodeText(input.bytes);
    if (text === null) {
      entries.push({ path: input.name, text: null, bytes: input.bytes.length, problem: "binary" });
      summaries.push({ file: input.name, as: "file", files: 1 });
      continue;
    }
    let raw: RawEntry[] | null = null;
    if (/^\s*[[{]/.test(text)) {
      try {
        raw = jsonBundle(JSON.parse(text));
      } catch {
        raw = null;
      }
    }
    raw ??= tailBundle(text);
    if (raw === null) {
      entries.push(textEntry(input.name, text));
      summaries.push({ file: input.name, as: "file", files: 1 });
      continue;
    }
    raw.forEach((item, i) => {
      const path = cleanPath(item.path ?? "", `${input.name}#${i + 1}`);
      if (typeof item.text === "string") entries.push(textEntry(path, item.text));
      else entries.push({ path, text: null, bytes: 0, problem: "unreadable" });
    });
    summaries.push({ file: input.name, as: "bundle", files: raw.length });
  }
  return { entries, inputs: summaries };
}
