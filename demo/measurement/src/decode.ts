/**
 * Decoding what the agent sent (design doc § 1.7, trap 3): request bodies are JSON, so the
 * repository content inside them is escaped (`\n`, `\"`). We parse the body and collect every
 * string value (messages, system prompt, tool results, tool inputs); a string that is itself JSON
 * (OpenAI tool-call `arguments`) is parsed and walked too. A body that is not JSON is kept as text.
 *
 * Skipped: opaque values that are not text the agent read (thinking `signature`, base64 image
 * `data`), which would only add false secret hits.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RecordedRequest } from "./relay.ts";

const OPAQUE_KEYS = new Set(["signature", "encrypted_content"]);
const MAX_DEPTH = 64;

function walk(value: unknown, out: string[], depth: number, key: string | null): void {
  if (depth > MAX_DEPTH) return;
  if (typeof value === "string") {
    if (key !== null && OPAQUE_KEYS.has(key)) return;
    out.push(value);
    const trimmed = value.trim();
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try {
        walk(JSON.parse(trimmed), out, depth + 1, null);
      } catch {
        // not JSON: the string itself is already kept
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) walk(item, out, depth + 1, null);
    return;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    // An image or document source: `{ type: "base64", media_type, data }`.
    const base64Source = record.type === "base64" || typeof record.media_type === "string";
    for (const [k, v] of Object.entries(record)) {
      if (base64Source && k === "data") continue;
      walk(v, out, depth + 1, k);
    }
  }
}

/** The decoded text chunks of one request body. */
export function bodyTexts(body: Uint8Array | string): string[] {
  const text = typeof body === "string" ? body : Buffer.from(body).toString("utf8");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return text === "" ? [] : [text];
  }
  const out: string[] = [];
  walk(json, out, 0, null);
  return out;
}

/**
 * One line as an agent shows it, made comparable with the repository: line-number prefixes of
 * the usual tools removed (`cat -n` style `   12\t`, `12→`, `12 | `, and OpenCode's read tool,
 * `12: `), then trimmed. A repository line that itself starts with a number and `: ` loses that
 * number when it is not inside a read result: it is then not recognized (the count rather undercounts).
 */
export function normalizeLine(line: string): string {
  return line.replace(/^\s*\d{1,7}(?:\t|→| \| ?|: )/, "").trim();
}

export type Recording = { dir: string; requests: RecordedRequest[] };

/** Reads a recording folder written by the relay. */
export async function readRecording(dir: string): Promise<Recording> {
  let text: string;
  try {
    text = await readFile(join(dir, "requests.jsonl"), "utf8");
  } catch {
    return { dir, requests: [] };
  }
  const requests: RecordedRequest[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const r = JSON.parse(line) as RecordedRequest;
    if (r.v !== 1 || typeof r.file !== "string" || !/^bodies\/\d{6}\.body$/.test(r.file)) throw new Error(`${dir}: unexpected recording line`);
    requests.push(r);
  }
  requests.sort((a, b) => a.seq - b.seq);
  return { dir, requests };
}

export async function readBody(recording: Recording, request: RecordedRequest): Promise<Buffer> {
  return readFile(join(recording.dir, request.file));
}
