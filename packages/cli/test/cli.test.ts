import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BRAND } from "@am/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it, vi } from "vitest";
import { BRIDGE_NONCE_HEADER, BRIDGE_PROOF_HEADER, bridgeProof } from "../src/bridge/proof.ts";
import { claudeEnv, runClaude } from "../src/commands/claude.ts";
import { envName, resolveConfig } from "../src/config.ts";
import { main, type Io } from "../src/main.ts";
import { ensureBridgeToken, loadWalletSecret, readBridgeToken, readWalletInfo } from "../src/wallets.ts";
import { tempDir, testSecret } from "./helpers.ts";

function io(env: Record<string, string>, stdin = ""): Io & { lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  return { env, out: (l) => lines.push(l), err: (l) => errors.push(l), readStdin: async () => stdin, lines, errors };
}

async function home() {
  const dir = await tempDir();
  // offline: the indexer is a name that never resolves (discovery does not even try it)
  return { dir, env: { HOME: dir, PATH: "/usr/bin:/bin", [envName("CONFIG_DIR")]: join(dir, "cfg"), [envName("BRIDGE_PORT")]: "1", [envName("API_URL")]: "https://indexer.invalid" } };
}

describe("the command line", () => {
  it("prints the help with every command of spec S3, and refuses an unknown command", async () => {
    const h = await home();
    const ok = io(h.env);
    expect(await main(["help"], ok)).toBe(0);
    for (const name of ["init", "up", "mcp", "opencode", "claude", "skill", "wallet", "leaks"]) expect(ok.lines.join("\n")).toContain(`  ${name}`);
    const bad = io(h.env);
    expect(await main(["deploy"], bad)).toBe(1);
    expect(bad.errors.join("\n")).toMatch(/unknown command/);
  });

  it("wallet: says when there is none, and never prints a key", async () => {
    const h = await home();
    const out = io(h.env);
    expect(await main(["wallet"], out)).toBe(1);
    expect(out.lines.join("\n")).toContain(`run "${BRAND.name} init"`);
  });

  it("wallet import-owner reads the key from standard input and prints only the address", async () => {
    const h = await home();
    const out = io({ ...h.env }, `${testSecret("owner-import")}\n`);
    expect(await main(["wallet", "import-owner", "--account", "0.0.7019100"], out)).toBe(0);
    const config = await resolveConfig({ env: h.env, home: h.dir });
    expect((await readWalletInfo(config.configDir, "owner"))?.accountId).toBe("0.0.7019100");
    expect(out.lines.join("\n")).not.toContain(testSecret("owner-import").slice(2));
    expect((await loadWalletSecret(config.configDir, "owner")).privateKey).toBe(testSecret("owner-import"));
  });

  it("wallet caps raises the per-call cap explicitly in config.json", async () => {
    const h = await home();
    expect(await main(["wallet", "caps", "--per-call", "0.50"], io(h.env))).toBe(0);
    const config = await resolveConfig({ env: h.env, home: h.dir });
    expect(config.caps.perCall).toBe(500_000n);
    expect(JSON.parse(await readFile(join(config.configDir, "config.json"), "utf8")).caps).toEqual({ perCall: "0.50", daily: "1" });
    expect(await main(["wallet", "caps", "--per-call", "2", "--daily", "1"], io(h.env))).toBe(1);
  });

  it("leaks: prints the counter even when the bridge is not running", async () => {
    const h = await home();
    const out = io(h.env);
    expect(await main(["leaks"], out)).toBe(0);
    expect(out.lines[0]).toBe("Sent in clear to unverified machines: 0 B");
    expect(out.lines.join("\n")).toMatch(/not running/);
  });

  it("init --dry-run writes nothing", async () => {
    const h = await home();
    const out = io(h.env);
    expect(await main(["init", "--dry-run"], out)).toBe(0);
    const config = await resolveConfig({ env: h.env, home: h.dir });
    expect(await readWalletInfo(config.configDir, "init")).toBeNull();
    expect(out.lines.join("\n")).toContain("Dry run: nothing is written, nothing is sent.");
  });
});

describe(`${BRAND.name} claude`, () => {
  it("points the coding assistant at the bridge with the local token and an empty API key", () => {
    const env = claudeEnv({ HOME: "/h", ANTHROPIC_API_KEY: "a-real-key-of-the-person" }, { port: 8402, token: "t".repeat(64), model: "deepseek/deepseek-v4.1-flash-1017", disableBetas: false });
    expect(env).toMatchObject({
      ANTHROPIC_BASE_URL: "http://127.0.0.1:8402",
      ANTHROPIC_AUTH_TOKEN: "t".repeat(64),
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_MODEL: "deepseek/deepseek-v4.1-flash-1017",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "deepseek/deepseek-v4.1-flash-1017",
      CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
      HOME: "/h",
    });
    expect(env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS).toBeUndefined();
    expect(claudeEnv({}, { port: 1, token: "x", model: "m", disableBetas: true }).CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS).toBe("1");
  });

  it("starts it only when the bridge answers", async () => {
    const h = await home();
    const config = await resolveConfig({ env: h.env, home: h.dir });
    await ensureBridgeToken(config.configDir);
    const start = vi.fn(async () => 0);
    const logs: string[] = [];
    const down = (async () => {
      throw new Error("connection refused");
    }) as typeof globalThis.fetch;
    expect(await runClaude(config, [], { fetch: down, start, env: {}, log: (l) => logs.push(l) })).toBe(1);
    expect(start).not.toHaveBeenCalled();
    expect(logs.join("\n")).toMatch(/up/);

    // A fake bridge that proves it knows the local token, as the real one does (red team L2).
    const localToken = (await readBridgeToken(config.configDir)) as string;
    const upFetch = (async (url: string, init?: RequestInit) => {
      const nonce = new Headers(init?.headers).get(BRIDGE_NONCE_HEADER) ?? "";
      return Response.json({ ok: true }, { headers: { [BRIDGE_PROOF_HEADER]: bridgeProof(localToken, Number(new URL(url).port), nonce) ?? "" } });
    }) as typeof globalThis.fetch;
    expect(await runClaude(config, ["--resume"], { fetch: upFetch, start, env: { HOME: h.dir }, log: () => {} })).toBe(0);
    const [command, args, env] = start.mock.calls[0] as unknown as [string, string[], Record<string, string>];
    expect(command).toBe("claude");
    expect(args).toEqual(["--resume"]);
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe(await readBridgeToken(config.configDir));
    expect(env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:1");
  });
});

describe("the executable", () => {
  it("serves the MCP tools on stdio with plain Node (type stripping)", async () => {
    const h = await home();
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
    const transport = new StdioClientTransport({ command: process.execPath, args: [cli, "mcp"], env: { ...h.env, PATH: process.env.PATH ?? "/usr/bin:/bin" }, stderr: "pipe" });
    const client = new Client({ name: "smoke", version: "1.0.0" });
    await client.connect(transport);
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(["skill_search", "skill_add", "skill_run", "skill_rate", "wallet_status", "proofs", "store_publish"]));
      const status = await client.callTool({ name: "wallet_status", arguments: {} });
      expect((status.structuredContent as { error?: { code: string } }).error?.code).toBe("no-wallet");
    } finally {
      await client.close();
    }
  });
});
