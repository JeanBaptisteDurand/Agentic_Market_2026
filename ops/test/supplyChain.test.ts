// Red team goal 8 (the supply chain and the install paths): what a person or a machine of ours runs
// must be named by something that cannot change under us.
// - S8-4: every Dockerfile base image (and the default of a build argument used as one) by its sha256
//   digest, and no `# syntax=` frontend image pulled by tag; the VPS compose's images by digest too.
// - every dependency at an exact version, no install script of our own, the package manager exact.
// - S8-1, S8-2: no code or manifest of ours runs `npx` with a package name that has no exact version
//   (the npm name is not ours yet: whoever publishes it first would run on every machine).
// - no `curl … | sh` style pipe from the network into a shell.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
  .split("\0")
  .filter((p) => p !== "" && !p.startsWith("contracts/lib/"));
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const DIGEST = /@sha256:[0-9a-f]{64}$/;

const dockerfiles = tracked.filter((p) => /(?:^|\/|\.)Dockerfile$/.test(basename(p)) || basename(p) === "Dockerfile");

/** The problems of one Dockerfile: bases by tag, a default by tag, a frontend by tag. */
function dockerfileProblems(text: string): string[] {
  const problems: string[] = [];
  const defaults = new Map<string, string | null>();
  const stages = new Set<string>();
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    const syntax = /^#\s*syntax\s*=\s*(\S+)/i.exec(line);
    if (syntax && !DIGEST.test(syntax[1] as string)) problems.push(`line ${i + 1}: # syntax= frontend not pinned by digest`);
    const arg = /^ARG\s+([A-Za-z_][A-Za-z0-9_]*)(?:=(\S+))?/.exec(line);
    if (arg) defaults.set(arg[1] as string, arg[2] ?? null);
    const from = /^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
    if (!from) continue;
    const image = from[1] as string;
    const isStage = stages.has(image.toLowerCase());
    if (from[2]) stages.add(from[2].toLowerCase());
    if (isStage) continue;
    const variable = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(image);
    if (variable) {
      const value = defaults.get(variable[1] as string);
      // An argument without a default must be given by the builder (by digest, as its comment says).
      if (value !== undefined && value !== null && !DIGEST.test(value)) problems.push(`line ${i + 1}: FROM ${image} defaults to ${value}, a tag`);
      continue;
    }
    if (image !== "scratch" && !DIGEST.test(image)) problems.push(`line ${i + 1}: FROM ${image} is a tag`);
  }
  return problems;
}

describe("S8-4: images by digest", () => {
  it("finds the Dockerfiles", () => {
    expect(dockerfiles).toEqual(expect.arrayContaining(["enclave/deploy/docker/machine.Dockerfile", "enclave/fleet-host/deploy/fleet-host.Dockerfile", "ops/vps/services.Dockerfile", "skills/video-cut/Dockerfile"]));
  });

  it("the checker catches a tag, a tagged default and a tagged frontend", () => {
    expect(dockerfileProblems("ARG NODE_IMAGE=node:24.23.0-slim\nFROM ${NODE_IMAGE} AS build\nFROM ${NODE_IMAGE}\n")).toHaveLength(2);
    expect(dockerfileProblems("# syntax=docker/dockerfile:1.7\nFROM node@sha256:" + "a".repeat(64) + "\n")).toHaveLength(1);
    expect(dockerfileProblems("FROM node:24\n")).toHaveLength(1);
    expect(dockerfileProblems(`FROM node@sha256:${"a".repeat(64)} AS build\nFROM build\n`)).toEqual([]);
  });

  it("every Dockerfile of the repository pins its bases by digest", () => {
    const all = Object.fromEntries(dockerfiles.map((p) => [p, dockerfileProblems(read(p))]));
    expect(Object.fromEntries(Object.entries(all).filter(([, v]) => v.length > 0))).toEqual({});
  });

  it("the VPS compose pins every image it pulls by digest (a local build is named <name>:local)", () => {
    const images = [...read("ops/vps/compose.yaml").matchAll(/^\s*image:\s*(\S+)/gm)].map((m) => m[1] as string);
    expect(images.length).toBeGreaterThan(0);
    expect(images.filter((image) => !DIGEST.test(image) && !/^[a-z0-9-]+:local$/.test(image))).toEqual([]);
  });
});

describe("exact versions, no install scripts", () => {
  const manifests = tracked.filter((p) => basename(p) === "package.json");

  it("every dependency is exact or a workspace link, and no package of ours has an install script", () => {
    const loose: string[] = [];
    for (const path of manifests) {
      const pkg = JSON.parse(read(path));
      for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
        for (const [name, version] of Object.entries((pkg[field] ?? {}) as Record<string, string>)) {
          if (!/^(?:workspace:\*|\d+\.\d+\.\d+)$/.test(version)) loose.push(`${path} ${name}@${version}`);
        }
      }
      for (const hook of ["preinstall", "install", "postinstall", "prepare", "prepublish"]) {
        if (pkg.scripts?.[hook]) loose.push(`${path} scripts.${hook}`);
      }
    }
    expect(loose).toEqual([]);
    expect(JSON.parse(read("package.json")).packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+(?:\+sha\d+\.[0-9a-f]+)?$/);
  });
});

describe("S8-1, S8-2: no npm name without an exact version, no network piped into a shell", () => {
  const code = tracked.filter(
    (p) =>
      /^(?:packages|services|enclave|skills|demo)\/[^/]+\/(?:src|mcp|hooks|scripts|\.claude-plugin)\//.test(p) ||
      /^(?:web\/src|ops\/src|ops\/scripts|ops\/rehearsal\/src)\//.test(p) ||
      p === ".claude-plugin/marketplace.json",
  );
  /**
   * `npx [flags] <name>` in a line or a template (`npx ${SITE.cli} init`), or an array
   * `["npx", <flags>, <name>]` where the name is a string, an identifier or a template.
   */
  const NPX = /\bnpx(?:\s+--?[a-z-]+)*\s+(\$\{[^}]+\}(?:@\S*)?|@?[a-z0-9][\w.\/-]*(?:@[^\s"'`]*)?)|["'`]npx["'`],\s*(?:["'`]--?[a-z-]+["'`],\s*)*([^,\]\s]+)/g;
  /** Pinned: `name@x.y.z`, or `name@${version}` where the code checks the version is exact. */
  const pinned = (name: string) => /@(?:\d+\.\d+\.\d+|\$\{[^}]*[vV]ersion[^}]*\})["'`]?$/.test(name);
  /** A comment does not run: code files are read without them (prose such as "the npx stub"). */
  const withoutComments = (path: string, text: string) =>
    /\.(?:[cm]?[jt]sx?)$/.test(path) ? text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "") : text;
  const unpinned = (text: string) => [...text.matchAll(NPX)].filter((m) => !pinned((m[1] ?? m[2]) as string)).map((m) => m[0]);

  it("finds no unpinned npx in our code", () => {
    expect(code.length).toBeGreaterThan(100);
    const found = code.flatMap((path) => unpinned(withoutComments(path, read(path))).map((hit) => `${path}: ${hit}`));
    expect(found).toEqual([]);
  });

  it("no plugin manifest starts an MCP server through npx without an exact version", () => {
    const manifests = tracked.filter((p) => /(?:^|\/)\.claude-plugin\/[^/]+\.json$/.test(p) || basename(p) === ".mcp.json");
    expect(manifests).toEqual(expect.arrayContaining(["packages/claude-plugin/.claude-plugin/plugin.json"]));
    for (const path of manifests) {
      const servers = (JSON.parse(read(path)).mcpServers ?? {}) as Record<string, { command?: string; args?: string[] }>;
      for (const server of Object.values(servers)) {
        if (server.command === "npx") expect((server.args ?? []).some((a) => /^@?[a-z0-9][\w.\/-]*@\d+\.\d+\.\d+$/.test(a)), path).toBe(true);
      }
    }
  });

  it("the checker sees the forms that were there", () => {
    expect(unpinned('export const MCP_COMMAND = ["npx", "--yes", BRAND.name, "mcp"];')).toHaveLength(1);
    expect(unpinned('"command": ["npx", "${cli}", "mcp"]')).toHaveLength(1);
    expect(unpinned("<Block text={`npx ${cli} init`} />")).toHaveLength(1);
    expect(unpinned("const install = `npx ${SITE.cli} skill add ${s.id}`;")).toHaveLength(1);
    expect(unpinned("npx --yes sealcell@latest mcp")).toHaveLength(1);
    expect(unpinned("npx --yes sealcell@0.1.0 mcp")).toEqual([]);
    expect(unpinned("`npx ${SITE.cli}@${version} ${args}`")).toEqual([]);
    expect(unpinned('return ["npx", "--yes", `${BRAND.name}@${version}`, "mcp"];')).toEqual([]);
    expect(unpinned("`npx <name> init`")).toEqual([]);
  });

  it("no script, workflow, Dockerfile or package script pipes a download into a shell", () => {
    const runnable = tracked.filter((p) => /\.(?:sh|ya?ml)$/.test(p) || dockerfiles.includes(p) || basename(p) === "package.json");
    const PIPE = /\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/;
    // the hosted installer itself (front/public/install.sh) shows its `curl … | sh` usage in its comments
    expect(runnable.filter((p) => p !== "front/public/install.sh" && PIPE.test(read(p)))).toEqual([]);
  });
});
