/**
 * The exact manifest bytes of the skills (I5): `GET /api/skills/<id>/manifest` must return the
 * bytes whose keccak256 is the `manifestHash` stored in `SkillRegistry`, or nothing.
 *
 * The bytes are files on the server (`<dir>/<skill>/manifest.json`, or `<dir>/*.json`). Each
 * file is indexed by the keccak256 of its exact bytes, and also by the keccak256 of its
 * canonical JSON (a publisher may hash the canonical form of a pretty-printed file); the store
 * keeps the bytes that hash to the key, so what is served always matches the chain.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { keccak256 } from "viem";
import { canonicalJsonBytes } from "@am/sdk";

/** A manifest is small: refuse anything bigger. */
export const MAX_MANIFEST_BYTES = 64 * 1024;

export type ManifestStore = {
  /** The exact bytes whose keccak256 is `hash` (lowercase 0x-hex); undefined when we hold none. */
  get(hash: string): Uint8Array | undefined;
  readonly size: number;
};

export function manifestStoreOf(files: readonly Uint8Array[]): ManifestStore {
  const byHash = new Map<string, Uint8Array>();
  for (const bytes of files) {
    byHash.set(keccak256(bytes), bytes);
    try {
      const canonical = canonicalJsonBytes(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
      const hash = keccak256(canonical);
      if (!byHash.has(hash)) byHash.set(hash, canonical);
    } catch {
      // not JSON, or not canonicalizable (a float): only its exact bytes count
    }
  }
  return { get: (hash) => byHash.get(hash.toLowerCase()), size: byHash.size };
}

async function readSmallFile(path: string): Promise<Uint8Array | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) return null;
    return new Uint8Array(await readFile(path));
  } catch {
    return null;
  }
}

/** Reads `<dir>/*.json` and `<dir>/<name>/manifest.json` of each directory (missing directories are fine). */
export async function loadManifestStore(dirs: readonly string[]): Promise<ManifestStore> {
  const files: Uint8Array[] = [];
  for (const dir of dirs) {
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries.slice(0, 500)) {
      if (entry.name.startsWith(".")) continue;
      const path = entry.isDirectory() ? join(dir, entry.name, "manifest.json") : entry.isFile() && entry.name.endsWith(".json") ? join(dir, entry.name) : null;
      if (path === null) continue;
      const bytes = await readSmallFile(path);
      if (bytes) files.push(bytes);
    }
  }
  return manifestStoreOf(files);
}
