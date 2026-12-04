/**
 * The build context: a copy of the creator's package in a folder of ours, with limits.
 *
 * - Only regular files and folders are copied. Symbolic links, sockets and devices are never
 *   followed nor copied (a link could point at the host's files); each one is a problem.
 * - `node_modules` and `.git` are skipped: the image is built from the creator's source and the
 *   Dockerfile only (a prebuilt dependency folder is not source).
 * - Limits: number of files, size of one file, total size, depth, name characters.
 * - The Docker build then reads this copy, never the creator's folder.
 */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const CONTEXT_LIMITS = {
  maxFiles: 2000,
  maxFileBytes: 20 * 1024 * 1024,
  maxTotalBytes: 50 * 1024 * 1024,
  maxDepth: 12,
} as const;

export type ContextLimits = { maxFiles: number; maxFileBytes: number; maxTotalBytes: number; maxDepth: number };

/** Folders never copied into the build context. */
export const SKIPPED_DIRS = new Set(["node_modules", ".git"]);

/** A path segment we accept: printable, no control character, no backslash, not `.` or `..`. */
const SAFE_SEGMENT = /^[A-Za-z0-9._@+=,-][A-Za-z0-9._@+=, -]{0,254}$/;

export type StagedFile = { path: string; bytes: number; sha256: string };

export type StagedContext = {
  dir: string;
  files: StagedFile[];
  totalBytes: number;
  problems: string[];
};

/** Reads a regular file without following a link (a file swapped for a link after `lstat` is refused). */
async function readNoFollow(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new ContextError("a package file changed while it was copied");
    if (info.size > maxBytes) throw new ContextError(`a package file is larger than ${maxBytes} bytes`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

export class ContextError extends Error {
  override name = "ContextError";
}

/**
 * Copies `source` into `dest` (an empty folder of ours). Throws `ContextError` when a limit is
 * passed (the package is refused); records skipped links as problems (also a refusal).
 */
export async function stageContext(source: string, dest: string, limits: ContextLimits = CONTEXT_LIMITS): Promise<StagedContext> {
  const files: StagedFile[] = [];
  const problems: string[] = [];
  let total = 0;

  async function walk(rel: string, depth: number): Promise<void> {
    if (depth > limits.maxDepth) throw new ContextError(`the package is nested deeper than ${limits.maxDepth} folders`);
    const absolute = rel === "" ? source : join(source, rel);
    const entries = await readdir(absolute, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (!SAFE_SEGMENT.test(entry.name) || entry.name === "." || entry.name === "..") {
        problems.push(`unsupported file name: ${JSON.stringify(childRel).slice(0, 80)}`);
        continue;
      }
      const info = await lstat(join(source, childRel));
      if (info.isSymbolicLink()) {
        problems.push(`symbolic link not allowed: ${childRel}`);
        continue;
      }
      if (info.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        await mkdir(join(dest, childRel), { recursive: true });
        await walk(childRel, depth + 1);
        continue;
      }
      if (!info.isFile()) {
        problems.push(`not a regular file: ${childRel}`);
        continue;
      }
      if (info.size > limits.maxFileBytes) throw new ContextError(`${childRel} is larger than ${limits.maxFileBytes} bytes`);
      total += info.size;
      if (total > limits.maxTotalBytes) throw new ContextError(`the package is larger than ${limits.maxTotalBytes} bytes`);
      if (files.length + 1 > limits.maxFiles) throw new ContextError(`the package has more than ${limits.maxFiles} files`);
      const bytes = await readNoFollow(join(source, childRel), limits.maxFileBytes);
      await writeFile(join(dest, childRel), bytes, { mode: 0o644, flag: "wx" });
      files.push({ path: childRel, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    }
  }

  const root = await lstat(source).catch(() => null);
  if (root === null || !root.isDirectory()) throw new ContextError("the skill package must be a folder");
  await mkdir(dest, { recursive: true });
  await walk("", 0);
  return { dir: dest, files, totalBytes: total, problems };
}
