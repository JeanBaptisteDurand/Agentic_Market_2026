/**
 * The real clients through the local bridge (slices 2 and 7): the coding assistant's own binary and
 * OpenCode (1.19.6 from npm, and 2.x from its official release), each in a temporary HOME and config
 * folder, against the bridge (`startBridge`, `sealcell up`) in front of the gateway admitted for
 * `inference` on the local network (gateway.ts), with the model provider stand-in behind it.
 *
 * - The coding assistant is started by the product's own launcher (`runClaude`, `sealcell claude`): its
 *   environment is `claudeEnv`'s (the bridge's address, its local token, every model slot on the sealed
 *   model) over an isolated one (temporary HOME and `CLAUDE_CONFIG_DIR`, no plugin, no MCP, no tools but
 *   for the tool round trip, which allows `Read` only).
 * - OpenCode's config is written by the real `sealcell init` (a child process, `--no-demo-credit
 *   --skip-plugin`) in a temporary HOME and `XDG_CONFIG_HOME`, in the format of the version found.
 * - Every client runs with a refusing proxy in `HTTPS_PROXY` / `HTTP_PROXY` (`NO_PROXY` = 127.0.0.1): any
 *   request a client tries to send elsewhere than the bridge is recorded and refused. `npx` is a stub that
 *   records its call and fails: since red team goal 8 (C1) the MCP entry `init` writes is this CLI by its
 *   absolute path, so the stub must see no call at all
 *   (the package is not on npm: anyone could publish one under that name).
 * - The bridge's requests are recorded from Node's `http.server.request.start` diagnostics channel
 *   (method, path, status, content type): the bridge itself is not changed.
 * - Every client runs in its own process group: on its time limit and at the end the whole group is
 *   killed (a grandchild included), then the groups are checked empty.
 * - The client folders of the real home (OpenCode's four, the coding assistant's project entry for the
 *   temporary working folder, its extension folder) are fingerprinted by `stat` before and after the run
 *   (never their contents): the run fails if anything there changed.
 * Every temporary folder is removed at the end, even after a failure.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import diagnostics_channel from "node:diagnostics_channel";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { LocalGateway } from "./gateway.ts";
import type { GatewayContext } from "./gateway.ts";
import { REPO_ROOT, REHEARSAL_ENV } from "./env.ts";
import { localChainReads, localMirror } from "./machines.ts";
import { PLAIN_ANSWER } from "./mockProvider.ts";
import { record, step } from "./results.ts";

/** The versions this run installs (never globally): OpenCode 1 from npm, OpenCode 2 from its GitHub release. */
export const OPENCODE_PINS = {
  v1: { npm: "opencode-ai", version: "1.19.6" },
  v2: {
    version: "2.4.4",
    // the official release asset (the installer at opencode.ai/install downloads the same file), its SHA-256 as GitHub lists it
    assets: {
      "darwin-arm64": { url: "https://github.com/anomalyco/opencode/releases/download/v2.4.4/opencode-darwin-arm64.zip", sha256: "c625fe4af6a9351b80f11eecb3932a58484bd3c83dd71dfe4428fbe327317b7b" },
    } as Record<string, { url: string; sha256: string } | undefined>,
  },
} as const;

/** The fixed local ports of this flow (the other flows use 18 101 to 18 120). */
export const CLIENT_PORTS = { bridge: 18_130, proxy: 18_131 } as const;

/** A client's whole environment, built from nothing: no variable of this process leaks into it (no key, no real HOME). */
export function isolatedEnv(options: { home: string; pathDirs: string[]; proxyUrl: string; extra?: Record<string, string> }): Record<string, string> {
  const home = options.home;
  return {
    PATH: options.pathDirs.join(":"),
    HOME: home,
    TMPDIR: join(home, "tmp"),
    LANG: "en_US.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    HTTPS_PROXY: options.proxyUrl,
    HTTP_PROXY: options.proxyUrl,
    https_proxy: options.proxyUrl,
    http_proxy: options.proxyUrl,
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
    ...(options.extra ?? {}),
  };
}

/** The coding assistant's switches for a run that must not phone home (telemetry, error reports, updates). */
export const CLAUDE_QUIET_ENV = {
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  DISABLE_AUTOUPDATER: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
} as const;

/** OpenCode's switches: no self-update, no model catalogue download, no language server download. */
export const OPENCODE_QUIET_ENV = {
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
} as const;

export type ProxyAttempt = { method: string; target: string };

/** A proxy on 127.0.0.1 that refuses everything (403) and records what was tried: a client that leaves the machine shows here. */
export async function startRefusingProxy(port: number): Promise<{ url: string; attempts: ProxyAttempt[]; close: () => Promise<void> }> {
  const attempts: ProxyAttempt[] = [];
  const server = createServer((req, res) => {
    attempts.push({ method: req.method ?? "?", target: req.url ?? "" });
    res.writeHead(403, { "content-type": "text/plain" });
    res.end("refused by the rehearsal");
  });
  server.on("connect", (req, socket) => {
    socket.on("error", () => undefined);
    attempts.push({ method: "CONNECT", target: req.url ?? "" });
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const bound = typeof address === "object" && address !== null ? address.port : port;
  return { url: `http://127.0.0.1:${bound}`, attempts, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/** The user agent of this harness's own reads of the bridge (its status), left out of what a client did. */
export const HARNESS_AGENT = "rehearsal-harness";

export type BridgeRequest = { method: string; url: string; status: number | null; contentType: string | null; userAgent: string | null };

/** The content type a response sent (a header set by `setHeader`, or written by `writeHead`). */
function sentContentType(response: ServerResponse): string | null {
  const set = response.getHeader("content-type");
  if (set !== undefined) return String(set);
  const raw = (response as unknown as { _header?: unknown })._header;
  if (typeof raw !== "string") return null;
  return /\r\ncontent-type:\s*([^\r\n]+)/i.exec(raw)?.[1] ?? null;
}

/** Records the requests every HTTP server of this process receives on `port` (the bridge), without touching the server. */
export function recordHttpServer(port: number): { requests: BridgeRequest[]; stop: () => void } {
  const requests: BridgeRequest[] = [];
  const channel = diagnostics_channel.channel("http.server.request.start");
  const onStart = (message: unknown) => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse };
    if (request.socket.localPort !== port || request.headers["user-agent"] === HARNESS_AGENT) return;
    const entry: BridgeRequest = { method: request.method ?? "?", url: request.url ?? "", status: null, contentType: null, userAgent: request.headers["user-agent"] ?? null };
    requests.push(entry);
    response.once("finish", () => {
      entry.status = response.statusCode;
      entry.contentType = sentContentType(response);
    });
  };
  channel.subscribe(onStart);
  return { requests, stop: () => channel.unsubscribe(onStart) };
}

/** The coding assistant's `--output-format json` answer: one JSON object (the last line that is one). */
export function parseClaudeResult(stdout: string): { result: string; sessionId: string; isError: boolean; numTurns: number | null } {
  const line = stdout
    .split("\n")
    .map((l) => l.trim())
    .reverse()
    .find((l) => l.startsWith("{") && l.endsWith("}"));
  if (line === undefined) throw new Error(`no JSON result in the output: ${stdout.slice(0, 300)}`);
  const json = JSON.parse(line) as Record<string, unknown>;
  if (typeof json["session_id"] !== "string") throw new Error(`no session_id in ${line.slice(0, 300)}`);
  return {
    result: typeof json["result"] === "string" ? json["result"] : "",
    sessionId: json["session_id"],
    isError: json["is_error"] === true,
    numTurns: typeof json["num_turns"] === "number" ? json["num_turns"] : null,
  };
}

/** OpenCode's `run --format json` events: the text it printed, its session, the tools it ran, its errors. */
export function parseOpenCodeEvents(stdout: string): { text: string; sessionId: string | null; tools: Array<{ tool: string; status: string }>; errors: string[] } {
  let text = "";
  let sessionId: string | null = null;
  const tools: Array<{ tool: string; status: string }> = [];
  const errors: string[] = [];
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (sessionId === null && typeof event["sessionID"] === "string") sessionId = event["sessionID"];
    const part = (event["part"] ?? {}) as Record<string, unknown>;
    if (event["type"] === "text" && typeof part["text"] === "string") text += part["text"];
    if (event["type"] === "tool_use" || part["type"] === "tool") {
      const state = (part["state"] ?? {}) as Record<string, unknown>;
      tools.push({ tool: String(part["tool"] ?? "?"), status: String(state["status"] ?? "?") });
    }
    if (event["type"] === "error") errors.push(JSON.stringify(event["error"] ?? event).slice(0, 300));
  }
  return { text, sessionId, tools, errors };
}

export type ProcessResult = { code: number; stdout: string; stderr: string; ms: number };

/** Kills a whole process group (the client and every process it started); false when the group is already empty. */
function killGroup(pgid: number): boolean {
  try {
    process.kill(-pgid, "SIGKILL");
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs a client process with its own environment only, a working folder, and a time limit. It runs in its
 * own process group (`detached`: its pid is the group's id, recorded in `groups`), and at the time limit
 * the whole group is killed, so no grandchild outlives it.
 */
export function runProcess(command: string, args: string[], options: { env: Record<string, string>; cwd: string; timeoutMs: number; groups?: Set<number> }): Promise<ProcessResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: options.env, cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"], detached: true });
    if (child.pid !== undefined) options.groups?.add(child.pid);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    const timer = setTimeout(() => {
      if (child.pid === undefined || !killGroup(child.pid)) child.kill("SIGKILL");
    }, options.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 127, stdout, stderr: `${stderr}${error.message}`, ms: Date.now() - started });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: code ?? (signal ? 137 : 1), stdout, stderr, ms: Date.now() - started });
    });
  });
}

/** The process groups of `groups` that still have a process: each is killed. Their number (0 = nothing was left). */
export function killLeftGroups(groups: Iterable<number>): number {
  let left = 0;
  for (const pgid of groups) {
    try {
      process.kill(-pgid, 0);
    } catch {
      continue; // empty
    }
    left += 1;
    killGroup(pgid);
  }
  return left;
}

/** A folder or file of the real home that a client could write to, and how deep its entries are fingerprinted (0: itself only). */
export type WatchedPath = { path: string; depth: number };

/**
 * The real client folders this run must leave untouched. OpenCode's data, cache and state folders (two
 * levels); its config folder and config files by name only (nothing under it is listed); the coding
 * assistant's project entry for the temporary working folder (where it would write if `CLAUDE_CONFIG_DIR`
 * were ignored: it must stay absent) and the folder of its binary. The real `~/.claude.json` is left out:
 * other sessions of the coding assistant on this machine rewrite it all the time.
 */
export function watchedRealPaths(options: { home: string; env: Record<string, string | undefined>; claudeWork: string; claudeBinary: string | null }): WatchedPath[] {
  const { home, env } = options;
  const xdg = (name: string, fallback: string[]) => (env[name] !== undefined && env[name] !== "" ? env[name]! : join(home, ...fallback));
  const config = join(xdg("XDG_CONFIG_HOME", [".config"]), "opencode");
  const claudeConfig = env["CLAUDE_CONFIG_DIR"] !== undefined && env["CLAUDE_CONFIG_DIR"] !== "" ? env["CLAUDE_CONFIG_DIR"]! : join(home, ".claude");
  const paths: WatchedPath[] = [
    { path: join(xdg("XDG_DATA_HOME", [".local", "share"]), "opencode"), depth: 2 },
    { path: join(xdg("XDG_CACHE_HOME", [".cache"]), "opencode"), depth: 2 },
    { path: join(xdg("XDG_STATE_HOME", [".local", "state"]), "opencode"), depth: 2 },
    { path: config, depth: 0 },
    ...["opencode.json", "opencode.jsonc", "config.json"].map((f) => ({ path: join(config, f), depth: 0 })),
    { path: join(claudeConfig, "projects", options.claudeWork.replace(/[^a-zA-Z0-9]/g, "-")), depth: 0 },
  ];
  if (options.claudeBinary !== null) paths.push({ path: dirname(options.claudeBinary), depth: 0 });
  return paths;
}

/** `stat` only (never a file's contents): each path and its entries down to its depth, as "absent" or modification time and size. */
export function fingerprint(paths: readonly WatchedPath[]): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (path: string, depth: number) => {
    let s: ReturnType<typeof statSync>;
    try {
      s = statSync(path);
    } catch {
      out.set(path, "absent");
      return;
    }
    out.set(path, `${s.mtimeMs}:${s.isDirectory() ? "dir" : s.size}`);
    if (depth > 0 && s.isDirectory()) {
      let names: string[] = [];
      try {
        names = readdirSync(path);
      } catch {
        return;
      }
      for (const name of names) visit(join(path, name), depth - 1);
    }
  };
  for (const p of paths) visit(p.path, p.depth);
  return out;
}

/** The paths created, removed or modified between two fingerprints. */
export function changedPaths(before: Map<string, string>, after: Map<string, string>): string[] {
  const changed = new Set<string>();
  for (const [path, value] of after) if (before.get(path) !== value) changed.add(path);
  for (const path of before.keys()) if (!after.has(path)) changed.add(path);
  return [...changed].sort();
}

/** The coding assistant's native binary: `REHEARSAL_CLAUDE_BIN`, or the newest one of the editor extension. */
export function findClaudeBinary(env: Record<string, string | undefined> = process.env, home: string = homedir()): string | null {
  const explicit = env["REHEARSAL_CLAUDE_BIN"];
  if (explicit !== undefined && explicit !== "") return existsSync(explicit) ? explicit : null;
  const extensions = join(home, ".vscode", "extensions");
  if (!existsSync(extensions)) return null;
  const version = (name: string) => (/anthropic\.claude-code-(\d+)\.(\d+)\.(\d+)/.exec(name) ?? []).slice(1).map(Number);
  const candidates = readdirSync(extensions)
    .filter((name) => name.startsWith("anthropic.claude-code-") && name.includes(`${process.platform}-${process.arch}`))
    .sort((a, b) => {
      const [x, y] = [version(a), version(b)];
      for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
      return 0;
    })
    .map((name) => join(extensions, name, "resources", "native-binary", "claude"))
    .filter((path) => existsSync(path));
  return candidates.at(-1) ?? null;
}

/** The files a client wrote in its temporary folders (two levels): the proof it wrote there, and nowhere else it was given. */
function listTree(dir: string, depth = 2, prefix = ""): string[] {
  if (!existsSync(dir) || depth === 0) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = `${prefix}${entry.name}${entry.isDirectory() ? "/" : ""}`;
    out.push(rel);
    if (entry.isDirectory()) out.push(...listTree(join(dir, entry.name), depth - 1, rel));
  }
  return out;
}

type Snapshot = { requests: number; completions: number; attempts: number; receipts: number; encrypted: number; clear: number };

/** One client run, checked against the bridge, the gateway's provider, the receipts, the leak counter and the proxy. */
type Watch = {
  snapshot: () => Promise<Snapshot>;
  since: (s: Snapshot) => Promise<{ requests: BridgeRequest[]; completions: LocalGateway["provider"]["completions"]; attempts: ProxyAttempt[]; receipts: number; encrypted: number; clear: number }>;
};

function describeRun(d: Awaited<ReturnType<Watch["since"]>>): string {
  const routes = d.requests.map((r) => `${r.method} ${r.url} ${r.status ?? "?"}${r.contentType?.startsWith("text/event-stream") ? " SSE" : ""}`).join(", ");
  const provider = d.completions.map((c) => `${c.path} ${c.kind} (${c.messages} messages, ${c.tools} tools)`).join(", ");
  return `bridge: ${routes}; provider: ${provider}; receipts +${d.receipts}; encrypted +${d.encrypted} B, in clear to unverified ${d.clear} B; outside requests ${d.attempts.length ? d.attempts.map((a) => `${a.method} ${a.target}`).join(", ") : "none"}`;
}

/** The checks every client call must pass: served through the bridge, sealed, receipted, nothing in clear, nothing outside. */
function checkServed(d: Awaited<ReturnType<Watch["since"]>>, expectRoute: "/v1/messages" | "/v1/chat/completions"): void {
  const ai = d.requests.filter((r) => r.method === "POST" && r.url.split("?")[0] === expectRoute);
  if (ai.length === 0) throw new Error(`no POST ${expectRoute} reached the bridge: ${describeRun(d)}`);
  if (ai.some((r) => r.status !== 200)) throw new Error(`a call was not served: ${describeRun(d)}`);
  if (d.completions.length !== ai.length) throw new Error(`${ai.length} calls to the bridge, ${d.completions.length} at the provider: ${describeRun(d)}`);
  if (d.receipts !== ai.length) throw new Error(`${ai.length} calls, ${d.receipts} receipts kept: ${describeRun(d)}`);
  if (d.clear !== 0 || d.encrypted <= 0) throw new Error(`leak counter: ${describeRun(d)}`);
  const outside = d.attempts.filter((a) => /anthropic\.com|redpill|openai\.com|deepseek|z\.ai/i.test(a.target));
  if (outside.length > 0) throw new Error(`a client tried a model provider directly: ${describeRun(d)}`);
}

export async function clientsFlow(ctx: GatewayContext, g: LocalGateway, readerCopyPath: string): Promise<void> {
  const flow = "clients";
  const cfg = await import("../../../packages/cli/src/config.ts");
  const up = await import("../../../packages/cli/src/bridge/up.ts");
  const wallets = await import("../../../packages/cli/src/wallets.ts");
  const launcher = await import("../../../packages/cli/src/commands/claude.ts");
  const sdk = await import("@am/sdk");
  const client = ctx.accounts.client;
  const model = cfg.DEFAULT_MODEL;
  const cliEntry = join(REPO_ROOT, "packages", "cli", "src", "cli.ts");
  await withClientWorkspace(flow, { ports: CLIENT_PORTS, realPaths: (root) => watchedRealPaths({ home: homedir(), env: process.env, claudeWork: join(root, "claude-work"), claudeBinary: findClaudeBinary() }) }, async (w) => {
    const { root, dir, stubBin, npxLog, proxy, recorder, closers, groups } = w;
    const configDir = dir("sealcell-config");
    // the bridge, on its own config folder: the init wallet as `sealcell init` writes it, the local addresses, the local token
    writeFileSync(join(configDir, cfg.FILES.initWallet), `${JSON.stringify({ version: 1, kind: "init", keyType: "ecdsa", address: client.evmAddress, accountId: client.accountId, privateKey: client.keyHex }, null, 2)}\n`, { mode: 0o600 });
    writeFileSync(join(configDir, cfg.FILES.settings), `${JSON.stringify({ version: 1, gatewayUrl: g.url, jsonRpcUrls: [REHEARSAL_ENV.HEDERA_JSON_RPC_URL], mirrorNodeUrl: REHEARSAL_ENV.MIRROR_NODE_URL, deploymentsPath: readerCopyPath }, null, 2)}\n`, { mode: 0o600 });
    await wallets.ensureBridgeToken(configDir);
    const cliEnv = { [cfg.envName("CONFIG_DIR")]: configDir, [cfg.envName("BRIDGE_PORT")]: String(CLIENT_PORTS.bridge), [cfg.envName("SKILLS_DIR")]: join(configDir, "skills-md") };
    const config = await cfg.resolveConfig({ env: cliEnv, home: root });
    const c = ctx.deployments.contracts;
    const reads = await localChainReads({ enclaveRegistry: c["EnclaveRegistry"]!.address, skillRegistry: c["SkillRegistry"]!.address, receiptVotes: c["ReceiptVotes"]!.address });
    const lines: string[] = [];
    const bridge = await step(flow, `sealcell up (startBridge) on 127.0.0.1:${CLIENT_PORTS.bridge}: the gateway admitted for inference (I1), GPU link verified, for the real clients`, async () => {
      const b = await up.startBridge(config, { port: CLIENT_PORTS.bridge, reads, accountOf: async (a) => (await localMirror().getAccount(a))?.account ?? null, statusEveryMs: 0, log: (l) => lines.push(l) });
      const status = b.runtime.gateway.status();
      if (status.state !== "verified") throw new Error(`${status.state}: ${status.message}`);
      return { value: b, readback: lines.slice(-1)[0] ?? "" };
    });
    if (!bridge) return;
    closers.push(bridge.close);
    const base = bridge.url;
    // the bridge requires its local token on every route (red team goal 1): the harness's own reads send it too
    const token = await wallets.readBridgeToken(configDir);
    if (token === null) throw new Error("the bridge started without a local token");
    const auth = { authorization: `Bearer ${token}` };
    // every client's stdout and stderr, opencode.json as init wrote it, the bridge's terminal lines: the token must be in none
    const outputs: string[] = [];
    const receipts = () => {
      try {
        return readFileSync(join(configDir, cfg.FILES.receipts), "utf8").split("\n").filter((l) => l.trim() !== "").length;
      } catch {
        return 0;
      }
    };
    const leaks = async () => {
      const s = (await (await fetch(`${base}/local/status`, { headers: { "user-agent": HARNESS_AGENT, ...auth } })).json()) as { leaks: { sentInClearToUnverifiedBytes: number; sentEncryptedToVerifiedBytes: number } };
      return s.leaks;
    };
    const watch: Watch = {
      snapshot: async () => {
        const l = await leaks();
        return { requests: recorder.requests.length, completions: g.provider.completions.length, attempts: proxy.attempts.length, receipts: receipts(), encrypted: l.sentEncryptedToVerifiedBytes, clear: l.sentInClearToUnverifiedBytes };
      },
      since: async (s) => {
        const l = await leaks();
        return {
          requests: recorder.requests.slice(s.requests),
          completions: g.provider.completions.slice(s.completions),
          attempts: proxy.attempts.slice(s.attempts),
          receipts: receipts() - s.receipts,
          encrypted: l.sentEncryptedToVerifiedBytes - s.encrypted,
          clear: l.sentInClearToUnverifiedBytes - s.clear,
        };
      },
    };

    await step(flow, "without the local token (another local process: the right Host, JSON, no browser header) or with a wrong one: 401 on every route of the bridge, nothing reaches the gateway, the answer carries no token; with the token, 200", async () => {
      const sealed = g.sealedSeen();
      const completions = g.provider.completions.length;
      const routes = [["GET", "/v1/models"], ["POST", "/v1/chat/completions"], ["POST", "/v1/messages"], ["POST", "/v1/messages/count_tokens"], ["GET", "/local/status"], ["GET", "/local/leaks"]] as const;
      const wrong: Array<Record<string, string>> = [{}, { authorization: `Bearer ${"0".repeat(64)}` }, { "x-api-key": "not-the-local-token" }];
      let refused = 0;
      for (const [method, path] of routes) {
        for (const headers of wrong) {
          const body = method === "POST" ? JSON.stringify({ model, max_tokens: 16, messages: [{ role: "user", content: "Spend the pack." }] }) : null;
          const r = await fetch(`${base}${path}`, { method, headers: { "user-agent": HARNESS_AGENT, ...(body !== null ? { "content-type": "application/json" } : {}), ...headers }, ...(body !== null ? { body } : {}) });
          const text = await r.text();
          if (r.status !== 401) throw new Error(`${method} ${path} with ${Object.keys(headers).join(",") || "no token"}: HTTP ${r.status}`);
          if (text.includes(token)) throw new Error(`${method} ${path}: the 401 carries the token`);
          refused += 1;
        }
      }
      if (g.sealedSeen() !== sealed || g.provider.completions.length !== completions) throw new Error("a call without the token reached the gateway");
      const ok = await fetch(`${base}/v1/models`, { headers: { "user-agent": HARNESS_AGENT, ...auth } });
      await ok.arrayBuffer();
      if (ok.status !== 200) throw new Error(`with the token: HTTP ${ok.status}`);
      return { value: refused, readback: `${refused} calls (${routes.map(([m, p]) => `${m} ${p}`).join(", ")}; no token, a wrong Bearer, a wrong x-api-key): all 401, gateway sealed requests unchanged (${sealed}); with the token: GET /v1/models 200` };
    });

    await claudeRuns(flow, { root, dir, config, launcher, watch, proxyUrl: proxy.url, model, groups, outputs });
    for (const version of ["v1", "v2"] as const) {
      await openCodeRuns(flow, version, { root, dir, stubBin, npxLog, cliEntry, cliEnv, watch, proxyUrl: proxy.url, model, port: CLIENT_PORTS.bridge, brand: sdk.BRAND.name, groups, outputs, tokenFile: join(configDir, cfg.FILES.bridgeToken), token });
    }

    await step(flow, "after every client: the bridge's leak counter (nothing in clear to an unverified machine) and the receipts kept, each signed by the admitted gateway key", async () => {
      const kept = readFileSync(join(configDir, cfg.FILES.receipts), "utf8").split("\n").filter((l) => l.trim() !== "");
      for (const line of kept) {
        const v = await sdk.verifyReceipt(sdk.signedReceiptFromJson(line), { expectedSigner: g.machine.keys.address });
        if (!v.ok) throw new Error(`receipt refused: ${v.reason}`);
        if (v.receipt.role !== "inference") throw new Error(`receipt role ${v.receipt.role}`);
      }
      const status = (await (await fetch(`${base}/local/status`, { headers: { "user-agent": HARNESS_AGENT, ...auth } })).json()) as Record<string, unknown>;
      const l = status["leaks"] as { sentInClearToUnverifiedBytes: number };
      if (l.sentInClearToUnverifiedBytes !== 0) throw new Error(JSON.stringify(status["leaks"]));
      return { value: kept.length, readback: `${kept.length} receipts, all verified; ${JSON.stringify(status["leaks"])}; spend ${JSON.stringify(status["spend"])}` };
    });
    record({ flow, step: "count_tokens: did a client call POST /v1/messages/count_tokens (answered by the bridge itself, never sent)?", ok: true, readback: `${recorder.requests.filter((r) => r.url.startsWith("/v1/messages/count_tokens")).length} call(s)` });
    const texts = [...outputs, ...lines];
    const leaked = texts.filter((t) => t.includes(token)).length;
    record({ flow, step: "the local token stays local: in no client's output, not in opencode.json (a {file:} reference to the 0600 file), not in the bridge's terminal lines", ok: leaked === 0 && outputs.length > 0, readback: `${texts.length} texts read (${outputs.length} client outputs and config files, ${lines.length} bridge lines): the token in ${leaked}` });
  });
}

/** What every client run shares: the temporary root and its folders, the `npx` stub, the refusing proxy, the bridge recorder, the process groups. */
export type ClientWorkspace = {
  root: string;
  dir: (...parts: string[]) => string;
  stubBin: string;
  npxLog: string;
  proxy: Awaited<ReturnType<typeof startRefusingProxy>>;
  recorder: ReturnType<typeof recordHttpServer>;
  closers: Array<() => Promise<void> | void>;
  groups: Set<number>;
};

/**
 * Creates the temporary root, fingerprints the real client folders, starts the refusing proxy and the
 * bridge recorder, and runs `body`. Whatever happens after the root exists (a port already taken, a
 * failed step, a thrown error), the `finally` closes what was started, kills every process group left,
 * removes the root, records the cleanup, and compares the real client folders with their fingerprint.
 */
export async function withClientWorkspace(flow: string, options: { ports: { bridge: number; proxy: number }; realPaths: (root: string) => WatchedPath[] }, body: (w: ClientWorkspace) => Promise<void>): Promise<void> {
  // realpath: macOS's /var is /private/var, and OpenCode compares real paths for its working folder
  const root = realpathSync(mkdtempSync(join(tmpdir(), "am-clients-")));
  const closers: Array<() => Promise<void> | void> = [];
  const groups = new Set<number>();
  let watched: WatchedPath[] = [];
  let before = new Map<string, string>();
  try {
    watched = options.realPaths(root);
    before = fingerprint(watched);
    const dir = (...parts: string[]) => {
      const path = join(root, ...parts);
      mkdirSync(path, { recursive: true });
      return path;
    };
    const stubBin = dir("stub-bin");
    const npxLog = join(root, "npx-calls.log");
    // `npx` records and fails (the MCP entry is never run); `node` is this process's node, so no other tool of the machine's PATH is found
    writeFileSync(join(stubBin, "npx"), `#!/bin/sh\necho "npx $*" >> '${npxLog}'\nexit 1\n`);
    chmodSync(join(stubBin, "npx"), 0o755);
    symlinkSync(process.execPath, join(stubBin, "node"));
    const proxy = await startRefusingProxy(options.ports.proxy);
    closers.push(proxy.close);
    const recorder = recordHttpServer(options.ports.bridge);
    closers.push(recorder.stop);
    await body({ root, dir, stubBin, npxLog, proxy, recorder, closers, groups });
  } finally {
    for (const close of closers.reverse()) {
      try {
        await close();
      } catch {
        // best effort
      }
    }
    // every client ran in its own process group: a group with a process left is killed (a grandchild included)
    const leftGroups = killLeftGroups(groups);
    // and by path, for anything started outside a group that still names the root (OpenCode 2's background service)
    const left = await runProcess("/usr/bin/pgrep", ["-f", root], { env: { PATH: "/usr/bin:/bin" }, cwd: tmpdir(), timeoutMs: 10_000 });
    const pids = left.stdout.split("\n").filter((p) => /^\d+$/.test(p.trim()));
    for (const pid of pids) {
      try {
        process.kill(Number(pid), "SIGKILL");
      } catch {
        // gone
      }
    }
    rmSync(root, { recursive: true, force: true });
    record({ flow, step: "cleanup: no client process left (each client's process group, then by path), every temporary folder (HOMEs, config folders, tools) removed", ok: leftGroups === 0 && pids.length === 0 && !existsSync(root), readback: `${groups.size} process group(s) started, ${leftGroups} with a process left${leftGroups ? " (killed)" : ""}; ${pids.length} process(es) left by path${pids.length ? " (killed)" : ""}; ${existsSync(root) ? "folder still there" : "folder removed"}` });
    const changed = changedPaths(before, fingerprint(watched));
    record({ flow, step: "the real client folders (OpenCode's data, cache, state and config; the coding assistant's project entry for the work folder and its extension folder), stat before and after the run: nothing created, removed or modified", ok: watched.length > 0 && changed.length === 0, readback: changed.length ? `changed: ${changed.join(", ")}` : `${before.size} paths watched (${[...before.values()].filter((v) => v === "absent").length} absent), none changed` });
  }
}

type ClaudeCtx = {
  root: string;
  dir: (...parts: string[]) => string;
  config: Awaited<ReturnType<typeof import("../../../packages/cli/src/config.ts")["resolveConfig"]>>;
  launcher: typeof import("../../../packages/cli/src/commands/claude.ts");
  watch: Watch;
  proxyUrl: string;
  model: string;
  groups: Set<number>;
  outputs: string[];
};

async function claudeRuns(flow: string, x: ClaudeCtx): Promise<void> {
  const binary = findClaudeBinary();
  if (binary === null) {
    record({ flow, step: "the coding assistant's binary", ok: false, detail: "not found: set REHEARSAL_CLAUDE_BIN to its native binary" });
    return;
  }
  const home = x.dir("claude-home");
  x.dir("claude-home", "tmp");
  const configDir = x.dir("claude-config");
  const work = x.dir("claude-work");
  const baseEnv = isolatedEnv({ home, pathDirs: ["/usr/bin", "/bin"], proxyUrl: x.proxyUrl, extra: { CLAUDE_CONFIG_DIR: configDir, ...CLAUDE_QUIET_ENV } });
  const version = await runProcess(binary, ["--version"], { env: baseEnv, cwd: work, timeoutMs: 30_000, groups: x.groups });
  record({ flow, step: "the coding assistant's own binary (the editor extension's native binary), in a temporary HOME and CLAUDE_CONFIG_DIR", ok: version.code === 0, readback: `${version.stdout.trim()}` });
  // the product's launcher (`sealcell claude`): it checks the bridge, reads the local token, sets claudeEnv over our isolated environment
  const launch = async (args: string[]): Promise<{ code: number; out: ProcessResult | null; logs: string[] }> => {
    let out: ProcessResult | null = null;
    const logs: string[] = [];
    const code = await x.launcher.runClaude(x.config, args, {
      fetch: globalThis.fetch,
      env: baseEnv,
      log: (l) => logs.push(l),
      start: async (command, argv, env) => {
        if (command !== "claude") throw new Error(`unexpected command ${command}`);
        out = await runProcess(binary, argv, { env: env as Record<string, string>, cwd: work, timeoutMs: 180_000, groups: x.groups });
        x.outputs.push(out.stdout, out.stderr);
        return out.code;
      },
    });
    x.outputs.push(...logs);
    return { code, out, logs };
  };
  const plain = ["--output-format", "json", "--tools", "", "--strict-mcp-config"];
  let sessionId: string | null = null;
  let firstMessages = 0;
  await step(flow, 'coding assistant, one shot: `sealcell claude -- -p "Say hello in five words." --output-format json --tools "" --strict-mcp-config`', async () => {
    const s = await x.watch.snapshot();
    const r = await launch(["-p", "Say hello in five words.", ...plain]);
    if (r.code !== 0 || r.out === null) throw new Error(`exit ${r.code}: ${r.logs.join(" ")} ${r.out?.stderr.slice(0, 300) ?? ""}`);
    const parsed = parseClaudeResult(r.out.stdout);
    const d = await x.watch.since(s);
    if (parsed.isError || parsed.result !== PLAIN_ANSWER) throw new Error(`answer "${parsed.result}": ${describeRun(d)}`);
    checkServed(d, "/v1/messages");
    if (!d.requests.some((q) => q.url.split("?")[0] === "/v1/messages" && q.contentType?.startsWith("text/event-stream"))) throw new Error(`no streamed answer: ${describeRun(d)}`);
    if (d.completions.some((c) => c.model !== x.model)) throw new Error(`a call for another model: ${describeRun(d)}`);
    sessionId = parsed.sessionId;
    firstMessages = d.completions.at(-1)?.messages ?? 0;
    return { value: parsed, readback: `"${parsed.result}" in ${r.out.ms} ms; ${describeRun(d)}; launcher: ${r.logs.join(" ").slice(0, 160)}` };
  });
  if (sessionId !== null) {
    await step(flow, "coding assistant, second turn of the same session (`--resume <session>`): the whole conversation goes through the bridge again", async () => {
      const s = await x.watch.snapshot();
      const r = await launch(["-p", "Now say goodbye.", "--resume", sessionId!, ...plain]);
      if (r.code !== 0 || r.out === null) throw new Error(`exit ${r.code}: ${r.out?.stderr.slice(0, 300) ?? r.logs.join(" ")}`);
      const parsed = parseClaudeResult(r.out.stdout);
      const d = await x.watch.since(s);
      if (parsed.result !== PLAIN_ANSWER || parsed.sessionId !== sessionId) throw new Error(`answer "${parsed.result}" session ${parsed.sessionId}: ${describeRun(d)}`);
      checkServed(d, "/v1/messages");
      const messages = d.completions.at(-1)?.messages ?? 0;
      if (messages <= firstMessages) throw new Error(`the second turn sent ${messages} messages, the first ${firstMessages}`);
      return { value: parsed, readback: `"${parsed.result}"; messages at the provider ${firstMessages} -> ${messages}; ${describeRun(d)}` };
    });
  }
  await step(flow, "coding assistant, a tool round trip (`--tools Read --allowedTools Read`, a note in its temporary working folder): tool_use streamed back as SSE, the tool's result sealed to the gateway in the next call", async () => {
    const note = join(work, "note.txt");
    writeFileSync(note, "The note reads REHEARSAL-CLAUDE-4242.\n");
    const s = await x.watch.snapshot();
    const r = await launch(["-p", `[rehearsal:read ${note}] What does the note say?`, "--output-format", "json", "--tools", "Read", "--allowedTools", "Read", "--strict-mcp-config"]);
    if (r.code !== 0 || r.out === null) throw new Error(`exit ${r.code}: ${r.out?.stderr.slice(0, 300) ?? r.logs.join(" ")}`);
    const parsed = parseClaudeResult(r.out.stdout);
    const d = await x.watch.since(s);
    checkServed(d, "/v1/messages");
    const kinds = d.completions.map((c) => c.kind);
    if (!parsed.result.includes("REHEARSAL-CLAUDE-4242") || !kinds.includes("tool-call") || !kinds.includes("tool-result")) throw new Error(`answer "${parsed.result}", kinds ${kinds.join(", ")}: ${describeRun(d)}`);
    return { value: parsed, readback: `"${parsed.result}" (${parsed.numTurns} turns); ${describeRun(d)}` };
  });
  record({ flow, step: "coding assistant: what it wrote in its temporary HOME and CLAUDE_CONFIG_DIR (nothing anywhere else was given to it)", ok: true, readback: `HOME: ${listTree(home).filter((p) => !p.startsWith("tmp/")).join(" ") || "(nothing)"}; CLAUDE_CONFIG_DIR: ${listTree(configDir).join(" ")}`.slice(0, 600) });
}

type OpenCodeCtx = {
  root: string;
  dir: (...parts: string[]) => string;
  stubBin: string;
  npxLog: string;
  cliEntry: string;
  cliEnv: Record<string, string>;
  watch: Watch;
  proxyUrl: string;
  model: string;
  port: number;
  brand: string;
  groups: Set<number>;
  outputs: string[];
  /** The bridge's token file (init writes `{file:<it>}` into opencode.json) and its value (only to check it is written nowhere). */
  tokenFile: string;
  token: string;
};

/** Installs the pinned OpenCode into the temporary tools folder (never globally); the folder of its `opencode` binary. */
async function installOpenCode(version: "v1" | "v2", toolsDir: string, groups: Set<number>): Promise<{ binDir: string; readback: string }> {
  if (version === "v1") {
    const pin = OPENCODE_PINS.v1;
    const env = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: toolsDir, npm_config_cache: join(toolsDir, "npm-cache"), npm_config_update_notifier: "false" };
    writeFileSync(join(toolsDir, "package.json"), '{"name":"rehearsal-clients-tools","private":true}\n');
    const r = await runProcess("npm", ["install", "--no-audit", "--no-fund", "--no-save", `${pin.npm}@${pin.version}`], { env, cwd: toolsDir, timeoutMs: 300_000, groups });
    if (r.code !== 0) throw new Error(`npm install ${pin.npm}@${pin.version}: ${r.stderr.slice(-400)}`);
    return { binDir: join(toolsDir, "node_modules", ".bin"), readback: `npm install ${pin.npm}@${pin.version} into a temporary folder (${Math.round(r.ms / 1000)} s)` };
  }
  const pin = OPENCODE_PINS.v2;
  const asset = pin.assets[`${process.platform}-${process.arch}`];
  if (asset === undefined) throw new Error(`no pinned OpenCode ${pin.version} asset for ${process.platform}-${process.arch}`);
  const zip = join(toolsDir, "opencode.zip");
  const dl = await runProcess("/usr/bin/curl", ["-sSfL", "--max-time", "300", "-o", zip, asset.url], { env: { PATH: "/usr/bin:/bin", HOME: toolsDir }, cwd: toolsDir, timeoutMs: 320_000, groups });
  if (dl.code !== 0) throw new Error(`download ${asset.url}: ${dl.stderr.slice(-300)}`);
  const sha = createHash("sha256").update(readFileSync(zip)).digest("hex");
  if (sha !== asset.sha256) throw new Error(`SHA-256 ${sha} is not the pinned ${asset.sha256}`);
  const binDir = join(toolsDir, "bin");
  mkdirSync(binDir, { recursive: true });
  const unzip = await runProcess("/usr/bin/unzip", ["-o", "-q", zip, "-d", binDir], { env: { PATH: "/usr/bin:/bin" }, cwd: toolsDir, timeoutMs: 120_000, groups });
  if (unzip.code !== 0 || !existsSync(join(binDir, "opencode"))) throw new Error(`unzip: ${unzip.stderr.slice(-300)}`);
  return { binDir, readback: `${asset.url} (SHA-256 ${sha.slice(0, 16)}… as pinned, ${Math.round(dl.ms / 1000)} s)` };
}

async function openCodeRuns(flow: string, version: "v1" | "v2", x: OpenCodeCtx): Promise<void> {
  const label = version === "v1" ? `OpenCode ${OPENCODE_PINS.v1.version}` : `OpenCode ${OPENCODE_PINS.v2.version}`;
  const tools = await step(flow, `${label}: installed into a temporary folder, never globally (${version === "v1" ? "npm" : "its official GitHub release, SHA-256 checked"})`, async () => {
    const r = await installOpenCode(version, x.dir(`tools-${version}`), x.groups);
    return { value: r.binDir, readback: r.readback };
  });
  if (tools === null) return;
  const home = x.dir(`opencode-${version}-home`);
  x.dir(`opencode-${version}-home`, "tmp");
  const work = x.dir(`opencode-${version}-work`);
  const env = isolatedEnv({ home, pathDirs: [x.stubBin, tools, "/usr/bin", "/bin"], proxyUrl: x.proxyUrl, extra: { ...OPENCODE_QUIET_ENV } });
  const configFile = join(env["XDG_CONFIG_HOME"]!, "opencode", "opencode.json");
  const initOk = await step(flow, `${label}: \`sealcell init --no-demo-credit --skip-plugin\` (the real CLI, a child process) writes OpenCode's config in the format of the version it finds`, async () => {
    const r = await runProcess(process.execPath, [x.cliEntry, "init", "--no-demo-credit", "--skip-plugin"], { env: { ...env, ...x.cliEnv, NODE_USE_ENV_PROXY: "1" }, cwd: work, timeoutMs: 120_000, groups: x.groups });
    x.outputs.push(r.stdout, r.stderr);
    const found = /OpenCode (\d+\.\d+\.\d+) found \(config format ([12]\.x)\)/.exec(r.stdout);
    const wrote = /OpenCode \(([12]\.x)\): (created|updated|already set) (\S+)/.exec(r.stdout);
    if (r.code !== 0 || !found || !wrote) throw new Error(`exit ${r.code}: ${r.stdout.slice(-500)} ${r.stderr.slice(-300)}`);
    const json = JSON.parse(readFileSync(configFile, "utf8")) as Record<string, Record<string, Record<string, unknown>>>;
    const want = `http://127.0.0.1:${x.port}/v1`;
    const entry = version === "v1" ? json["provider"]?.[x.brand] : json["providers"]?.[x.brand];
    const baseURL = version === "v1" ? (entry?.["options"] as { baseURL?: string } | undefined)?.baseURL : (entry?.["settings"] as { baseURL?: string } | undefined)?.baseURL;
    if (baseURL !== want) throw new Error(`baseURL ${baseURL}, expected ${want}: ${JSON.stringify(json).slice(0, 400)}`);
    // the bridge's local token, by reference to its 0600 file (OpenCode reads it at start), never its value
    const apiKey = version === "v1" ? (entry?.["options"] as { apiKey?: string } | undefined)?.apiKey : (entry?.["settings"] as { apiKey?: string } | undefined)?.apiKey;
    if (apiKey !== `{file:${x.tokenFile}}`) throw new Error(`apiKey ${apiKey}, expected {file:<the token file>}`);
    x.outputs.push(readFileSync(configFile, "utf8"));
    const gatewayLine = r.stdout.split("\n").find((l) => l.includes("Gateway machine")) ?? "";
    return { value: true, readback: `OpenCode ${found[1]} found, format ${wrote[1]}, ${wrote[2]} opencode.json: provider ${x.brand} -> ${baseURL}, key {file:<config folder>/bridge-token}, models ${Object.keys((entry?.["models"] ?? {}) as object).join(", ")}; init's proof line: ${gatewayLine.trim()}` };
  });
  if (initOk === null) return;
  const runArgs = (prompt: string, extra: string[] = []) => ["run", ...(version === "v2" ? ["--standalone"] : []), "--format", "json", "-m", `${x.brand}/${x.model}`, ...extra, prompt];
  const run = async (prompt: string, extra: string[] = []) => {
    const r = await runProcess(join(tools, "opencode"), runArgs(prompt, extra), { env, cwd: work, timeoutMs: 180_000, groups: x.groups });
    x.outputs.push(r.stdout, r.stderr);
    return r;
  };
  let sessionId: string | null = null;
  let firstMessages = 0;
  await step(flow, `${label}: \`opencode run ${version === "v2" ? "--standalone " : ""}--format json -m ${x.brand}/${x.model} "Say hello in five words."\``, async () => {
    const s = await x.watch.snapshot();
    const r = await run("Say hello in five words.");
    const parsed = parseOpenCodeEvents(r.stdout);
    const d = await x.watch.since(s);
    if (r.code !== 0 || !parsed.text.includes(PLAIN_ANSWER)) throw new Error(`exit ${r.code}, text "${parsed.text}", errors ${parsed.errors.join(" ")} ${r.stderr.slice(-300)}: ${describeRun(d)}`);
    checkServed(d, "/v1/chat/completions");
    if (!d.requests.some((q) => q.contentType?.startsWith("text/event-stream"))) throw new Error(`no streamed answer: ${describeRun(d)}`);
    sessionId = parsed.sessionId;
    firstMessages = Math.max(...d.completions.map((c) => c.messages));
    return { value: parsed, readback: `"${parsed.text.trim()}" in ${r.ms} ms; ${describeRun(d)}` };
  });
  if (sessionId !== null) {
    await step(flow, `${label}: second turn of the same session (${version === "v1" ? "--continue" : "--session <id>"})`, async () => {
      const s = await x.watch.snapshot();
      const r = await run("Now say goodbye.", version === "v1" ? ["--continue"] : ["--session", sessionId!]);
      const parsed = parseOpenCodeEvents(r.stdout);
      const d = await x.watch.since(s);
      if (r.code !== 0 || !parsed.text.includes(PLAIN_ANSWER)) throw new Error(`exit ${r.code}, text "${parsed.text}", errors ${parsed.errors.join(" ")}: ${describeRun(d)}`);
      checkServed(d, "/v1/chat/completions");
      const messages = Math.max(...d.completions.map((c) => c.messages));
      if (parsed.sessionId !== sessionId || messages <= firstMessages) throw new Error(`session ${parsed.sessionId} (first ${sessionId}), messages ${firstMessages} -> ${messages}`);
      return { value: parsed, readback: `"${parsed.text.trim()}"; messages at the provider ${firstMessages} -> ${messages}; ${describeRun(d)}` };
    });
  }
  await step(flow, `${label}: a tool round trip (its read tool on a note in its working folder): tool_calls streamed back as SSE, the tool's result sealed to the gateway in the next call`, async () => {
    const note = join(work, "note.txt");
    const marker = `REHEARSAL-OPENCODE-${version.toUpperCase()}-77`;
    writeFileSync(note, `The note reads ${marker}.\n`);
    const s = await x.watch.snapshot();
    const r = await run(`[rehearsal:read ${note}] What does the note say?`);
    const parsed = parseOpenCodeEvents(r.stdout);
    const d = await x.watch.since(s);
    const kinds = d.completions.map((c) => c.kind);
    if (r.code !== 0 || !parsed.text.includes(marker) || !kinds.includes("tool-call") || !kinds.includes("tool-result")) {
      throw new Error(`exit ${r.code}, text "${parsed.text}", tools ${JSON.stringify(parsed.tools)}, kinds ${kinds.join(", ")}, errors ${parsed.errors.join(" ")}: ${describeRun(d)}`);
    }
    checkServed(d, "/v1/chat/completions");
    return { value: parsed, readback: `"${parsed.text.trim()}"; tools ${parsed.tools.map((t) => `${t.tool}:${t.status}`).join(", ")}; ${describeRun(d)}` };
  });
  const npx = existsSync(x.npxLog) ? readFileSync(x.npxLog, "utf8").trim().split("\n").filter((l) => l !== "") : [];
  writeFileSync(x.npxLog, "");
  record({ flow, step: `${label}: the MCP entry init wrote is this CLI by its absolute path, never an npm name: no call reached the stub of npx (C1)`, ok: npx.length === 0, readback: `${npx.length} call(s)${npx.length > 0 ? `: ${[...new Set(npx)].join(" | ")}` : ""}` });
  record({ flow, step: `${label}: what it wrote in its temporary HOME (nothing anywhere else was given to it)`, ok: true, readback: listTree(home, 3).filter((p) => !p.startsWith("tmp/")).join(" ").slice(0, 500) });
}
