// The one-line install: the same two lines in the READMEs, the site (front/src/lib/brand.ts) and the explorer
// (web/src/config.ts), with the repository's pinned pnpm and its lowest Node.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "../src/index.ts";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const pkg = JSON.parse(read("package.json")) as { packageManager: string; engines: { node: string } };
const PNPM = pkg.packageManager.replace(/^pnpm@/, "");
const NODE = pkg.engines.node.replace(/^>=/, "");
const REPO = "https://github.com/JeanBaptisteDurand/Agentic_Market_2026";

const INSTALLER = "https://sealy-ia-harness.xyz/install.sh";
const line = (assistant: string) => (assistant === "opencode" ? `curl -fsSL ${INSTALLER} | sh` : `curl -fsSL ${INSTALLER} | sh -s -- ${assistant}`);
const byHand = `git clone --depth 1 ${REPO} ${BRAND.name} && cd ${BRAND.name} && npx -y pnpm@${PNPM} install --frozen-lockfile --filter @am/cli... && node packages/cli/src/cli.ts init && node packages/cli/src/cli.ts opencode`;

describe("the one-line install", () => {
  it("pins the repository's pnpm and names its lowest Node", () => {
    expect(PNPM).toMatch(/^\d+\.\d+\.\d+$/);
    expect(NODE).toBe("22.18");
  });

  it("both lines are in the root README and the CLI's README, word for word, and name real subcommands", () => {
    for (const assistant of ["opencode", "claude"]) {
      expect(COMMANDS.map((c) => c.name)).toContain(assistant);
      expect(read("README.md")).toContain(line(assistant));
      expect(read("packages/cli/README.md")).toContain(line(assistant));
    }
    expect(read("README.md")).toMatch(/^## How to try it$/m);
    expect(read("README.md")).toContain(byHand);
    expect(read("packages/cli/README.md")).toContain(byHand);
  });

  it("the hosted installer pins the same pnpm and runs the same subcommands", () => {
    const sh = read("front/public/install.sh");
    expect(sh).toContain(`PNPM="pnpm@${PNPM}"`);
    expect(sh).toContain('--filter "@am/cli..."');
    expect(sh).toContain("node packages/cli/src/cli.ts init");
    // the assistant starts in the folder the line was run from, with the CLI by its full path
    for (const assistant of ["opencode", "claude"]) expect(sh).toContain(`node "$DIR/packages/cli/src/cli.ts" ${assistant}`);
    expect(sh).toContain('cd "$HERE"');
  });

  // The installer run with only git, node and npx on its PATH, and no terminal (a new session: /dev/tty cannot open):
  // it stops at its checks, before any clone or download.
  const runInstaller = (args: string[]): Promise<{ code: number | null; out: string }> => {
    const dir = mkdtempSync(join(tmpdir(), "sealy-installer-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    for (const b of ["git", "node", "npx"]) symlinkSync(execFileSync("/bin/sh", ["-c", `command -v ${b}`], { encoding: "utf8" }).trim(), join(bin, b));
    return new Promise((resolve) => {
      const p = spawn("/bin/sh", [join(ROOT, "front/public/install.sh"), ...args], { detached: true, stdio: ["ignore", "pipe", "pipe"], env: { PATH: bin, HOME: join(dir, "home") } });
      let out = "";
      p.stdout.on("data", (d) => (out += String(d)));
      p.stderr.on("data", (d) => (out += String(d)));
      p.on("close", (code) => resolve({ code, out }));
    });
  };

  it("the hosted installer asks which assistant when its line names none: OpenCode, recommended for privacy, or Claude Code", async () => {
    const sh = read("front/public/install.sh");
    expect(sh).toContain('CLIENT="${1:-}"');
    expect(sh).toContain("1) OpenCode     recommended for privacy");
    expect(sh).toContain("2) Claude Code");
    execFileSync("/bin/sh", ["-n", join(ROOT, "front/public/install.sh")]);
    // no terminal: no question, OpenCode by default (absent here, so it stops and says where to get it)
    const plain = await runInstaller([]);
    expect(plain.code).toBe(1);
    expect(plain.out).not.toContain("which coding assistant");
    expect(plain.out).toContain("OpenCode is not installed and npm is missing");
    // a named assistant is never asked about, and each is checked before anything is downloaded
    const claude = await runInstaller(["claude"]);
    expect(claude.out).not.toContain("which coding assistant");
    expect(claude.out).toContain("Claude Code is not installed: get it at https://code.claude.com/docs/en/setup");
    expect((await runInstaller(["opencode"])).out).toContain("OpenCode is not installed and npm is missing");
    // with npm there, a missing OpenCode is installed for the user, pinned, in ~/.sealy/opencode (never global)
    expect(sh).toContain('OPENCODE_PKG="opencode-ai@1.18.35"');
    expect(sh).toContain('npm install --prefix "$OPENCODE_DIR"');
    expect(sh).not.toMatch(/npm install -g|sudo /);
    expect((await runInstaller(["bogus"])).out).toContain("usage: sh install.sh [opencode|claude|none]");
    for (const r of [plain, claude]) expect(r.out).not.toContain("cloning the repository");
  });

  it("the site and the explorer build the same lines from the same pins", () => {
    for (const file of ["front/src/lib/brand.ts", "web/src/config.ts"]) {
      const text = read(file);
      expect(text, file).toContain(`export const PNPM = { version: "${PNPM}" } as const;`);
      expect(text, file).toContain(`export const NODE_MIN = "${NODE}";`);
      expect(text, file).toContain(`export const INSTALLER_URL = "${INSTALLER}";`);
      expect(text, file).toContain('{ id: "opencode", label: "OpenCode" }');
      expect(text, file).toContain('{ id: "claude", label: "Claude Code" }');
    }
  });
});
