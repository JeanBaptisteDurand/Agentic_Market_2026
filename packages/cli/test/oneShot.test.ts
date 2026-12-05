// The one-line install: the same two lines in the READMEs, the site (front/src/lib/brand.ts) and the explorer
// (web/src/config.ts), with the repository's pinned pnpm and its lowest Node.
import { readFileSync } from "node:fs";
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
    for (const assistant of ["init", "opencode", "claude"]) expect(sh).toContain(`node packages/cli/src/cli.ts ${assistant}`);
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
