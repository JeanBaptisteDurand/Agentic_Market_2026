/**
 * Which workspace packages a machine image keeps (`docker/machine.Dockerfile`): the role's package
 * and every workspace package it depends on at run time (`dependencies` and
 * `optionalDependencies`, followed transitively), nothing else. So the skill gate of video-cut
 * keeps `skills/video-cut` (`@am/skill-video-cut`, the plan maker its driver loads), and the
 * gateway's image carries no skill, no service, no CLI.
 *
 * Node built-ins only: it runs in the image's build stage, before any of our package is usable.
 */
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export type WorkspacePackage = { name: string; dir: string; deps: string[] };

/** The `packages:` globs of `pnpm-workspace.yaml` (only `dir/*` and `dir` forms, as ours). */
export function workspaceGlobs(yamlText: string): string[] {
  const globs: string[] = [];
  let inPackages = false;
  for (const raw of yamlText.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "");
    if (/^\S/.test(line)) inPackages = /^packages\s*:\s*$/.test(line.trim());
    else if (inPackages) {
      const m = /^\s*-\s*["']?([^"'\s]+)["']?\s*$/.exec(line);
      if (m) globs.push(m[1] as string);
    }
  }
  return globs;
}

/** Every workspace package under `root`, with its run-time workspace dependencies. */
export function listWorkspace(root: string): WorkspacePackage[] {
  const globs = workspaceGlobs(readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"));
  const dirs: string[] = [];
  for (const glob of globs) {
    if (glob.endsWith("/*")) {
      const parent = join(root, glob.slice(0, -2));
      if (!existsSync(parent)) continue;
      for (const name of readdirSync(parent).sort()) if (statSync(join(parent, name)).isDirectory()) dirs.push(join(parent, name));
    } else if (!glob.includes("*")) dirs.push(join(root, glob));
    else throw new Error(`unsupported workspace glob: ${glob}`);
  }
  const out: WorkspacePackage[] = [];
  for (const dir of dirs) {
    const file = join(dir, "package.json");
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, "utf8")) as { name?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
    if (typeof pkg.name !== "string") continue;
    const deps = Object.entries({ ...pkg.dependencies, ...pkg.optionalDependencies })
      .filter(([, spec]) => spec.startsWith("workspace:"))
      .map(([name]) => name);
    out.push({ name: pkg.name, dir: relative(root, dir).split("\\").join("/"), deps });
  }
  return out;
}

/** The folders (relative to the root) of `name` and of every workspace package it needs at run time. */
export function runtimeClosure(packages: readonly WorkspacePackage[], name: string): string[] {
  const byName = new Map(packages.map((p) => [p.name, p]));
  if (!byName.has(name)) throw new Error(`${name} is not a workspace package`);
  const seen = new Set<string>();
  const stack = [name];
  while (stack.length > 0) {
    const next = stack.pop() as string;
    if (seen.has(next)) continue;
    const pkg = byName.get(next);
    if (!pkg) throw new Error(`${next} is not a workspace package`);
    seen.add(next);
    stack.push(...pkg.deps);
  }
  return packages.filter((p) => seen.has(p.name)).map((p) => p.dir).sort();
}

/** Removes every workspace package folder `name` does not need at run time; returns what is kept and removed. */
export function pruneWorkspace(root: string, name: string): { kept: string[]; removed: string[] } {
  const packages = listWorkspace(root);
  const kept = runtimeClosure(packages, name);
  const removed = packages.map((p) => p.dir).filter((dir) => !kept.includes(dir)).sort();
  for (const dir of removed) rmSync(join(root, dir), { recursive: true, force: true });
  return { kept, removed };
}
