/**
 * Copies the template under a new skill id (the first step of docs/creators.md):
 *
 *   node skills/_template/scripts/new-skill.ts <skill id>              → skills/<skill id>/
 *   node skills/_template/scripts/new-skill.ts <skill id> --to <dir>
 *
 * Copies every file but `node_modules`, this `scripts/` folder and the template's own test
 * (`test/template.test.ts`), and writes the new id where the package names it: the manifest's
 * `name` and placeholder `image`, the gate config's `skill`, the compose example's `name` and
 * `manifest`, the package name and description, the title of `machine/README.md`; `README.md`
 * becomes a short page for the new skill. The logic and the checks are not changed. Refuses an
 * id the manifest schema refuses, an id with a word that addresses an agent or asks for a secret
 * (`test/names.ts`), an id starting with `template`, a destination that exists, and any link in
 * the template.
 * Then: `pnpm install`, change `src/count.ts`, and run the tests.
 */
import { lstat, mkdir, readdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { BRAND, SkillIdSchema } from "@am/sdk";
import { nameProblem } from "../test/names.ts";

export const TEMPLATE_DIR = resolve(import.meta.dirname, "..");
export const TEMPLATE_ID = "template-word-count";
/** Paths (relative, with `/`) never copied into a new skill. */
const NOT_COPIED = new Set(["node_modules", "scripts", "test/template.test.ts"]);

export class NewSkillError extends Error {
  override name = "NewSkillError";
}

async function copyTree(from: string, to: string, root: string): Promise<string[]> {
  const copied: string[] = [];
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const rel = relative(root, source).split("\\").join("/");
    if (NOT_COPIED.has(rel)) continue;
    const info = await lstat(source);
    if (info.isSymbolicLink()) throw new NewSkillError(`the template holds a link (${rel}): not copied`);
    if (info.isDirectory()) copied.push(...(await copyTree(source, join(to, entry.name), root)));
    else if (info.isFile()) {
      await copyFile(source, join(to, entry.name));
      copied.push(rel);
    } else throw new NewSkillError(`the template holds a special file (${rel}): not copied`);
  }
  return copied;
}

async function editJson(path: string, edit: (json: Record<string, unknown>) => void): Promise<void> {
  const json = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  edit(json);
  await writeFile(path, `${JSON.stringify(json, null, 2)}\n`);
}

/** Makes `<to>` a copy of the template named `<id>`; returns the files copied (relative paths). */
export async function newSkill(options: { id: string; to: string; from?: string }): Promise<string[]> {
  const { id } = options;
  if (!SkillIdSchema.safeParse(id).success) throw new NewSkillError("the skill id must look like video-cut: lower case letters and digits, joined by single hyphens, 40 characters at most");
  const named = nameProblem("the skill id", id);
  if (named !== null) throw new NewSkillError(named);
  if (id.startsWith("template")) throw new NewSkillError("choose your own skill id (template ids are for the template)");
  const to = resolve(options.to);
  if (await lstat(to).then(() => true, () => false)) throw new NewSkillError(`${to} already exists`);
  const copied = await copyTree(options.from ?? TEMPLATE_DIR, to, options.from ?? TEMPLATE_DIR);

  await editJson(join(to, "manifest.json"), (m) => {
    m.name = id;
    m.image = `pending.invalid/${id}@sha256:${"0".repeat(64)}`;
  });
  await editJson(join(to, "machine", "gate.json"), (g) => {
    g.skill = id;
  });
  await editJson(join(to, "machine", "compose.example.json"), (c) => {
    c.name = `${BRAND.name}-${id}`;
    c.manifest = `skills/${id}/manifest.json`;
  });
  await editJson(join(to, "package.json"), (p) => {
    p.name = `@am/skill-${id}`;
    p.description = `The sealed skill ${id}, made from the sealed skill template: its worker reads /in and writes /out, with no network.`;
    const scripts = p.scripts as Record<string, string> | undefined;
    if (scripts) delete scripts["new-skill"];
  });
  const machineReadme = join(to, "machine", "README.md");
  await writeFile(machineReadme, (await readFile(machineReadme, "utf8")).replace(/^# .*$/m, `# \`${id}\` on the skill base`));
  await writeFile(join(to, "README.md"), skillReadme(id));
  return copied;
}

/** The README of a new skill: a short page the creator completes (the template's own README is not copied as it is). */
function skillReadme(id: string): string {
  return [
    `# The sealed skill \`${id}\``,
    "",
    "Made from the sealed skill template (`skills/_template`). Write here what the skill does, its",
    "inputs and its output: this page is for the people who review the package, never for the",
    "user's agent (it reads only the manifest's summary, filtered, in the SKILL.md we generate).",
    "",
    "The path, the rules and what the creator earns: [`docs/creators.md`](../../docs/creators.md).",
    "",
    "## Commands",
    "",
    "```sh",
    `pnpm --filter @am/skill-${id} test          # offline: the logic and the checks of the verifier, skill_add and the machine`,
    `node services/verifier/src/cli.ts skills/${id} --dry-run --out /tmp/verify-reports   # with Docker`,
    "```",
    "",
    "Only `package.json` and `src/` reach the worker image (`.dockerignore`, and the `COPY` lines of",
    "the `Dockerfile`, always under `/app`): add a line to both for any other file the worker reads.",
    "",
  ].join("\n");
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isMain) {
  try {
    const { values, positionals } = parseArgs({ options: { to: { type: "string" } }, allowPositionals: true, strict: true });
    if (positionals.length !== 1) throw new NewSkillError("usage: node skills/_template/scripts/new-skill.ts <skill id> [--to <dir>]");
    const id = positionals[0] as string;
    const to = values.to ?? join(TEMPLATE_DIR, "..", id);
    await newSkill({ id, to });
    process.stdout.write(`${to}: copied from the template as ${id}\nnext: pnpm install, change src/count.ts and the manifest's tool, then pnpm --filter @am/skill-${id} test\n`);
  } catch (error) {
    process.stderr.write(`new-skill: ${error instanceof Error ? error.message : "failed"}\n`);
    process.exitCode = 1;
  }
}
