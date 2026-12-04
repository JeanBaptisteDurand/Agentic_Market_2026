/**
 * Recognizing repository content in what left (design doc § 1.7, trap 1): an agent often sends
 * excerpts with line numbers, so a whole-file hash would not see them. We compare line by line,
 * with sliding windows of 3 identical consecutive lines (after `normalizeLine`), against the
 * repository at the noted commit.
 *
 * The count is conservative (it rather undercounts):
 * - a window must have some substance (`MIN_WINDOW_CHARS` non-space characters): `}` `}` `}` is no proof;
 * - a window found at one place only in the repository credits that place;
 * - a window found at several places (licence headers, boilerplate) credits only a file already
 *   credited by a unique window, else nothing;
 * - files shorter than 3 lines are matched as a whole (all their lines, consecutive), and only
 *   when that text is nowhere else in the repository: a one-line re-export or a two-line
 *   `.gitignore` that also sits inside a longer file is ambiguous like any boilerplate (it then
 *   credits a file already proven, else nothing).
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { normalizeLine } from "./decode.ts";

export const WINDOW = 3;
export const MIN_WINDOW_CHARS = 12;
/** Files above this size are not indexed (generated or data files). */
export const MAX_FILE_BYTES = 1024 * 1024;
const SKIP_DIRS = new Set([".git", "node_modules"]);

type Location = { file: number; line: number };

export type RepoFile = { path: string; text: string; lines: string[]; lineBytes: number[] };

export type RepoIndex = {
  files: RepoFile[];
  /** Window size → window key → locations. */
  windows: Map<number, Map<string, Location[]>>;
};

const substance = (key: string) => key.replace(/\s/g, "").length;

function isText(buf: Buffer): boolean {
  const head = buf.subarray(0, 8192);
  return !head.includes(0);
}

/** Every regular text file of the folder (paths relative, `/`-separated, sorted). */
export async function readRepoFiles(root: string): Promise<Array<{ path: string; text: string }>> {
  const out: Array<{ path: string; text: string }> = [];
  const visit = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await visit(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const info = await stat(full);
      if (info.size > MAX_FILE_BYTES) continue;
      const buf = await readFile(full);
      if (!isText(buf)) continue;
      out.push({ path: relative(root, full).split(sep).join("/"), text: buf.toString("utf8") });
    }
  };
  await visit(root);
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

export function buildIndex(files: Array<{ path: string; text: string }>): RepoIndex {
  const windows = new Map<number, Map<string, Location[]>>();
  const add = (size: number, key: string, loc: Location) => {
    let map = windows.get(size);
    if (map === undefined) windows.set(size, (map = new Map()));
    const list = map.get(key);
    if (list === undefined) map.set(key, [loc]);
    else list.push(loc);
  };
  const indexed: RepoFile[] = [];
  files.forEach((f, fileNo) => {
    const raw = f.text.split(/\r?\n/);
    if (raw.length > 0 && raw[raw.length - 1] === "") raw.pop();
    const lines = raw.map(normalizeRepoLine);
    indexed.push({ path: f.path, text: f.text, lines, lineBytes: raw.map((l) => Buffer.byteLength(l, "utf8") + 1) });
    const size = Math.min(WINDOW, lines.length);
    if (size === 0) return;
    for (let i = 0; i + size <= lines.length; i++) {
      const key = lines.slice(i, i + size).join("\n");
      if (substance(key) < MIN_WINDOW_CHARS) continue;
      add(size, key, { file: fileNo, line: i });
    }
  });
  // A short file's text inside a longer file: add those places, so the short window is no
  // longer unique (it then counts as boilerplate, never as proof that the short file left).
  for (let size = 1; size < WINDOW; size++) {
    const map = windows.get(size);
    if (map === undefined) continue;
    indexed.forEach((f, fileNo) => {
      if (f.lines.length <= size) return; // the short files themselves are already in
      for (let i = 0; i + size <= f.lines.length; i++) {
        const list = map.get(f.lines.slice(i, i + size).join("\n"));
        if (list !== undefined) list.push({ file: fileNo, line: i });
      }
    });
  }
  return { files: indexed, windows };
}

/** A repository line is only trimmed (it has no tool prefix). */
function normalizeRepoLine(line: string): string {
  return line.trim();
}

export async function indexRepository(root: string): Promise<RepoIndex> {
  return buildIndex(await readRepoFiles(root));
}

export type ContentMatch = {
  /** Distinct repository lines recognized in what left. */
  distinctLines: number;
  /** Their size in the repository (bytes, newline included). */
  distinctBytes: number;
  /** Files with at least one recognized line (sorted). */
  files: string[];
};

/** Recognizes repository content in decoded text chunks. */
export function matchContent(index: RepoIndex, chunks: Iterable<string>): ContentMatch {
  const sizes = [...index.windows.keys()];
  const unique = new Set<string>(); // "file:line" of windows found once in the repository
  const ambiguous: Array<{ size: number; locations: Location[] }> = [];
  const credit = (set: Set<string>, loc: Location, size: number) => {
    for (let k = 0; k < size; k++) set.add(`${loc.file}:${loc.line + k}`);
  };
  const seenKeys = new Set<string>();
  for (const chunk of chunks) {
    const lines = chunk.split(/\r?\n/).map(normalizeLine);
    for (const size of sizes) {
      const map = index.windows.get(size) as Map<string, Location[]>;
      for (let i = 0; i + size <= lines.length; i++) {
        const key = lines.slice(i, i + size).join("\n");
        const locations = map.get(key);
        if (locations === undefined) continue;
        const seenKey = `${size}\u0000${key}`;
        if (seenKeys.has(seenKey)) continue; // the history repeats: count each window once
        seenKeys.add(seenKey);
        if (locations.length === 1) credit(unique, locations[0] as Location, size);
        else ambiguous.push({ size, locations });
      }
    }
  }
  const sent = new Set(unique);
  const creditedFiles = new Set([...unique].map((k) => Number(k.split(":")[0])));
  for (const { size, locations } of ambiguous) {
    const inCredited = locations.find((l) => creditedFiles.has(l.file));
    if (inCredited !== undefined) credit(sent, inCredited, size);
  }
  let distinctBytes = 0;
  const files = new Set<number>();
  for (const key of sent) {
    const [f, l] = key.split(":").map(Number) as [number, number];
    files.add(f);
    distinctBytes += index.files[f]?.lineBytes[l] ?? 0;
  }
  return {
    distinctLines: sent.size,
    distinctBytes,
    files: [...files].map((f) => (index.files[f] as RepoFile).path).sort(),
  };
}

/**
 * The repository files that contain a value (for naming where a secret came from). A value of
 * several lines comes from normalized text (lines trimmed): it is compared with the files' lines
 * normalized the same way, so a key block indented in its file is still found.
 */
export function filesContaining(index: RepoIndex, value: string): string[] {
  if (value === "") return [];
  if (!value.includes("\n")) return index.files.filter((f) => f.text.includes(value)).map((f) => f.path);
  const wanted = value.split("\n").map(normalizeRepoLine).join("\n");
  return index.files.filter((f) => f.lines.join("\n").includes(wanted)).map((f) => f.path);
}
