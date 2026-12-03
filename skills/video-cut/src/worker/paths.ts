/**
 * Clip names and files: every name is one plain file inside /in (rule I3: the worker sees /in and /out only).
 */
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { CLIP_EXTENSIONS, CLIP_NAME_PATTERN } from "../limits.ts";
import { WorkerError } from "./errors.ts";

/** ffmpeg demuxer forced for a clip, chosen from the file's first bytes (never auto-detected). */
export type Container = "mov" | "matroska";

export type ClipFile = {
  name: string;
  path: string;
  bytes: number;
  container: Container;
};

/** Checks a clip name from job.json. `where` names the field in error messages. */
export function checkClipName(name: unknown, where: string): string {
  if (typeof name !== "string" || name.length === 0) {
    throw new WorkerError("BAD_CLIP_NAME", `${where}: must be a non-empty string`);
  }
  if (name.includes("\0")) throw new WorkerError("BAD_CLIP_NAME", `${where}: contains a NUL byte`);
  if (path.posix.isAbsolute(name) || path.win32.isAbsolute(name)) {
    throw new WorkerError("BAD_CLIP_NAME", `${where}: absolute paths are refused`);
  }
  if (name.includes("/") || name.includes("\\")) {
    throw new WorkerError("BAD_CLIP_NAME", `${where}: must be a file name inside /in, without folders`);
  }
  if (name.includes("..")) throw new WorkerError("BAD_CLIP_NAME", `${where}: ".." is refused`);
  if (!CLIP_NAME_PATTERN.test(name)) {
    throw new WorkerError("BAD_CLIP_NAME", `${where}: use letters, digits, ".", "_" and "-" (64 characters at most)`);
  }
  const extension = path.extname(name).toLowerCase();
  if (!(CLIP_EXTENSIONS as readonly string[]).includes(extension)) {
    throw new WorkerError("BAD_CLIP_NAME", `${where}: extension must be one of ${CLIP_EXTENSIONS.join(", ")}`);
  }
  return name;
}

/**
 * Resolves a checked clip name to a regular file directly inside `inDir`.
 * Refuses symbolic links, folders and files whose first bytes are not MP4/QuickTime or Matroska/WebM.
 */
export async function resolveClip(inDir: string, name: string): Promise<ClipFile> {
  const where = `clip "${name}"`;
  const root = await realpath(inDir);
  const candidate = path.join(root, name);
  if (path.dirname(candidate) !== root) throw new WorkerError("BAD_CLIP_NAME", `${where}: outside /in`);
  let stats;
  try {
    stats = await lstat(candidate);
  } catch {
    throw new WorkerError("CLIP_NOT_FOUND", `${where}: not found in /in`);
  }
  if (stats.isSymbolicLink()) throw new WorkerError("CLIP_NOT_FILE", `${where}: symbolic links are refused`);
  if (!stats.isFile()) throw new WorkerError("CLIP_NOT_FILE", `${where}: not a regular file`);
  if ((await realpath(candidate)) !== candidate) {
    throw new WorkerError("BAD_CLIP_NAME", `${where}: resolves outside /in`);
  }
  const container = sniffContainer(await readHead(candidate, 12));
  if (!container) {
    throw new WorkerError("UNSUPPORTED_FORMAT", `${where}: not an MP4, QuickTime, Matroska or WebM file`);
  }
  return { name, path: candidate, bytes: stats.size, container };
}

/** MP4/QuickTime: a known box type at offset 4. Matroska/WebM: the EBML magic. */
export function sniffContainer(head: Uint8Array): Container | null {
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    return "matroska";
  }
  if (head.length >= 8) {
    const box = String.fromCharCode(head[4] ?? 0, head[5] ?? 0, head[6] ?? 0, head[7] ?? 0);
    if (["ftyp", "moov", "mdat", "free", "skip", "wide", "pnot"].includes(box)) return "mov";
  }
  return null;
}

async function readHead(file: string, length: number): Promise<Uint8Array> {
  const handle = await open(file, "r");
  try {
    const buffer = new Uint8Array(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}
