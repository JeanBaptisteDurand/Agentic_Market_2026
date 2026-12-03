/**
 * Files in the config folder (`~/.config/<name>/`): the folder is 0700, secret files are 0600,
 * and every update is atomic (a temporary file in the same folder, then a rename), so a crash
 * never leaves half a wallet. Nothing here ever prints a file's content.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

export const DIR_MODE = 0o700;
export const SECRET_MODE = 0o600;

/** Creates the folder (and its parents) and makes it private to the user. */
export async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  await chmod(dir, DIR_MODE);
}

/** The file's text, or null when it does not exist. */
export async function readTextIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

export function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

function isAlreadyExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "EEXIST";
}

/**
 * Creates a file only if it does not exist yet (`O_EXCL`), with the given mode.
 * Returns false, and leaves the file untouched, when it already exists.
 */
export async function createExclusive(path: string, content: string, mode = SECRET_MODE): Promise<boolean> {
  await ensurePrivateDir(dirname(path));
  let handle;
  try {
    handle = await open(path, "wx", mode);
  } catch (error) {
    if (isAlreadyExists(error)) return false;
    throw error;
  }
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await chmod(path, mode);
  return true;
}

/** Replaces a file atomically: a temporary file with the mode, then a rename over the target. */
export async function writeAtomic(path: string, content: string | Uint8Array, mode = SECRET_MODE): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  const temp = join(dir, `.${randomBytes(6).toString("hex")}.tmp`);
  const handle = await open(temp, "wx", mode);
  try {
    if (typeof content === "string") await handle.writeFile(content, "utf8");
    else await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await chmod(temp, mode);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** Appends one line to a file created with the given mode (receipts.jsonl). */
export async function appendLine(path: string, line: string, mode = SECRET_MODE): Promise<void> {
  if (line.includes("\n")) throw new Error("a line cannot contain a line break");
  await mkdir(dirname(path), { recursive: true });
  const handle = await open(path, "a", mode);
  try {
    await handle.writeFile(`${line}\n`, "utf8");
  } finally {
    await handle.close();
  }
  await chmod(path, mode);
}

/** The permission bits of a file (for tests and `wallet` checks). */
export async function modeOf(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777;
}

/**
 * A small cross-process lock: a folder created atomically next to the file it protects.
 * Two processes (the bridge and the MCP server) share the day's spending: the lock makes
 * "read the total, check the cap, add the amount" one step for both.
 */
export async function withFileLock<T>(lockPath: string, task: () => Promise<T>, options: { timeoutMs?: number; staleMs?: number } = {}): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const staleMs = options.staleMs ?? 30_000;
  const started = Date.now();
  await mkdir(dirname(lockPath), { recursive: true });
  for (;;) {
    try {
      await mkdir(lockPath);
      break;
    } catch (error) {
      if (!isAlreadyExists(error)) throw error;
      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > staleMs) {
          await rm(lockPath, { recursive: true, force: true });
          continue;
        }
      } catch (statError) {
        if (!isNotFound(statError)) throw statError;
        continue;
      }
      if (Date.now() - started > timeoutMs) throw new Error(`could not take the lock ${lockPath} in ${timeoutMs} ms`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  try {
    return await task();
  } finally {
    await rm(lockPath, { recursive: true, force: true });
  }
}
