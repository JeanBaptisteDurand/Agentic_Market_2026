/**
 * The Solidity sources of a call.
 *
 * The gate never keeps the caller's file names: each file is `/in/files-<n><ext>` (`files-1.sol`,
 * `files-2.txt`). Each input file is one of:
 *
 * - **one source** (the usual case: a `.sol` file, or any text file): the report names it by its
 *   gate name, which `skill_run` maps back to the caller's path;
 * - a **text bundle**: sources one after the other, each after a line `// File: <path>.sol`
 *   (`// File <path>.sol`, as Hardhat's flatten writes it, works too), named by those paths;
 * - a **Solidity standard JSON input** sent as text (`{ "language": "Solidity", "sources": { "<path>": { "content": "…" } } }`,
 *   the format solc reads; a Hardhat build-info file, which wraps it in `input`, works too), named by its paths.
 *
 * A text that does not parse as Solidity is skipped with a note. Pure: no file, no clock.
 */

export type SourceText = {
  /** The path the report names (a label only: never opened). */
  path: string;
  /** The input file it came from (the gate's name). */
  from: string;
  text: string;
  /** True for the text before the first `// File:` line of a bundle: dropped when it holds no code. */
  preamble: boolean;
};

export type SkippedSource = { path: string; from: string; reason: string };

export type InputFile = { name: string; text: string | null };

const MARKER = /^[ \t]*\/\/[ \t]*File:?[ \t]+(\S+\.sol)[ \t]*$/;

/** Control, zero-width, bidirectional and other hidden characters, removed from a path (built from code points). */
const range = (from: number, to: number) => `${String.fromCharCode(from)}-${String.fromCharCode(to)}`;
const HIDDEN = new RegExp(`[${range(0x00, 0x1f)}${range(0x7f, 0x9f)}${range(0x200b, 0x200f)}${range(0x2028, 0x202e)}${range(0x2060, 0x2064)}${String.fromCharCode(0xfeff)}]`, "g");

/** A path as a label: forward slashes, no control character, no leading `./`, at most 200 characters. */
export function cleanPath(path: string): string {
  const clean = path
    .replace(HIDDEN, "")
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .trim();
  const chars = Array.from(clean);
  return chars.length > 200 ? `…${chars.slice(-199).join("")}` : clean || "(no name)";
}

function fromJson(file: InputFile, text: string): { sources: SourceText[]; skipped: SkippedSource[] } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { sources: [], skipped: [{ path: file.name, from: file.name, reason: "not valid JSON" }] };
  }
  const record = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  const top = record(json);
  const input = top !== null && record(top["sources"]) === null ? record(top["input"]) : top;
  const sources = input === null ? null : record(input["sources"]);
  if (input === null || sources === null) return { sources: [], skipped: [{ path: file.name, from: file.name, reason: "JSON without a sources object (a Solidity standard JSON input has one)" }] };
  const language = input["language"];
  if (language !== undefined && language !== "Solidity") return { sources: [], skipped: [{ path: file.name, from: file.name, reason: "a standard JSON input for another language than Solidity" }] };
  const out: SourceText[] = [];
  const skipped: SkippedSource[] = [];
  for (const [rawPath, entry] of Object.entries(sources)) {
    const path = cleanPath(rawPath);
    const content = record(entry)?.["content"];
    if (typeof content === "string") out.push({ path, from: file.name, text: content, preamble: false });
    else skipped.push({ path, from: file.name, reason: "no content in the standard JSON input (only URLs)" });
  }
  if (out.length === 0 && skipped.length === 0) skipped.push({ path: file.name, from: file.name, reason: "a standard JSON input with no source" });
  return { sources: out, skipped };
}

function fromText(file: InputFile, text: string): SourceText[] {
  const lines = text.split(/\r\n|\r|\n/);
  const markers: Array<{ at: number; path: string }> = [];
  lines.forEach((line, at) => {
    const m = MARKER.exec(line);
    if (m !== null) markers.push({ at, path: cleanPath(m[1] ?? "") });
  });
  if (markers.length === 0) return [{ path: file.name, from: file.name, text, preamble: false }];
  const out: SourceText[] = [];
  const head = lines.slice(0, markers[0]!.at).join("\n");
  if (head.trim() !== "") out.push({ path: file.name, from: file.name, text: head, preamble: true });
  markers.forEach((marker, k) => {
    const end = markers[k + 1]?.at ?? lines.length;
    out.push({ path: marker.path, from: file.name, text: lines.slice(marker.at + 1, end).join("\n"), preamble: false });
  });
  return out;
}

/** The sources of the input files, in their order. */
export function collectSources(files: readonly InputFile[]): { sources: SourceText[]; skipped: SkippedSource[] } {
  const sources: SourceText[] = [];
  const skipped: SkippedSource[] = [];
  for (const file of files) {
    if (file.text === null) {
      skipped.push({ path: file.name, from: file.name, reason: "not UTF-8 text" });
      continue;
    }
    const text = file.text.startsWith(String.fromCharCode(0xfeff)) ? file.text.slice(1) : file.text;
    if (text.trimStart().startsWith("{")) {
      const json = fromJson(file, text);
      sources.push(...json.sources);
      skipped.push(...json.skipped);
      continue;
    }
    sources.push(...fromText(file, text));
  }
  return { sources, skipped };
}

/** Dependencies (npm packages, Foundry libraries, Remix's `.deps`): read for their names, not checked. */
const DEPENDENCY = /^@|(?:^|\/)node_modules\/|^lib\/|(?:^|\/)(?:forge-std|ds-test)\/|^hardhat\/|(?:^|\/)\.deps\//;
/** Tests and scripts (Foundry's `.t.sol` and `.s.sol`, test and script folders): read for their names, not checked. */
const TEST_OR_SCRIPT = /\.[ts]\.sol$|(?:^|\/)(?:test|tests|script|scripts)\//;

/** A Foundry test or script imports forge-std (or ds-test): known by its content when its path is a gate name. */
const IMPORTS_TEST_LIBRARY = /^[ \t]*import\b[^;]*["'](?:forge-std|ds-test)\//m;
/** The header line of every OpenZeppelin Contracts file. */
const OPENZEPPELIN_HEADER = /^[ \t]*\/\/[ \t]*OpenZeppelin Contracts\b/m;

/**
 * Why a source is not checked unless the request names it, or null: by its path (a bundle's or a
 * standard JSON input's), or by its content (a plain file only has its gate name).
 */
export function notCheckedReason(path: string, text = ""): string | null {
  if (DEPENDENCY.test(path)) return "a dependency (name it in the request to check it)";
  if (TEST_OR_SCRIPT.test(path)) return "a test or a script (name it in the request to check it)";
  if (OPENZEPPELIN_HEADER.test(text)) return "a dependency: an OpenZeppelin Contracts file (name it in the request to check it)";
  if (IMPORTS_TEST_LIBRARY.test(text)) return "a test or a script: it imports forge-std (name it in the request to check it)";
  return null;
}
