// The launchers (`sealcell opencode`, `sealcell claude`): one command starts the bridge when none runs,
// runs the assistant, and stops the bridge when it exits. Fakes only: no real assistant, no network.
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BRIDGE_NONCE_HEADER, BRIDGE_PROOF_HEADER, bridgeProof } from "../src/bridge/proof.ts";
import { runClaude } from "../src/commands/claude.ts";
import { OPENCODE_INSTALL_HINT, OPENCODE_QUIET_ENV, openCodeArgs, openCodeEnv, runOpenCode } from "../src/commands/opencode.ts";
import { envName, resolveConfig, type ResolvedConfig } from "../src/config.ts";
import { commandRunner } from "../src/init/exec.ts";
import { ensureBridgeToken, readBridgeToken } from "../src/wallets.ts";
import { tempDir } from "./helpers.ts";

const PORT = 18402;
const MODEL = "deepseek/deepseek-v4.1-flash-1017";

/** The port 127.0.0.1:PORT, faked: "down", your bridge (it proves the token), or a squatter (no proof). */
function port(token: string, initial: "down" | "bridge" | "squatter") {
  const state = { now: initial, checks: 0 };
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    state.checks += 1;
    if (state.now === "down") throw new Error("connection refused");
    const nonce = new Headers(init?.headers).get(BRIDGE_NONCE_HEADER) ?? "";
    const headers: Record<string, string> = state.now === "bridge" ? { [BRIDGE_PROOF_HEADER]: bridgeProof(token, Number(new URL(String(url)).port), nonce) ?? "" } : {};
    return Response.json({ error: "unauthorized" }, { status: 401, headers });
  }) as unknown as typeof globalThis.fetch;
  return { state, fetch };
}

async function setup(options: { opencode?: string | null } = {}) {
  const dir = await tempDir("launch-");
  const bin = join(dir, "bin");
  await mkdir(bin);
  if (options.opencode !== null) {
    await writeFile(join(bin, "opencode"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${options.opencode ?? "1.19.6"}"; fi\nexit 0\n`);
    await chmod(join(bin, "opencode"), 0o755);
  }
  const env = { HOME: dir, PATH: `${bin}:/usr/bin:/bin`, XDG_CONFIG_HOME: join(dir, "xdg"), [envName("CONFIG_DIR")]: join(dir, "cfg"), [envName("BRIDGE_PORT")]: String(PORT) };
  const config = await resolveConfig({ env, home: dir });
  await ensureBridgeToken(config.configDir);
  const token = (await readBridgeToken(config.configDir)) as string;
  return { dir, env, config, token };
}

/** A bridge this process "starts": the fake port starts proving the token; `close` takes it down. */
function startable(p: ReturnType<typeof port>) {
  const events: string[] = [];
  const startBridge = vi.fn(async () => {
    events.push("bridge started");
    p.state.now = "bridge";
    return {
      close: async () => {
        events.push("bridge stopped");
        p.state.now = "down";
      },
    };
  });
  return { startBridge, events };
}

function assistant(events: string[], code = 0) {
  return vi.fn(async (command: string, _args: string[], _env: Record<string, string | undefined>, _signal: AbortSignal) => {
    events.push(`${command} ran`);
    return code;
  });
}

describe("sealcell claude", () => {
  it("starts the bridge in this process when none runs, then Claude Code, then stops the bridge; the exit code is Claude Code's", async () => {
    const s = await setup();
    const p = port(s.token, "down");
    const { startBridge, events } = startable(p);
    const start = assistant(events, 3);
    const logs: string[] = [];
    const code = await runClaude(s.config, ["--continue"], { fetch: p.fetch, start, env: { HOME: s.dir }, log: (l) => logs.push(l), startBridge, bridgeWaitMs: 500, watchEveryMs: 60_000, onAssistantStart: () => events.push("quiet") });
    expect(code).toBe(3);
    expect(events).toEqual(["bridge started", "quiet", "claude ran", "bridge stopped"]);
    const [, args, env] = start.mock.calls[0] as unknown as [string, string[], Record<string, string>];
    expect(args).toEqual(["--continue"]);
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe(s.token);
    expect(env.ANTHROPIC_BASE_URL).toBe(`http://127.0.0.1:${PORT}`);
    expect(logs.join("\n")).toMatch(/No bridge on 127\.0\.0\.1:18402: starting it in this process/);
  });

  it("uses your bridge when it already runs, and leaves it running", async () => {
    const s = await setup();
    const p = port(s.token, "bridge");
    const { startBridge, events } = startable(p);
    expect(await runClaude(s.config, [], { fetch: p.fetch, start: assistant(events), env: {}, log: () => {}, startBridge, watchEveryMs: 60_000 })).toBe(0);
    expect(startBridge).not.toHaveBeenCalled();
    expect(events).toEqual(["claude ran"]);
    expect(p.state.now).toBe("bridge");
  });

  it("starts nothing when something else holds the port", async () => {
    const s = await setup();
    const p = port(s.token, "squatter");
    const { startBridge, events } = startable(p);
    const start = assistant(events);
    const logs: string[] = [];
    expect(await runClaude(s.config, [], { fetch: p.fetch, start, env: {}, log: (l) => logs.push(l), startBridge })).toBe(1);
    expect(startBridge).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(logs.join("\n")).toMatch(/not your bridge/);
  });

  it("starts no assistant when the bridge cannot start, or does not prove itself", async () => {
    const s = await setup();
    const p = port(s.token, "down");
    const start = assistant([]);
    const logs: string[] = [];
    const failing = vi.fn(async () => {
      throw new Error("listen EADDRINUSE: address already in use 127.0.0.1:18402");
    });
    expect(await runClaude(s.config, [], { fetch: p.fetch, start, env: {}, log: (l) => logs.push(l), startBridge: failing })).toBe(1);
    expect(logs.join("\n")).toMatch(/could not start .*EADDRINUSE/);

    const close = vi.fn(async () => {});
    const silent = vi.fn(async () => ({ close }));
    expect(await runClaude(s.config, [], { fetch: p.fetch, start, env: {}, log: (l) => logs.push(l), startBridge: silent, bridgeWaitMs: 50 })).toBe(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });

  it("stops Claude Code when the port no longer proves it is the bridge, then stops its own bridge", async () => {
    const s = await setup();
    const p = port(s.token, "down");
    const { startBridge, events } = startable(p);
    const logs: string[] = [];
    const start = vi.fn(
      async (_c: string, _a: string[], _e: Record<string, string | undefined>, signal: AbortSignal) =>
        new Promise<number>((resolve) => {
          p.state.now = "squatter";
          signal.addEventListener("abort", () => resolve(143));
        }),
    );
    expect(await runClaude(s.config, [], { fetch: p.fetch, start, env: {}, log: (l) => logs.push(l), startBridge, watchEveryMs: 10 })).toBe(143);
    expect(logs.join("\n")).toMatch(/no longer proves it is your bridge: Claude Code was stopped/);
    expect(logs.join("\n")).toMatch(/Run "sealcell claude -- --continue" to start again/);
    expect(events.at(-1)).toBe("bridge stopped");
  });

  it("without the launcher's bridge (a library caller), says to run up, as before", async () => {
    const s = await setup();
    const p = port(s.token, "down");
    const logs: string[] = [];
    expect(await runClaude(s.config, [], { fetch: p.fetch, start: assistant([]), env: {}, log: (l) => logs.push(l) })).toBe(1);
    expect(logs.join("\n")).toMatch(/start it with "sealcell up" in another terminal/);
  });
});

describe("sealcell opencode", () => {
  it("says how to install OpenCode when it is not on PATH, and starts nothing", async () => {
    const s = await setup({ opencode: null });
    const p = port(s.token, "down");
    const { startBridge } = startable(p);
    const start = assistant([]);
    const logs: string[] = [];
    expect(await runOpenCode(s.config, [], { fetch: p.fetch, start, env: s.env, log: (l) => logs.push(l), startBridge, run: commandRunner(s.env) })).toBe(1);
    expect(logs).toEqual([OPENCODE_INSTALL_HINT]);
    expect(startBridge).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("writes OpenCode's config in its version's format, starts the bridge, runs OpenCode on the sealed model, stops the bridge", async () => {
    for (const [version, format] of [
      ["1.19.6", "1.x"],
      ["2.4.4", "2.x"],
    ] as const) {
      const s = await setup({ opencode: version });
      const p = port(s.token, "down");
      const { startBridge, events } = startable(p);
      const start = assistant(events, 0);
      const logs: string[] = [];
      expect(await runOpenCode(s.config, ["--continue"], { fetch: p.fetch, start, env: s.env, log: (l) => logs.push(l), startBridge, run: commandRunner(s.env), watchEveryMs: 60_000 })).toBe(0);
      expect(events).toEqual(["bridge started", "opencode ran", "bridge stopped"]);
      const [command, args, env] = start.mock.calls[0] as unknown as [string, string[], Record<string, string>];
      expect(command).toBe("opencode");
      if (format === "1.x") {
        expect(args).toEqual(["--continue", "-m", `sealcell/${MODEL}`]);
        expect(env.OPENCODE_CONFIG_CONTENT).toBeUndefined();
      } else {
        // 2.x's interactive command has no -m (2.4.5: "Unrecognized flag: -m"): the model comes from a launch-only config
        expect(args).toEqual(["--continue"]);
        expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT as string)).toEqual({ model: `sealcell/${MODEL}` });
      }
      // every OpenCode started through the bridge is quiet
      expect(env).toMatchObject(OPENCODE_QUIET_ENV);
      // the token reaches OpenCode only through its config's file reference, never its environment
      expect(Object.values(env)).not.toContain(s.token);
      const written = JSON.parse(await readFile(join(s.dir, "xdg", "opencode", "opencode.json"), "utf8")) as Record<string, Record<string, unknown>>;
      if (format === "1.x") expect((written.provider?.sealcell as { options: { baseURL: string } }).options.baseURL).toBe(`http://127.0.0.1:${PORT}/v1`);
      else expect((written.providers?.sealcell as { settings: { baseURL: string } }).settings.baseURL).toBe(`http://127.0.0.1:${PORT}/v1`);
      expect(JSON.stringify(written)).not.toContain(s.token);
      expect(logs.join("\n")).toMatch(new RegExp(`OpenCode ${version.replace(/\./g, "\\.")} \\(${format.replace(".", "\\.")}\\): created`));

      // a second run: the config is already set (not rewritten), the running bridge is used
      p.state.now = "bridge";
      const again: string[] = [];
      expect(await runOpenCode(s.config, [], { fetch: p.fetch, start: assistant([]), env: s.env, log: (l) => again.push(l), startBridge, run: commandRunner(s.env), watchEveryMs: 60_000 })).toBe(0);
      expect(again.join("\n")).not.toMatch(/created|updated/);
      expect(startBridge).toHaveBeenCalledTimes(1);
    }
  });

  it("leaves the model to the person when the arguments choose one", () => {
    expect(openCodeArgs([], MODEL)).toEqual(["-m", `sealcell/${MODEL}`]);
    expect(openCodeArgs(["-m", "other/x"], MODEL)).toEqual(["-m", "other/x"]);
    expect(openCodeArgs(["--model=other/x"], MODEL)).toEqual(["--model=other/x"]);
    expect(openCodeArgs(["--version"], MODEL)).toEqual(["--version"]);
    expect(openCodeArgs(["run", "--", "-m"], MODEL)).toEqual(["run", "--", "-m"]);
    // OpenCode 2.x: never -m; the model goes in OPENCODE_CONFIG_CONTENT, unless the person chose one or set that variable
    expect(openCodeArgs([], MODEL, "2.x")).toEqual([]);
    expect(openCodeArgs(["run", "hello"], MODEL, "2.x")).toEqual(["run", "hello"]);
    expect(openCodeEnv({ PATH: "/bin" }, [], MODEL, "2.x")).toEqual({ ...OPENCODE_QUIET_ENV, PATH: "/bin", OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: `sealcell/${MODEL}` }) });
    expect(openCodeEnv({ PATH: "/bin" }, ["-m", "other/x"], MODEL, "2.x")).toEqual({ ...OPENCODE_QUIET_ENV, PATH: "/bin" });
    expect(openCodeEnv({ OPENCODE_CONFIG_CONTENT: "{}" }, [], MODEL, "2.x")).toEqual({ ...OPENCODE_QUIET_ENV, OPENCODE_CONFIG_CONTENT: "{}" });
    expect(openCodeEnv({ PATH: "/bin" }, [], MODEL, "1.x")).toEqual({ ...OPENCODE_QUIET_ENV, PATH: "/bin" });
  });

  it("keeps OpenCode quiet (no self-update, no model catalogue, no language server download) unless the person set those switches", () => {
    expect(OPENCODE_QUIET_ENV).toEqual({ OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_LSP_DOWNLOAD: "1", npm_config_audit: "false" });
    for (const format of ["1.x", "2.x"] as const) {
      const env = openCodeEnv({ PATH: "/bin" }, [], MODEL, format);
      expect(env.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
      expect(env.OPENCODE_DISABLE_MODELS_FETCH).toBe("1");
      expect(env.OPENCODE_DISABLE_LSP_DOWNLOAD).toBe("1");
      // npm's audit off, for OpenCode 1.x's own first-start install of its plugin package
      expect(env.npm_config_audit).toBe("false");
      // the person's own value wins, even "0"
      const own = openCodeEnv({ OPENCODE_DISABLE_AUTOUPDATE: "0", OPENCODE_DISABLE_LSP_DOWNLOAD: "" }, ["--version"], MODEL, format);
      expect(own.OPENCODE_DISABLE_AUTOUPDATE).toBe("0");
      expect(own.OPENCODE_DISABLE_LSP_DOWNLOAD).toBe("");
      expect(own.OPENCODE_DISABLE_MODELS_FETCH).toBe("1");
    }
  });
});

describe("the executable's argument check", () => {
  it("refuses opencode arguments given without --", async () => {
    const { main } = await import("../src/main.ts");
    const s = await setup();
    const errors: string[] = [];
    const config: ResolvedConfig = s.config;
    expect(config.bridgePort).toBe(PORT);
    expect(await main(["opencode", "--continue"], { env: s.env, out: () => {}, err: (l) => errors.push(l), readStdin: async () => "" })).toBe(2);
    expect(errors.join("\n")).toMatch(/usage: sealcell opencode \[-- <opencode arguments>\]/);
  });
});

describe("before the bridge starts", () => {
  it("an assistant that is not installed starts no bridge", async () => {
    const { onPath } = await import("../src/commands/launch.ts");
    const { CLAUDE_INSTALL_HINT } = await import("../src/commands/claude.ts");
    const s = await setup();
    expect(await onPath("opencode", s.env)).toBe(true);
    expect(await onPath("claude", s.env)).toBe(false);
    expect(await onPath("opencode", { PATH: "relative/bin" })).toBe(false);
    const p = port(s.token, "down");
    const { startBridge } = startable(p);
    const logs: string[] = [];
    expect(await runClaude(s.config, [], { fetch: p.fetch, start: assistant([]), env: s.env, log: (l) => logs.push(l), startBridge, isInstalled: (c) => onPath(c, s.env) })).toBe(1);
    expect(logs).toEqual([CLAUDE_INSTALL_HINT]);
    expect(startBridge).not.toHaveBeenCalled();
  });
});
