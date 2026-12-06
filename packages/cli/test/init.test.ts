import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BRAND } from "@am/sdk";
import { describe, expect, it, vi } from "vitest";
import { configPath, envName, resolveConfig } from "../src/config.ts";
import { commandRunner } from "../src/init/exec.ts";
import { runInit, type InitDeps } from "../src/init/index.ts";
import { CLI_ENTRY } from "../src/init/mcpCommand.ts";
import { modeOf } from "../src/secureFile.ts";
import { OWNED_ENTRIES_FILE, TOKEN_REFERENCE_PLACEHOLDER, entryHash, tokenFileReference } from "../src/init/opencode.ts";
import { AGENT_NAME, COMMAND_NAMES } from "../src/opencode/commands.ts";
import { loadWalletSecret, readBridgeToken, walletPath } from "../src/wallets.ts";
import { tempDir } from "./helpers.ts";

const FAUCET = "https://faucet.test/api/demo-credit";
const ACCOUNT = "0.0.7019200";

/** A fake executable that logs its arguments and prints a version. */
async function fakeBin(dir: string, name: string, version: string, calls: string): Promise<void> {
  await writeFile(
    join(dir, name),
    `#!/bin/sh\necho "${name} $*" >> "${calls}"\nif [ "$1" = "--version" ]; then echo "${version}"; fi\nexit 0\n`,
  );
  await chmod(join(dir, name), 0o755);
}

type Scenario = { opencode?: string | null; claude?: string | null; existingOpenCode?: { name: string; text: string } };

async function scenario(options: Scenario = {}) {
  const home = await tempDir("init-home-");
  const bin = join(home, "bin");
  await mkdir(bin);
  const calls = join(home, "calls.log");
  await writeFile(calls, "");
  if (options.opencode !== null) await fakeBin(bin, "opencode", options.opencode ?? "1.19.6", calls);
  if (options.claude !== null) await fakeBin(bin, "claude", options.claude ?? "2.1.335 (Claude Code)", calls);
  const openCodeDir = join(home, ".config", "opencode");
  if (options.existingOpenCode) {
    await mkdir(openCodeDir, { recursive: true });
    await writeFile(join(openCodeDir, options.existingOpenCode.name), options.existingOpenCode.text);
  }
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, [envName("FAUCET_URL")]: FAUCET };
  const config = await resolveConfig({ env, home });

  // The network: the faucet creates a hollow account; completing it gives it a key.
  const chain = { funded: false, completed: false };
  const faucet = vi.fn(async () => {
    chain.funded = true;
    return Response.json({ account: ACCOUNT, funder: "0.0.5000", hbar: "1", usdc: "0.50" });
  });
  const completeAccount = vi.fn(async () => {
    chain.completed = true;
    return { transactionId: `${ACCOUNT}@1796900000.000000001` };
  });
  const mirrorGetJson = vi.fn(async (path: string) => {
    if (path.startsWith("/api/v1/accounts/") && chain.funded) {
      const address = path.split("/")[4]?.split("?")[0];
      const init = (await loadWalletSecret(config.configDir, "init").catch(() => null))?.address;
      if (address !== init) return null;
      return {
        account: ACCOUNT,
        key: chain.completed ? { _type: "ECDSA_SECP256K1", key: "02".padEnd(66, "a") } : null,
        balance: { balance: 100_000_000, tokens: [{ token_id: "0.0.429274", balance: 500_000 }] },
      };
    }
    return null;
  });
  const lines: string[] = [];
  const deps: InitDeps = {
    config,
    env,
    run: commandRunner(env),
    fetch: faucet as unknown as typeof globalThis.fetch,
    mirrorGetJson,
    completeAccount,
    checkGateway: async () => ({ verified: false, line: "Gateway machine not verified ✗ (no gateway URL yet)", gpuLine: "GPU link ✗" }),
    log: (line) => lines.push(line),
    sleep: async () => {},
  };
  const callLog = async () => (await readFile(calls, "utf8")).trim().split("\n").filter(Boolean);
  return { home, config, deps, lines, faucet, completeAccount, callLog, openCodeDir, chain };
}

const readJson = async (path: string) => JSON.parse(await readFile(path, "utf8"));

describe("init", () => {
  it("installer-5 (6/12): every hint names the launcher as it can be typed (the installer's full path off PATH)", async () => {
    const s = await scenario({ opencode: "1.19.6" });
    const launcher = "/Users/a/.local/bin/sealy";
    await runInit({ ...s.deps, env: { ...s.deps.env, [envName("LAUNCHER")]: launcher } }, { waitMs: 1000 });
    expect(s.lines.some((l) => l.includes(`yourself: ${launcher} wallet caps --per-call 0.50`))).toBe(true);
    expect(s.lines.some((l) => l.includes(`"${launcher} wallet import-owner"`))).toBe(true);
    expect(s.lines.some((l) => l.includes(`${launcher} opencode`))).toBe(true);
    // no line asks to type the bare command (the title line is a heading, /sealcell a Claude Code command)
    const bare = s.lines.filter((l) => /(^|[\s"`])sealcell (init|wallet|up|opencode|claude)\b/.test(l) && !l.startsWith("sealcell init · "));
    expect(bare).toEqual([]);
    // and the hints of the other paths (no demo credit, a hollow account) name it too, never a bare "init"
    const source = await readFile(new URL("../src/init/index.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/run init again/);
    expect(source.match(/run "\$\{run\} init" again/g)?.length).toBe(3);
  });

  it("creates both wallets, completes the account, writes the OpenCode 1.x format and installs the module", async () => {
    const s = await scenario({ opencode: "1.19.6" });
    const report = await runInit(s.deps, { waitMs: 1000 });
    expect(report.initWallet.created).toBe(true);
    expect(report.ownerWallet.created).toBe(true);
    expect(report.ownerWallet.address).not.toBe(report.initWallet.address);
    expect(await modeOf(walletPath(s.config.configDir, "init"))).toBe(0o600);
    expect(await modeOf(walletPath(s.config.configDir, "owner"))).toBe(0o600);
    expect(report.demoCredit).toBe("received");
    expect(report.account).toEqual({ state: "completed", transactionId: `${ACCOUNT}@1796900000.000000001` });
    expect(s.completeAccount).toHaveBeenCalledWith(expect.objectContaining({ accountId: ACCOUNT, to: "0.0.5000" }));
    expect((await loadWalletSecret(s.config.configDir, "init")).accountId).toBe(ACCOUNT);

    const oc = await readJson(join(s.openCodeDir, "opencode.json"));
    expect(oc.provider[BRAND.name]).toMatchObject({ npm: "@ai-sdk/openai-compatible", options: { baseURL: "http://127.0.0.1:8402/v1" } });
    expect(oc.provider[BRAND.name].models["deepseek/deepseek-v4.1-flash-1017"]).toEqual({ name: "DeepSeek V4.1 Flash" });
    expect(oc.mcp[BRAND.name]).toMatchObject({ type: "local", command: [process.execPath, CLI_ENTRY, "mcp"], enabled: true });
    expect(oc.providers).toBeUndefined();
    expect(oc.mcp.servers).toBeUndefined();

    const calls = await s.callLog();
    const add = calls.indexOf("claude plugin marketplace add JeanBaptisteDurand/Agentic_Market_2026");
    const install = calls.indexOf(`claude plugin install ${BRAND.name}@${BRAND.name}`);
    expect(add).toBeGreaterThanOrEqual(0);
    expect(install).toBeGreaterThan(add);
    expect(calls.filter((c) => c.includes("mcp add"))).toEqual([]);
    const log = s.lines.join("\n");
    expect(log).toContain(`paste ${ACCOUNT}`);
    expect(log).toContain("https://faucet.circle.com");
    expect(log).toContain("/reload-plugins");
    expect(log).toContain("/tui fullscreen");
    expect(log).not.toMatch(/mcp add/);
  });

  it("is idempotent: a second run keeps the wallet, does not pay again and leaves OpenCode unchanged", async () => {
    const s = await scenario({ opencode: "1.19.6" });
    await runInit(s.deps, { waitMs: 1000 });
    const wallet = await readFile(walletPath(s.config.configDir, "init"), "utf8");
    const openCode = await readFile(join(s.openCodeDir, "opencode.json"), "utf8");
    const second = await runInit(s.deps, { waitMs: 1000 });
    expect(second.initWallet.created).toBe(false);
    expect(await readFile(walletPath(s.config.configDir, "init"), "utf8")).toBe(wallet);
    expect(second.account.state).toBe("already-complete");
    expect(s.completeAccount).toHaveBeenCalledTimes(1);
    expect(s.faucet).toHaveBeenCalledTimes(1);
    expect(second.opencode.action).toBe("unchanged");
    expect(await readFile(join(s.openCodeDir, "opencode.json"), "utf8")).toBe(openCode);
    expect((await readdir(s.openCodeDir)).filter((f) => f.includes("backup"))).toEqual([]);
  });

  it("writes the OpenCode 2.x format into an existing file, with one backup, keeping the person's entries", async () => {
    const existing = { theme: "dark", mcp: { servers: { github: { type: "remote", url: "https://example.test/mcp" } } } };
    const s = await scenario({ opencode: "2.4.3", existingOpenCode: { name: "opencode.json", text: JSON.stringify(existing, null, 2) } });
    const report = await runInit(s.deps, { waitMs: 1000 });
    expect(report.opencode.action).toBe("update");
    const oc = await readJson(join(s.openCodeDir, "opencode.json"));
    expect(oc.theme).toBe("dark");
    expect(oc.mcp.servers.github).toEqual(existing.mcp.servers.github);
    expect(oc.providers[BRAND.name]).toMatchObject({ package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: "http://127.0.0.1:8402/v1" }, env: [] });
    expect(oc.mcp.servers[BRAND.name]).toMatchObject({ type: "local", command: [process.execPath, CLI_ENTRY, "mcp"] });
    expect(oc.provider).toBeUndefined();
    const backups = (await readdir(s.openCodeDir)).filter((f) => f.includes("backup"));
    expect(backups).toHaveLength(1);
    expect(await readJson(join(s.openCodeDir, backups[0] as string))).toEqual(existing);

    await runInit(s.deps, { waitMs: 1000 });
    expect((await readdir(s.openCodeDir)).filter((f) => f.includes("backup"))).toHaveLength(1);
  });

  it("writes the /sealy commands and the sealy agent in each version's format (1.x command/agent.prompt, 2.x commands/agents.system)", async () => {
    for (const [version, keys] of [["1.19.6", { command: "command", agent: "agent", prompt: "prompt", other: "commands" }], ["2.4.4", { command: "commands", agent: "agents", prompt: "system", other: "command" }]] as const) {
      const s = await scenario({ opencode: version });
      await runInit(s.deps, { waitMs: 1000 });
      const oc = await readJson(join(s.openCodeDir, "opencode.json"));
      expect(Object.keys(oc[keys.command]).sort()).toEqual([...COMMAND_NAMES].sort());
      for (const name of COMMAND_NAMES) {
        expect(oc[keys.command][name].description).toMatch(/^Sealy: /);
        expect(typeof oc[keys.command][name].template).toBe("string");
      }
      expect(oc[keys.other]).toBeUndefined();
      expect(oc[keys.agent][AGENT_NAME]).toMatchObject({ mode: "primary", model: `${BRAND.name}/deepseek/deepseek-v4.1-flash-1017` });
      expect(oc[keys.agent][AGENT_NAME][keys.prompt]).toContain("Private AI");
      expect(s.lines.join("\n")).toContain("/sealy-skills");
      expect(await modeOf(join(s.config.configDir, OWNED_ENTRIES_FILE))).toBe(0o600);
    }
  });

  it("keeps a /sealy command the person changed, and updates the ones still ours on the next run", async () => {
    const s = await scenario({ opencode: "1.19.6" });
    await runInit(s.deps, { waitMs: 1000 });
    const path = join(s.openCodeDir, "opencode.json");
    const oc = await readJson(path);
    oc.command["sealy-skills"].template = "my own words";
    // An older template of ours (its hash recorded by a former run): it must be replaced.
    const older = { description: "Sealy: an older version", template: "older" };
    oc.command["sealy-proofs"] = older;
    await writeFile(path, JSON.stringify(oc, null, 2));
    const ownedPath = join(s.config.configDir, OWNED_ENTRIES_FILE);
    const owned = await readJson(ownedPath);
    owned.entries["command:sealy-proofs"].unshift(entryHash(older));
    await writeFile(ownedPath, JSON.stringify(owned));
    s.lines.length = 0;
    const second = await runInit(s.deps, { waitMs: 1000 });
    expect(second.opencode.action).toBe("update");
    const after = await readJson(path);
    expect(after.command["sealy-skills"].template).toBe("my own words");
    expect(after.command["sealy-proofs"].template).toContain("`proofs`");
    expect(s.lines.join("\n")).toContain("Kept as you changed them: /sealy-skills");
    // A third run changes nothing.
    const text = await readFile(path, "utf8");
    const third = await runInit(s.deps, { waitMs: 1000 });
    expect(third.opencode.action).toBe("unchanged");
    expect(await readFile(path, "utf8")).toBe(text);
  });

  it("moves our commands and agent to the new format when OpenCode changes version, never a command of the person's", async () => {
    const s = await scenario({ opencode: "2.4.4" });
    await runInit(s.deps, { waitMs: 1000 });
    const path = join(s.openCodeDir, "opencode.json");
    const oc = await readJson(path);
    oc.commands["sealy-run"].template = "mine";
    await writeFile(path, JSON.stringify(oc, null, 2));
    await fakeBin(join(s.home, "bin"), "opencode", "1.19.6", join(s.home, "calls.log"));
    await runInit(s.deps, { waitMs: 1000 });
    const after = await readJson(path);
    expect(after.commands).toEqual({ "sealy-run": { ...oc.commands["sealy-run"], template: "mine" } });
    expect(after.command["sealy-run"]).toBeUndefined();
    expect(Object.keys(after.command).sort()).toEqual(COMMAND_NAMES.filter((n) => n !== "sealy-run").sort());
    expect(after.agents).toBeUndefined();
    expect(after.agent[AGENT_NAME].prompt).toContain("Private AI");
  });

  it("never leaves a 2.x shape for OpenCode 1 (moving back from 2.x removes our 2.x entries)", async () => {
    const s = await scenario({ opencode: "2.4.3" });
    await runInit(s.deps, { waitMs: 1000 });
    const downgraded = await scenario({ opencode: "1.19.6" });
    await mkdir(downgraded.openCodeDir, { recursive: true });
    await writeFile(join(downgraded.openCodeDir, "opencode.json"), await readFile(join(s.openCodeDir, "opencode.json"), "utf8"));
    await runInit(downgraded.deps, { waitMs: 1000 });
    const oc = await readJson(join(downgraded.openCodeDir, "opencode.json"));
    expect(oc.providers).toBeUndefined();
    expect(oc.mcp.servers).toBeUndefined();
    expect(oc.provider[BRAND.name].options.baseURL).toBe("http://127.0.0.1:8402/v1");
  });

  it("does not rewrite an opencode.jsonc: it prints the snippet instead", async () => {
    const s = await scenario({ opencode: "2.4.3", existingOpenCode: { name: "opencode.jsonc", text: "{\n  // mine\n  \"theme\": \"dark\"\n}\n" } });
    const report = await runInit(s.deps, { waitMs: 1000 });
    expect(report.opencode.action).toBe("manual");
    expect(await readFile(join(s.openCodeDir, "opencode.jsonc"), "utf8")).toContain("// mine");
    expect(s.lines.join("\n")).toContain('"providers"');
  });

  it("--dry-run shows the plan with both OpenCode formats and writes or sends nothing", async () => {
    const s = await scenario({ opencode: "2.4.3" });
    const report = await runInit(s.deps, { dryRun: true });
    expect(report.dryRun).toBe(true);
    await expect(readdir(s.config.configDir)).rejects.toThrow();
    await expect(readdir(s.openCodeDir)).rejects.toThrow();
    expect(s.faucet).not.toHaveBeenCalled();
    expect(s.completeAccount).not.toHaveBeenCalled();
    // no tool is started at all: their version probe creates their folders in the home
    expect(await s.callLog()).toEqual([]);
    expect(report.opencode.version).toBeNull();
    expect(report.claude.version).toBeNull();
    const log = s.lines.join("\n");
    expect(log).toContain("Not probed in a dry run");
    expect(log).toContain(`OpenCode (if found): its config in ${s.openCodeDir}`);
    expect(log).toContain("OpenCode 2.x format");
    expect(log).toContain('"providers"');
    expect(log).toContain("@opencode/ai/providers/openai-compatible");
    expect(log).toContain("OpenCode 1.x format");
    expect(log).toContain("@ai-sdk/openai-compatible");
    expect(log).toContain("claude plugin marketplace add");
  });

  it("says what to run when Claude Code or OpenCode is missing", async () => {
    const s = await scenario({ opencode: null, claude: null });
    const report = await runInit(s.deps, { waitMs: 1000 });
    expect(report.claude.plugin).toBe("skipped");
    expect(report.opencode.action).toBe("skipped");
    expect(s.lines.join("\n")).toContain(`claude plugin install ${BRAND.name}@${BRAND.name}`);
  });

  it("gives OpenCode the bridge's local token by reference to its 0600 file (1.x options.apiKey, 2.x settings.apiKey), never its value, on the screen or in the file", async () => {
    for (const version of ["1.19.6", "2.4.4"]) {
      const s = await scenario({ opencode: version });
      await runInit(s.deps, { waitMs: 1000 });
      const tokenPath = configPath(s.config.configDir, "bridgeToken");
      const token = await readBridgeToken(s.config.configDir);
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect(await modeOf(tokenPath)).toBe(0o600);
      const text = await readFile(join(s.openCodeDir, "opencode.json"), "utf8");
      const oc = JSON.parse(text);
      const key = version.startsWith("1.") ? oc.provider[BRAND.name].options.apiKey : oc.providers[BRAND.name].settings.apiKey;
      expect(key, version).toBe(`{file:${tokenPath}}`);
      expect(text).not.toContain(token as string);
      expect(s.lines.join("\n")).not.toContain(token as string);
    }
  });

  it("refuses to write a token reference OpenCode would misread (a path with } or a quote): the snippet is printed with a placeholder", async () => {
    expect(tokenFileReference("/home/a/.config/sealcell/bridge-token")).toBe("{file:/home/a/.config/sealcell/bridge-token}");
    for (const path of ["/home/a}b/bridge-token", '/home/a"b/bridge-token', "/home/a\\b/bridge-token", "/home/a\nb/bridge-token", "relative/bridge-token"]) expect(tokenFileReference(path), path).toBeNull();
    const home = await tempDir("init-brace-");
    const s = await scenario({ opencode: "1.19.6" });
    const odd = { ...s.deps, config: { ...s.config, configDir: join(home, "odd}dir") } };
    const report = await runInit(odd, { waitMs: 1000 });
    expect(report.opencode.action).toBe("manual");
    await expect(readFile(join(s.openCodeDir, "opencode.json"), "utf8")).rejects.toThrow();
    const log = s.lines.join("\n");
    expect(log).toContain(TOKEN_REFERENCE_PLACEHOLDER);
    expect(log).not.toContain((await readBridgeToken(join(home, "odd}dir"))) as string);
  });

  it("never prints a key", async () => {
    const s = await scenario();
    await runInit(s.deps, { waitMs: 1000 });
    const initKey = (await loadWalletSecret(s.config.configDir, "init")).privateKey.slice(2);
    const ownerKey = (await loadWalletSecret(s.config.configDir, "owner")).privateKey.slice(2);
    const log = s.lines.join("\n");
    expect(log).not.toContain(initKey);
    expect(log).not.toContain(ownerKey);
  });

  it("without the demo credit, points to the Hedera faucet and stops before paying anything", async () => {
    const s = await scenario();
    const report = await runInit(s.deps, { demoCredit: false, waitMs: 0 });
    expect(report.account.state).toBe("missing");
    expect(s.faucet).not.toHaveBeenCalled();
    expect(s.lines.join("\n")).toContain("https://portal.hedera.com/faucet");
  });
});
