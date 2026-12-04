/**
 * The real clients' harness, offline: a client's environment carries nothing of this process (no key,
 * no real HOME), the refusing proxy records and refuses what a client tries outside, the bridge's
 * requests are seen without touching the server, the clients' outputs are read, and the model provider
 * stand-in's tool round trip answers both API forms the way the clients expect.
 */
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CLAUDE_QUIET_ENV, HARNESS_AGENT, OPENCODE_PINS, changedPaths, findClaudeBinary, fingerprint, isolatedEnv, killLeftGroups, parseClaudeResult, parseOpenCodeEvents, recordHttpServer, runProcess, startRefusingProxy, watchedRealPaths, withClientWorkspace } from "../src/clients.ts";

// the workspace records its cleanup: kept here, never in the rehearsal's results file
const recorded = vi.hoisted(() => [] as Array<{ flow: string; step: string; ok: boolean; readback?: string }>);
vi.mock("../src/results.ts", () => ({
  record: (r: { flow: string; step: string; ok: boolean; readback?: string }) => {
    recorded.push(r);
    return { ...r, at: "" };
  },
  step: async () => null,
}));

/** Whether a process with this pid still runs (a zombie waiting to be reaped counts as gone after a short wait). */
async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}
import { PLAIN_ANSWER, pathArgument, startMockProvider, toolAnswer } from "../src/mockProvider.ts";

describe("a client's environment", () => {
  it("is built from nothing: no variable of this process, a temporary HOME, the refusing proxy, 127.0.0.1 left direct", () => {
    process.env["ANTHROPIC_API_KEY"] = "must-not-leak";
    try {
      const env = isolatedEnv({ home: "/tmp/x-home", pathDirs: ["/tmp/stub", "/usr/bin"], proxyUrl: "http://127.0.0.1:1", extra: { ...CLAUDE_QUIET_ENV } });
      expect(env["ANTHROPIC_API_KEY"]).toBeUndefined();
      expect(Object.values(env)).not.toContain("must-not-leak");
      expect(env["HOME"]).toBe("/tmp/x-home");
      expect(env["PATH"]).toBe("/tmp/stub:/usr/bin");
      for (const k of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "TMPDIR"]) expect(env[k]?.startsWith("/tmp/x-home/")).toBe(true);
      expect(env["HTTPS_PROXY"]).toBe("http://127.0.0.1:1");
      expect(env["NO_PROXY"]).toBe("127.0.0.1,localhost");
      expect(env["DISABLE_TELEMETRY"]).toBe("1");
    } finally {
      delete process.env["ANTHROPIC_API_KEY"];
    }
  });

  it("finds the coding assistant only where it is told, or in the editor extension folder", () => {
    expect(findClaudeBinary({ REHEARSAL_CLAUDE_BIN: "/nonexistent/claude" }, "/nonexistent")).toBeNull();
    expect(findClaudeBinary({}, "/nonexistent-home")).toBeNull();
  });

  it("pins OpenCode 1 on npm and OpenCode 2's release asset by its SHA-256", () => {
    expect(OPENCODE_PINS.v1).toEqual({ npm: "opencode-ai", version: "1.19.6" });
    const asset = OPENCODE_PINS.v2.assets["darwin-arm64"]!;
    expect(asset.url).toBe(`https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_PINS.v2.version}/opencode-darwin-arm64.zip`);
    expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("the refusing proxy", () => {
  it("records and refuses a CONNECT and a plain request", async () => {
    const proxy = await startRefusingProxy(0);
    try {
      const port = Number(new URL(proxy.url).port);
      const connectStatus = await new Promise<string>((resolve, reject) => {
        const socket = connect(port, "127.0.0.1", () => socket.write("CONNECT api.example.com:443 HTTP/1.1\r\nHost: api.example.com:443\r\n\r\n"));
        socket.once("data", (d) => {
          resolve(d.toString().split("\r\n")[0] ?? "");
          socket.destroy();
        });
        socket.once("error", reject);
      });
      expect(connectStatus).toBe("HTTP/1.1 403 Forbidden");
      const status = await new Promise<number>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, path: "http://models.example.com/api.json", method: "GET" }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.once("error", reject);
        req.end();
      });
      expect(status).toBe(403);
      expect(proxy.attempts).toEqual([
        { method: "CONNECT", target: "api.example.com:443" },
        { method: "GET", target: "http://models.example.com/api.json" },
      ]);
    } finally {
      await proxy.close();
    }
  });
});

describe("the bridge's requests, seen from Node's diagnostics channel", () => {
  it("records method, path, status and the content type of a server it does not touch, on its port only, without the harness's own reads", async () => {
    const server = createServer((req, res) => {
      if (req.url?.startsWith("/sse")) {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
        res.end("data: 1\n\n");
        return;
      }
      res.setHeader("content-type", "application/json");
      res.statusCode = 404;
      res.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const recorder = recordHttpServer(port);
    try {
      await (await fetch(`http://127.0.0.1:${port}/sse?beta=true`, { method: "POST", headers: { "user-agent": "client/1" }, body: "{}" })).text();
      await (await fetch(`http://127.0.0.1:${port}/nope`)).text();
      await (await fetch(`http://127.0.0.1:${port}/local/status`, { headers: { "user-agent": HARNESS_AGENT } })).text();
      await new Promise((r) => setTimeout(r, 20));
      expect(recorder.requests).toEqual([
        { method: "POST", url: "/sse?beta=true", status: 200, contentType: "text/event-stream; charset=utf-8", userAgent: "client/1" },
        { method: "GET", url: "/nope", status: 404, contentType: "application/json", userAgent: expect.any(String) },
      ]);
    } finally {
      recorder.stop();
      server.close();
    }
  });
});

describe("the clients' outputs", () => {
  it("reads the coding assistant's JSON result (the last JSON line, warnings before it)", () => {
    const out = `[warning] something\n${JSON.stringify({ type: "result", result: PLAIN_ANSWER, session_id: "3470d108-898d-439b-8ff2-6fca95c2a179", is_error: false, num_turns: 1 })}\n`;
    expect(parseClaudeResult(out)).toEqual({ result: PLAIN_ANSWER, sessionId: "3470d108-898d-439b-8ff2-6fca95c2a179", isError: false, numTurns: 1 });
    expect(() => parseClaudeResult("no json here")).toThrow(/no JSON result/);
  });

  it("reads OpenCode's JSON events: the text, the session, the tools it ran, the errors", () => {
    const lines = [
      { type: "step_start", sessionID: "ses_1", part: { type: "step-start" } },
      { type: "tool_use", sessionID: "ses_1", part: { type: "tool", tool: "read", state: { status: "completed" } } },
      { type: "text", sessionID: "ses_1", part: { type: "text", text: "The note says REHEARSAL-X-1." } },
      { type: "error", sessionID: "ses_1", error: { name: "APIError" } },
    ].map((l) => JSON.stringify(l));
    expect(parseOpenCodeEvents(`\u001b[0m\n${lines.join("\n")}\n`)).toEqual({
      text: "The note says REHEARSAL-X-1.",
      sessionId: "ses_1",
      tools: [{ tool: "read", status: "completed" }],
      errors: ['{"name":"APIError"}'],
    });
  });

  it("runs a process with only the environment it is given, and kills it at its time limit", async () => {
    const env = await runProcess("/usr/bin/env", [], { env: { PATH: "/usr/bin:/bin", ONLY: "1" }, cwd: "/", timeoutMs: 10_000 });
    expect(env.stdout.trim().split("\n").sort()).toEqual(["ONLY=1", "PATH=/usr/bin:/bin"]);
    const slow = await runProcess("/bin/sleep", ["5"], { env: { PATH: "/usr/bin:/bin" }, cwd: "/", timeoutMs: 200 });
    expect(slow.code).toBe(137);
  });
});

describe("no client process outlives the run (review: a grandchild, or a binary outside the root, escaped `pgrep -f <root>`)", () => {
  it("kills the whole process group at the time limit, the grandchild included", async () => {
    const groups = new Set<number>();
    const r = await runProcess("/bin/sh", ["-c", "/bin/sleep 30 & echo $!; wait"], { env: { PATH: "/usr/bin:/bin" }, cwd: "/", timeoutMs: 300, groups });
    expect(r.code).toBe(137);
    expect(groups.size).toBe(1);
    expect(await gone(Number(r.stdout.trim()))).toBe(true);
    expect(killLeftGroups(groups)).toBe(0);
  });

  it("finds and kills a grandchild left behind by a client that exited, then finds the group empty", async () => {
    const groups = new Set<number>();
    const r = await runProcess("/bin/sh", ["-c", "/bin/sleep 30 >/dev/null 2>&1 & echo $!"], { env: { PATH: "/usr/bin:/bin" }, cwd: "/", timeoutMs: 10_000, groups });
    expect(r.code).toBe(0);
    const grandchild = Number(r.stdout.trim());
    expect(() => process.kill(grandchild, 0)).not.toThrow();
    expect(killLeftGroups(groups)).toBe(1);
    expect(await gone(grandchild)).toBe(true);
    expect(killLeftGroups(groups)).toBe(0);
  });
});

describe("the real client folders (review: nothing measured that the run left them alone)", () => {
  it("watches OpenCode's folders where XDG points (or under HOME), its config files by name, the coding assistant's project entry and extension folder", () => {
    const paths = watchedRealPaths({ home: "/h", env: { XDG_DATA_HOME: "/x/data" }, claudeWork: "/private/var/am-clients-1/claude-work", claudeBinary: "/h/.vscode/extensions/c/resources/native-binary/claude" });
    expect(paths).toEqual([
      { path: "/x/data/opencode", depth: 2 },
      { path: "/h/.cache/opencode", depth: 2 },
      { path: "/h/.local/state/opencode", depth: 2 },
      { path: "/h/.config/opencode", depth: 0 },
      { path: "/h/.config/opencode/opencode.json", depth: 0 },
      { path: "/h/.config/opencode/opencode.jsonc", depth: 0 },
      { path: "/h/.config/opencode/config.json", depth: 0 },
      { path: "/h/.claude/projects/-private-var-am-clients-1-claude-work", depth: 0 },
      { path: "/h/.vscode/extensions/c/resources/native-binary", depth: 0 },
    ]);
    expect(watchedRealPaths({ home: "/h", env: { CLAUDE_CONFIG_DIR: "/cc" }, claudeWork: "/w", claudeBinary: null }).at(-1)).toEqual({ path: "/cc/projects/-w", depth: 0 });
  });

  it("sees a file created, modified or removed under a watched folder, and nothing when nothing changed", () => {
    const home = mkdtempSync(join(tmpdir(), "am-fp-test-"));
    try {
      const data = join(home, "data");
      mkdirSync(join(data, "storage"), { recursive: true });
      writeFileSync(join(data, "storage", "a.json"), "{}");
      const watched = [{ path: data, depth: 2 }, { path: join(home, "absent"), depth: 0 }];
      const before = fingerprint(watched);
      expect(before.get(join(home, "absent"))).toBe("absent");
      expect(changedPaths(before, fingerprint(watched))).toEqual([]);
      utimesSync(join(data, "storage", "a.json"), new Date(1_000), new Date(1_000));
      expect(changedPaths(before, fingerprint(watched))).toEqual([join(data, "storage", "a.json")]);
      writeFileSync(join(home, "absent"), "x");
      expect(changedPaths(before, fingerprint(watched))).toContain(join(home, "absent"));
      rmSync(join(data, "storage"), { recursive: true });
      expect(changedPaths(before, fingerprint(watched))).toEqual(expect.arrayContaining([join(data, "storage"), join(data, "storage", "a.json")]));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("the workspace is cleaned up whatever happens (review: a taken proxy port left the root behind)", () => {
  const roots = () => readdirSync(tmpdir()).filter((n) => n.startsWith("am-clients-"));
  const takePort = async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    return { port: (server.address() as AddressInfo).port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
  };

  it("removes the root and records the cleanup when the proxy port is already taken", async () => {
    const taken = await takePort();
    const before = roots();
    recorded.length = 0;
    try {
      await expect(withClientWorkspace("t", { ports: { bridge: 1, proxy: taken.port }, realPaths: () => [{ path: join(tmpdir(), "am-no-such-folder"), depth: 0 }] }, async () => undefined)).rejects.toThrow(/EADDRINUSE/);
    } finally {
      await taken.close();
    }
    expect(roots()).toEqual(before);
    expect(recorded.map((r) => [r.step.split(":")[0], r.ok])).toEqual([
      ["cleanup", true],
      ["the real client folders (OpenCode's data, cache, state and config; the coding assistant's project entry for the work folder and its extension folder), stat before and after the run", true],
    ]);
  });

  it("after a failing body, kills the client's group left behind, removes the root, and reports the real folder it changed", async () => {
    const real = mkdtempSync(join(tmpdir(), "am-fp-real-"));
    const before = roots();
    recorded.length = 0;
    let grandchild = 0;
    try {
      await expect(
        withClientWorkspace("t", { ports: { bridge: 1, proxy: 0 }, realPaths: () => [{ path: real, depth: 1 }] }, async (w) => {
          expect(w.root).toContain("am-clients-");
          const r = await runProcess("/bin/sh", ["-c", "/bin/sleep 30 >/dev/null 2>&1 & echo $!"], { env: { PATH: "/usr/bin:/bin" }, cwd: w.root, timeoutMs: 10_000, groups: w.groups });
          grandchild = Number(r.stdout.trim());
          writeFileSync(join(real, "written-by-a-client.json"), "{}");
          throw new Error("a step blew up");
        }),
      ).rejects.toThrow("a step blew up");
      expect(await gone(grandchild)).toBe(true);
      expect(roots()).toEqual(before);
      const [cleanup, folders] = recorded;
      expect(cleanup?.ok).toBe(false);
      expect(cleanup?.readback).toMatch(/1 process group\(s\) started, 1 with a process left \(killed\)/);
      expect(folders?.ok).toBe(false);
      expect(folders?.readback).toContain(join(real, "written-by-a-client.json"));
    } finally {
      rmSync(real, { recursive: true, force: true });
    }
  });
});

describe("the stand-in's tool round trip", () => {
  const note = "/tmp/clients-test/note.txt";
  const ask = `[rehearsal:read ${note}] What does the note say?`;

  it("Anthropic form: a Read tool_use on the named path, then the marker of the tool's result", () => {
    const tools = [{ name: "Read", input_schema: {} }];
    const first = toolAnswer("/v1/messages", { model: "m", tools, messages: [{ role: "user", content: [{ type: "text", text: ask }] }] }, 1);
    expect(first?.kind).toBe("tool-call");
    expect(first?.answer).toMatchObject({ stop_reason: "tool_use", content: [{ type: "text" }, { type: "tool_use", name: "Read", input: { file_path: note } }] });
    const second = toolAnswer(
      "/v1/messages",
      {
        model: "m",
        tools,
        messages: [
          { role: "user", content: [{ type: "text", text: ask }] },
          { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: note } }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "1\tThe note reads REHEARSAL-CLAUDE-4242." }] },
        ],
      },
      2,
    );
    expect(second?.kind).toBe("tool-result");
    expect(JSON.stringify(second?.answer)).toContain("The note says REHEARSAL-CLAUDE-4242.");
  });

  it("OpenAI form: a read tool call with filePath, then the marker; never the prompt's own text", () => {
    const tools = [{ type: "function", function: { name: "read", parameters: {} } }];
    const first = toolAnswer("/v1/chat/completions", { model: "m", tools, messages: [{ role: "user", content: ask }] }, 1);
    expect(first?.answer).toMatchObject({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ type: "function", function: { name: "read", arguments: JSON.stringify({ filePath: note }) } }] } }] });
    const second = toolAnswer("/v1/chat/completions", { model: "m", tools, messages: [{ role: "user", content: `${ask} REHEARSAL-FAKE-0000` }, { role: "assistant", content: null, tool_calls: [] }, { role: "tool", tool_call_id: "call_1", content: "The note reads REHEARSAL-OPENCODE-V1-77." }] }, 2);
    expect(JSON.stringify(second?.answer)).toContain("The note says REHEARSAL-OPENCODE-V1-77.");
  });

  it("names the path argument as the client's own tool schema does", () => {
    const openai = (properties: Record<string, unknown>, required?: string[]) => ({ tools: [{ type: "function", function: { name: "read", parameters: { type: "object", properties, ...(required ? { required } : {}) } } }] });
    expect(pathArgument(openai({ filePath: {}, offset: {} }), "read")).toBe("filePath");
    expect(pathArgument(openai({ path: {}, limit: {} }), "read")).toBe("path");
    expect(pathArgument(openai({ target: {}, limit: {} }, ["target"]), "read")).toBe("target");
    expect(pathArgument({ tools: [{ name: "Read", input_schema: { properties: { file_path: {} } } }] }, "Read")).toBe("file_path");
    expect(pathArgument({ tools: [] }, "read")).toBe("filePath");
  });

  it("answers plainly without the marker or without the tool", () => {
    expect(toolAnswer("/v1/chat/completions", { model: "m", tools: [{ type: "function", function: { name: "read" } }], messages: [{ role: "user", content: "hello" }] }, 1)).toBeNull();
    expect(toolAnswer("/v1/messages", { model: "m", tools: [], messages: [{ role: "user", content: ask }] }, 1)).toBeNull();
  });

  it("serves the round trip over HTTP and counts messages and tools per completion", async () => {
    const provider = await startMockProvider(0);
    try {
      const post = async (path: string, body: unknown) => (await fetch(`${provider.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${provider.apiKey}`, "content-type": "application/json" }, body: JSON.stringify(body) })).json();
      const answer = (await post("/v1/chat/completions", { model: "m", messages: [{ role: "system", content: "s" }, { role: "user", content: "hi" }] })) as { choices: Array<{ message: { content: string } }> };
      expect(answer.choices[0]?.message.content).toBe(PLAIN_ANSWER);
      await post("/v1/messages", { model: "m", tools: [{ name: "Read" }], messages: [{ role: "user", content: ask }] });
      expect(provider.completions.map((c) => [c.path, c.kind, c.messages, c.tools])).toEqual([
        ["/v1/chat/completions", "chat", 2, 0],
        ["/v1/messages", "tool-call", 1, 1],
      ]);
    } finally {
      await provider.close();
    }
  });
});
