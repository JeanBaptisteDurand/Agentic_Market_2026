/**
 * Red team goal 8 (the supply chain and install paths), finding S8-1 = rehearsal C1: `init` wrote the
 * MCP entry `npx --yes sealcell mcp` for an npm name nobody on the team owns. With `--yes` (and with a
 * stdin that is not a terminal, as for every stdio MCP server), npx installs and runs whatever package
 * holds that name, at every start of OpenCode: the first person to publish it would run code on every
 * machine `init` configured. Now `init` writes this CLI by absolute paths, and a published version is
 * used only when it is exact.
 */
import { spawnSync } from "node:child_process";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { BRAND } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { envName, resolveConfig } from "../src/config.ts";
import { commandRunner } from "../src/init/exec.ts";
import { runInit, type InitDeps } from "../src/init/index.ts";
import { tempDir } from "./helpers.ts";

async function setup(extraEnv: Record<string, string> = {}) {
  const home = await tempDir("redteam-s8-");
  const bin = join(home, "bin");
  await mkdir(bin);
  const calls = join(home, "calls.log");
  await writeFile(calls, "");
  // OpenCode 2 is found; `npx` records any call (none must happen).
  for (const [name, out] of [["opencode", "2.4.4"], ["npx", ""]] as const) {
    await writeFile(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${calls}"\nif [ "$1" = "--version" ]; then echo "${out}"; fi\nexit 0\n`);
    await chmod(join(bin, name), 0o755);
  }
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, [envName("FAUCET_URL")]: "https://faucet.test/api/demo-credit", ...extraEnv };
  const config = await resolveConfig({ env, home });
  const lines: string[] = [];
  const deps: InitDeps = {
    config,
    env,
    run: commandRunner(env),
    fetch: (async () => new Response("no", { status: 503 })) as unknown as typeof globalThis.fetch,
    mirrorGetJson: async () => null,
    completeAccount: async () => {
      throw new Error("not used");
    },
    checkGateway: async () => ({ verified: false, line: "Gateway machine not verified ✗", gpuLine: "GPU link ✗" }),
    log: (line) => lines.push(line),
    sleep: async () => {},
  };
  const openCode = join(home, ".config", "opencode", "opencode.json");
  const callLog = async () => (await readFile(calls, "utf8")).trim().split("\n").filter(Boolean);
  return { home, config, deps, lines, openCode, callLog };
}

describe("S8-1: the MCP entry init writes names no npm package", () => {
  it("writes this CLI by absolute paths for OpenCode and for the panel module, and nothing calls npx", async () => {
    const s = await setup();
    await runInit(s.deps, { demoCredit: false, installPlugin: false, waitMs: 0 });
    const oc = JSON.parse(await readFile(s.openCode, "utf8"));
    const command: string[] = oc.mcp.servers[BRAND.name].command;
    expect(command).not.toContain("npx");
    expect(command.some((part) => part === BRAND.name || part.startsWith(`${BRAND.name}@`))).toBe(false);
    expect(command[0]).toBe(process.execPath);
    expect(isAbsolute(command[1] ?? "")).toBe(true);
    expect(command[1]).toMatch(/packages\/cli\/src\/cli\.ts$/);
    expect(command[2]).toBe("mcp");

    // The panel module's launcher reads the same command from the config folder (0600).
    const file = join(s.config.configDir, "mcp-command.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ v: 1, command });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await s.callLog()).filter((c) => c.startsWith("npx"))).toEqual([]);

    // The command really is this CLI: it starts and answers `help`.
    const help = spawnSync(command[0] as string, [command[1] as string, "help"], { encoding: "utf8", env: { HOME: s.home, PATH: "/usr/bin:/bin" } });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain(BRAND.name);
  });

  it("uses the published package only at an exact version, and refuses a range or a tag before writing anything", async () => {
    const pinned = await setup({ [envName("PUBLISHED_VERSION")]: "0.1.0" });
    await runInit(pinned.deps, { demoCredit: false, installPlugin: false, waitMs: 0 });
    const oc = JSON.parse(await readFile(pinned.openCode, "utf8"));
    expect(oc.mcp.servers[BRAND.name].command).toEqual(["npx", "--yes", `${BRAND.name}@0.1.0`, "mcp"]);

    for (const version of ["latest", "^0.1.0", "~0.1.0", "0.1", "0.1.0-beta.1", "0.1.0 || 9", "file:../x", "*"]) {
      const s = await setup({ [envName("PUBLISHED_VERSION")]: version });
      await expect(runInit(s.deps, { demoCredit: false, installPlugin: false, waitMs: 0 })).rejects.toThrow(/exact published version/);
      await expect(stat(s.config.configDir)).rejects.toThrow();
    }
  });

  it("prints the command in a dry run and writes nothing", async () => {
    const s = await setup();
    await runInit(s.deps, { dryRun: true });
    const log = s.lines.join("\n");
    expect(log).toContain(`${process.execPath} `);
    expect(log).toMatch(/packages\/cli\/src\/cli\.ts mcp/);
    expect(log).not.toMatch(/npx --yes/);
    await expect(stat(s.config.configDir)).rejects.toThrow();
  });
});
