import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { WellKnownFiles } from "./generate.ts";

/** Writes the files under `outDir` (the site copies it to `web/dist/.well-known/`). Paths are ours. */
export async function writeWellKnown(outDir: string, files: WellKnownFiles): Promise<string[]> {
  const root = resolve(outDir);
  const written: string[] = [];
  for (const [rel, text] of Object.entries(files)) {
    const path = resolve(join(root, rel));
    if (!path.startsWith(`${root}${sep}`)) throw new Error(`refused path ${rel}`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text, { mode: 0o644 });
    written.push(rel);
  }
  return written.sort();
}
