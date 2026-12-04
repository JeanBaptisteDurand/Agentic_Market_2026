/**
 * Deploy step: copies the discovery files that `services/well-known` generated (spec S4 § 3,
 * docs/contracts/services.md) into the built site, under `dist/.well-known/`. It writes nothing of
 * its own: no file is invented; without the generated folder it stops and says so.
 *
 *   pnpm --filter @am/web build
 *   node services/well-known/src/cli.ts --out <dir> --domain <host> …   # lane E's generator
 *   node web/scripts/well-known.ts <dir>                                 # this step
 *
 * Only the files the generator writes are copied: `agent-skills/index.json`,
 * `agent-skills/<skill id>/SKILL.md`, `ucp`, `agent-registration.json`. Anything else, a link, a
 * file over 1 MB, or a JSON file that does not parse is refused, and nothing is copied.
 * `/.well-known/ucp` has no extension: serve it as `application/json` (web/README.md, Caddy).
 */
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SKILL_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const MAX_FILE_BYTES = 1024 * 1024;
/** The files the generator writes, relative to its output folder. */
export const REQUIRED = ["agent-skills/index.json", "ucp", "agent-registration.json"] as const;

export class WellKnownError extends Error {
  override name = "WellKnownError";
}

function allowed(rel: string): boolean {
  if ((REQUIRED as readonly string[]).includes(rel)) return true;
  const m = /^agent-skills\/([^/]+)\/SKILL\.md$/.exec(rel);
  return m !== null && SKILL_ID.test(m[1]!) && m[1]!.length <= 40;
}

async function list(root: string, dir = root): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const rel = relative(root, path).split(sep).join("/");
    if (entry.isSymbolicLink()) throw new WellKnownError(`refused: ${rel} is a link`);
    if (entry.isDirectory()) out.push(...(await list(root, path)));
    else if (entry.isFile()) out.push(rel);
    else throw new WellKnownError(`refused: ${rel} is not a file`);
  }
  return out;
}

/** Checks the generated folder, then replaces `<dist>/.well-known/` with its files. Returns what was copied. */
export async function copyWellKnown(sourceDir: string, distDir: string): Promise<string[]> {
  const source = resolve(sourceDir);
  const info = await lstat(source).catch(() => null);
  if (!info || !info.isDirectory()) {
    throw new WellKnownError(`no generated folder at ${sourceDir}: run services/well-known first (it writes nothing while an input is missing)`);
  }
  const files = (await list(source)).sort();
  const refused = files.filter((f) => !allowed(f));
  if (refused.length > 0) throw new WellKnownError(`refused: unexpected files ${refused.slice(0, 5).join(", ")}`);
  const missing = REQUIRED.filter((f) => !files.includes(f));
  if (missing.length > 0) throw new WellKnownError(`missing: ${missing.join(", ")}`);
  const contents = new Map<string, Buffer>();
  for (const rel of files) {
    const bytes = await readFile(join(source, rel));
    if (bytes.length > MAX_FILE_BYTES) throw new WellKnownError(`refused: ${rel} is over 1 MB`);
    if (!rel.endsWith(".md")) {
      try {
        JSON.parse(bytes.toString("utf8"));
      } catch {
        throw new WellKnownError(`refused: ${rel} is not JSON`);
      }
    }
    contents.set(rel, bytes);
  }
  const target = join(resolve(distDir), ".well-known");
  if (!(await lstat(resolve(distDir)).catch(() => null))?.isDirectory()) throw new WellKnownError(`no built site at ${distDir}: run the site's build first`);
  await rm(target, { recursive: true, force: true });
  for (const [rel, bytes] of contents) {
    const path = join(target, ...rel.split("/"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes, { mode: 0o644 });
  }
  return files;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const source = process.argv[2] ?? process.env.WELL_KNOWN_OUT_DIR;
  const dist = process.argv[3] ?? fileURLToPath(new URL("../dist", import.meta.url));
  if (!source) {
    console.error("usage: node web/scripts/well-known.ts <generated folder> [dist folder]  (or WELL_KNOWN_OUT_DIR)");
    process.exit(2);
  }
  copyWellKnown(source, dist).then(
    (files) => console.log(`copied ${files.length} discovery files to ${join(dist, ".well-known")}`),
    (error: unknown) => {
      console.error(error instanceof WellKnownError ? error.message : "the discovery files could not be copied");
      process.exit(1);
    },
  );
}
