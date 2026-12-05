import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listWorkspace, pruneWorkspace, runtimeClosure, workspaceGlobs } from "../src/workspace.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const temps: string[] = [];
afterEach(async () => {
  await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("the workspace packages a machine image keeps", () => {
  const packages = listWorkspace(ROOT);

  it("keeps skills/video-cut in the skill gate's image (its driver loads @am/skill-video-cut), and no other skill nor service", () => {
    const kept = runtimeClosure(packages, "@am/skill-base");
    expect(kept).toContain("skills/video-cut");
    expect(kept).toEqual(expect.arrayContaining(["enclave/skill-base", "enclave/kit", "packages/sdk"]));
    for (const dir of ["skills/trapped-demo", "services/verifier", "services/api", "packages/cli", "packages/claude-plugin", "web"]) expect(kept).not.toContain(dir);
  });

  it("keeps no skill, service or CLI in the gateway's image, and follows run-time dependencies only (not devDependencies)", () => {
    const gateway = runtimeClosure(packages, "@am/gateway");
    expect(gateway).toEqual(["enclave/gateway", "enclave/kit", "packages/sdk"]);
    // the fleet host imports @am/cli at run time (kept: the old Dockerfile deleted packages/cli);
    // its devDependencies (@am/gateway, @am/enclave-deploy) are not in its image
    const fleet = runtimeClosure(packages, "@am/fleet-host");
    expect(fleet).toContain("packages/cli");
    expect(fleet).not.toContain("enclave/gateway");
    expect(fleet).not.toContain("enclave/deploy");
    expect(() => runtimeClosure(packages, "@am/nope")).toThrow(/not a workspace package/);
  });

  it("reads the workspace globs of pnpm-workspace.yaml", () => {
    expect(workspaceGlobs(readFileSync(join(ROOT, "pnpm-workspace.yaml"), "utf8"))).toEqual(["packages/*", "services/*", "enclave/*", "skills/*", "web", "front", "ops", "ops/load", "demo/*"]);
  });

  it("removes every other workspace folder of a copy, and nothing of what is kept", async () => {
    const root = await mkdtemp(join(tmpdir(), "prune-"));
    temps.push(root);
    await writeFile(join(root, "pnpm-workspace.yaml"), "packages:\n  - enclave/*\n  - skills/*\n  - web\n\nignoredBuiltDependencies:\n  - x\n");
    const pkg = async (dir: string, name: string, deps: Record<string, string> = {}, dev: Record<string, string> = {}) => {
      await mkdir(join(root, dir), { recursive: true });
      await writeFile(join(root, dir, "package.json"), JSON.stringify({ name, dependencies: deps, devDependencies: dev }));
    };
    await pkg("enclave/gate", "@am/gate", { "@am/kit": "workspace:*", "@am/cut": "workspace:*", zod: "4.6.7" }, { "@am/trap": "workspace:*" });
    await pkg("enclave/kit", "@am/kit");
    await pkg("skills/cut", "@am/cut");
    await pkg("skills/trap", "@am/trap");
    await pkg("web", "@am/web");
    const { kept, removed } = pruneWorkspace(root, "@am/gate");
    expect(kept).toEqual(["enclave/gate", "enclave/kit", "skills/cut"]);
    expect(removed).toEqual(["skills/trap", "web"]);
    expect(existsSync(join(root, "skills/cut/package.json"))).toBe(true);
    expect(existsSync(join(root, "skills/trap"))).toBe(false);
    expect(existsSync(join(root, "web"))).toBe(false);
  });

  it("the machine Dockerfile prunes with it instead of deleting skills/ and services/ outright", () => {
    const dockerfile = readFileSync(join(ROOT, "enclave/deploy/docker/machine.Dockerfile"), "utf8");
    expect(dockerfile).toContain('node enclave/deploy/src/cli/prune-workspace.ts "${PACKAGE}"');
    const rm = dockerfile.split("\n").find((l) => l.includes("rm -rf"))!;
    expect(rm).not.toMatch(/\bskills\b|\bservices\b/);
  });
});
