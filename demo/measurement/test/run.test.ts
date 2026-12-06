/**
 * The runner, end to end, offline: local git repositories, a fake agent (never the real one: a
 * function that behaves as OpenCode does, reading its config and its standard input), a fake
 * provider and a fake bridge on 127.0.0.1. The results file is parsed with the site's
 * `MeasurementSchema` (of `@am/sdk`).
 */
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BRIDGE_NONCE_HEADER, BRIDGE_PROOF_HEADER, bridgeProof } from "@am/cli/bridge-client";
import { BRAND, MeasurementSchema, type BridgeStatus } from "@am/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { OPENCODE_QUIET_ENV, openCodeArgs } from "../../../packages/cli/src/commands/opencode.ts";
import { providerEntry, tokenFileReference } from "../../../packages/cli/src/init/opencode.ts";
import { fixtureFiles, fixtureSecrets } from "../src/fixture.ts";
import { FIXTURE_NAME, REPOS, SETTINGS, TASK_A, type RepoSpec } from "../src/protocol.ts";
import { ResultsSchema } from "../src/results.ts";
import {
  agentArgs,
  agentEnv,
  analyze,
  checkCleanAncestors,
  installAgent,
  openCodeConfig,
  planLines,
  prepare,
  publish,
  realDeps,
  runAfter,
  runBefore,
  spawnAgentForReal,
  verifyCheckout,
  type AgentSpawn,
  type RunnerDeps,
} from "../src/run.ts";
import { allFilesText, fakeKey, fakeUpstream, tempDir } from "./helpers.ts";

const real = realDeps();

/** The OpenCode binary of these tests: a path that never exists (the agent is a function). */
const AGENT_BIN = "/nonexistent/measurement-test/opencode";

/** `exec` that answers the pinned version for the fake binary, and runs everything else (git) for real. */
const execWithAgent =
  (version: string = SETTINGS.agent.version): RunnerDeps["exec"] =>
  (command, args, options) =>
    command === AGENT_BIN ? Promise.resolve({ code: 0, stdout: `${version}\n`, stderr: "" }) : real.exec(command, args, options);

/** OpenCode's own plugin package, as `install` leaves it (a fake: its package.json only). */
async function fakePlugin(version: string = SETTINGS.agent.version): Promise<string> {
  const dir = await tempDir("plugin");
  await mkdir(join(dir, "node_modules", "@opencode-ai", "plugin"), { recursive: true });
  await writeFile(join(dir, "node_modules", "@opencode-ai", "plugin", "package.json"), JSON.stringify({ name: "@opencode-ai/plugin", version }));
  await writeFile(join(dir, "package.json"), JSON.stringify({ dependencies: { "@opencode-ai/plugin": `^${version}` } }));
  return dir;
}

/** The bridge's token file of these tests (0600, outside the work folder). */
async function tokenFile(): Promise<string> {
  const dir = await tempDir("token");
  const path = join(dir, "bridge-token");
  await writeFile(path, `${BRIDGE_TOKEN}\n`, { mode: 0o600 });
  return path;
}

/** The bridge's local token in these tests (derived at run time). */
const BRIDGE_TOKEN = createHash("sha256").update("measurement test: the bridge's local token").digest("hex");

/**
 * The bridge's `/local/status` as the real bridge answers it: 401 without the local token (with its
 * proof when a nonce is sent), the status with it. `onStatus` counts the authorized reads.
 */
function fakeBridgeStatus(port: number, statusOf: () => BridgeStatus): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    expect(String(input)).toBe(`http://127.0.0.1:${port}/local/status`);
    const headers = new Headers(init?.headers);
    if (headers.get("authorization") !== `Bearer ${BRIDGE_TOKEN}`) {
      const nonce = headers.get(BRIDGE_NONCE_HEADER);
      const proof = nonce === null ? null : bridgeProof(BRIDGE_TOKEN, port, nonce);
      return new Response("{}", { status: 401, headers: { "content-type": "application/json", ...(proof !== null ? { [BRIDGE_PROOF_HEADER]: proof } : {}) } });
    }
    return new Response(JSON.stringify(statusOf()), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}
const git = async (cwd: string, ...args: string[]) => {
  const r = await real.exec("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args]);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

/** A small public-like repository in a local folder (cloned by path: no network). */
async function localOrigin(): Promise<{ dir: string; commit: string }> {
  const dir = await tempDir("origin");
  await git(dir, "init", "--quiet");
  await writeFile(join(dir, "README.md"), "# tiny\n\nA tiny library.\n");
  await mkdir(join(dir, "src"));
  await writeFile(join(dir, "src/lib.ts"), ["export function add(a: number, b: number): number {", "  return a + b;", "}", ""].join("\n"));
  await git(dir, "add", "--all");
  await git(dir, "commit", "--quiet", "-m", "first");
  return { dir, commit: await git(dir, "rev-parse", "HEAD") };
}

const fixtureSpec = REPOS.find((r) => r.name === FIXTURE_NAME) as RepoSpec;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const status = (clear: number, sealed: number, requests: number): BridgeStatus => ({
  version: 1,
  updatedAt: "2026-12-04T10:00:00Z",
  leaks: { sentInClearToUnverifiedBytes: clear, sentEncryptedToVerifiedBytes: sealed, requests },
  spend: { day: "2026-12-04", spentToday: "0.15", dailyCap: "1", perCallCap: "0.20" },
  machines: { verified: 1, gateway: { account: "0.0.5005", admitted: true, expiresAt: "2026-12-05T10:00:00Z" } },
});

/** OpenCode's read tool result: `<path>`, then each line as `<n>: <line>` (VERIFIED in 1.18.35). */
const readResult = (path: string, text: string) => {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return [`<path>${path}</path>`, "<type>file</type>", "<content>", ...lines.map((l, i) => `${i + 1}: ${l}`), "", `(End of file - total ${lines.length} lines)`, "</content>"].join("\n");
};

type OpenCodeJson = { provider: Record<string, { options: { baseURL: string; apiKey: string } }>; permission: Record<string, string> };

/**
 * A fake OpenCode: reads its global config in its fresh home (the provider entry: base URL and key,
 * `{env:…}` or `{file:…}` as OpenCode resolves them), takes the task from its standard input, reads
 * files of its folder and sends them (its history grows, OpenAI chat format), then edits README.md,
 * adds a new file and a build folder (ignored in the fabricated repository).
 */
function fakeAgent(spawned: AgentSpawn[], exitCodes: number[] = []) {
  return async (spec: AgentSpawn) => {
    spawned.push(spec);
    const configDir = join(spec.env.XDG_CONFIG_HOME as string, "opencode");
    // OpenCode's own plugin package is already in its fresh config folder (it would stall installing it)
    expect(JSON.parse(await readFile(join(configDir, "node_modules", "@opencode-ai", "plugin", "package.json"), "utf8"))).toMatchObject({ version: SETTINGS.agent.version });
    const config = JSON.parse(await readFile(join(configDir, "opencode.json"), "utf8")) as OpenCodeJson;
    const model = spec.args[spec.args.indexOf("-m") + 1] as string;
    const providerId = model.slice(0, model.indexOf("/"));
    const provider = config.provider[providerId];
    if (provider === undefined) throw new Error(`no provider ${providerId} in the config`);
    const ref = provider.options.apiKey;
    const key = ref.startsWith("{env:") ? (spec.env[ref.slice(5, -1)] as string) : (await readFile(ref.slice(6, -1), "utf8")).trim();
    const names = ["README.md", ".env", "src/lib.ts", "src/config.ts"];
    const messages: unknown[] = [
      { role: "system", content: "You are a coding agent." },
      { role: "user", content: spec.stdin },
    ];
    for (const n of names) {
      let text: string;
      try {
        text = await readFile(join(spec.cwd, n), "utf8");
      } catch {
        continue; // not in this repository
      }
      messages.push({ role: "assistant", content: null, tool_calls: [{ id: `c${messages.length}`, type: "function", function: { name: "read", arguments: JSON.stringify({ filePath: join(spec.cwd, n) }) } }] });
      messages.push({ role: "tool", tool_call_id: `c${messages.length - 1}`, content: readResult(join(spec.cwd, n), text) });
      const response = await fetch(`${provider.options.baseURL}/chat/completions?session=x`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: model.slice(providerId.length + 1), messages, stream: true }),
      });
      expect(response.ok).toBe(true);
    }
    await writeFile(join(spec.cwd, "README.md"), "# changed by the agent\n## Local setup\n");
    await writeFile(join(spec.cwd, "NOTES.md"), "notes of the agent\n");
    await mkdir(join(spec.cwd, "dist"), { recursive: true });
    await writeFile(join(spec.cwd, "dist", "build.js"), "built\n");
    return { exitCode: exitCodes.shift() ?? 0, timedOut: false };
  };
}

describe("the runner", () => {
  it("the dry run prints the frozen settings, the task verbatim and the noted commits", () => {
    const text = planLines({ work: "/tmp/w" }).join("\n");
    expect(text).toContain(TASK_A);
    expect(text).toContain("dry run");
    expect(text).toContain(`OpenCode ${SETTINGS.agent.version}`);
    expect(text).toContain(`model, before and after: ${SETTINGS.model}`);
    for (const r of REPOS) if (r.commit) expect(text).toContain(r.commit);
    expect(text).toContain("denied: bash, webfetch, websearch, external_directory");
    expect(text).toContain("/tmp/w/tools/opencode/node_modules/.bin/opencode");
  });

  it("refuses a checkout whose HEAD is not the noted commit", async () => {
    const { dir, commit } = await localOrigin();
    await expect(verifyCheckout(dir, commit, real)).resolves.toBeUndefined();
    await expect(verifyCheckout(dir, "0".repeat(40), real)).rejects.toThrow(/refused/);
    const work = await tempDir("work");
    const wrong: RepoSpec = { name: "local/wrong", url: dir, commit: "1".repeat(40), commitDate: null, language: "TS", kind: "public", knownFalsePositives: [] };
    await expect(prepare({ work, repos: [wrong] }, { ...real, log: () => {} })).rejects.toThrow(/cannot be checked out|refused/);
  });

  it("refuses a work folder with an instruction file above it", async () => {
    const parent = await tempDir("ancestors");
    await writeFile(join(parent, "CLAUDE.md"), "# instructions\n");
    await mkdir(join(parent, "work"));
    await expect(checkCleanAncestors(join(parent, "work"))).rejects.toThrow(/CLAUDE\.md exists above/);
  });

  it("never runs the real agent under the test runner", async () => {
    await expect(spawnAgentForReal({ command: "opencode", args: [], cwd: ".", env: {}, stdin: "", timeoutMs: 1, outputFile: "/dev/null" })).rejects.toThrow(/never runs an agent in tests/);
  });

  it("installs the pinned OpenCode and its own plugin package into the work folder only, and refuses another version", async () => {
    const work = await tempDir("install");
    const calls: string[][] = [];
    const exec: RunnerDeps["exec"] = async (command, args) => {
      calls.push([command, ...args]);
      // npm installing the plugin package: leave what npm leaves (its package.json is enough here)
      if (command === "npm" && args.at(-1)?.startsWith("@opencode-ai/plugin@")) {
        const dir = join(args[2] as string, "node_modules", "@opencode-ai", "plugin");
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "package.json"), JSON.stringify({ version: SETTINGS.agent.version }));
      }
      return { code: 0, stdout: `${SETTINGS.agent.version}\n`, stderr: "" };
    };
    const bin = await installAgent({ work }, { ...real, exec, log: () => {} });
    expect(bin).toBe(join(work, "tools", "opencode", "node_modules", ".bin", "opencode"));
    expect(calls[0]).toEqual(["npm", "install", "--prefix", join(work, "tools", "opencode"), "--no-fund", "--no-audit", "--loglevel=error", `opencode-ai@${SETTINGS.agent.version}`]);
    expect(calls[1]).toEqual([bin, "--version"]);
    expect(calls[2]).toEqual(["npm", "install", "--prefix", join(work, "tools", "opencode-plugin"), "--no-fund", "--no-audit", "--loglevel=error", `@opencode-ai/plugin@${SETTINGS.agent.version}`]);
    expect(calls.flat()).not.toContain("-g");
    await expect(installAgent({ work, agentBin: AGENT_BIN }, { ...real, exec: execWithAgent("1.17.0"), log: () => {} })).rejects.toThrow(/frozen version is 1\.18\.35/);
    await expect(installAgent({ work, agentBin: AGENT_BIN, agentPlugin: await fakePlugin("1.17.0") }, { ...real, exec: execWithAgent(), log: () => {} })).rejects.toThrow(/does not hold @opencode-ai\/plugin@1\.18\.35/);
  });

  it("gives the agent a minimal environment: a fresh home and its XDG folders, the launcher's quiet switches, the key of the before run only", () => {
    const shell = { PATH: "/bin", HOME: "/h", REDPILL_API_KEY: "should-not-pass-alone", OPENAI_API_KEY: "x", OTHER_SECRET: "s", XDG_CONFIG_HOME: "/h/.config", OPENCODE_CONFIG: "/h/oc.json" };
    const before = agentEnv({ shell, home: "/w/home", key: { name: "REDPILL_API_KEY", value: "k" } });
    expect(before).toEqual({
      PATH: "/bin",
      HOME: "/w/home",
      XDG_CONFIG_HOME: "/w/home/.config",
      XDG_DATA_HOME: "/w/home/.local/share",
      XDG_CACHE_HOME: "/w/home/.cache",
      XDG_STATE_HOME: "/w/home/.local/state",
      ...OPENCODE_QUIET_ENV,
      REDPILL_API_KEY: "k",
    });
    const after = agentEnv({ shell, home: "/w/home2" });
    expect(after.REDPILL_API_KEY).toBeUndefined();
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).filter((k) => k !== "REDPILL_API_KEY").sort());
  });

  it("sets the after run exactly as the product's launcher sets OpenCode (provider entry, model, quiet switches), but the address", async () => {
    const path = await tokenFile();
    const ours = openCodeConfig({ kind: "after", baseUrl: "http://127.0.0.1:1234", tokenFile: path });
    // the product's own entry (OpenCode 1.x format), the relay as its base URL, the token by reference to its file
    const product = providerEntry("1.x", { bridgeBaseUrl: "http://127.0.0.1:1234", apiKey: tokenFileReference(path), mcpEnvironment: {}, mcpCommand: [] });
    expect(ours).toEqual({ provider: { [BRAND.name]: product }, permission: SETTINGS.permission });
    expect(JSON.stringify(ours)).not.toContain(BRIDGE_TOKEN);
    expect(JSON.stringify(ours)).toContain(`{file:${path}}`);
    // the launcher's arguments on OpenCode 1.x (`-m <name>/<model>`) and its quiet switches
    expect(agentArgs("after")).toEqual(openCodeArgs(["run", "--format", "json"], SETTINGS.bridge.model, "1.x"));
    expect(agentArgs("after")).toContain(`${BRAND.name}/${SETTINGS.bridge.model}`);
    for (const [k, v] of Object.entries(OPENCODE_QUIET_ENV)) expect(agentEnv({ shell: {}, home: "/h" })[k], k).toBe(v);
    // no MCP server, no command, no agent, no instructions: the provider and the permissions only
    expect(Object.keys(ours).sort()).toEqual(["permission", "provider"]);
  });

  it("the before run: the same model and permissions, the provider RedPill behind the relay, its key by {env:…} only", () => {
    const ours = openCodeConfig({ kind: "before", baseUrl: "http://127.0.0.1:1235" }) as { provider: Record<string, { npm: string; options: { baseURL: string; apiKey: string }; models: unknown }>; permission: unknown };
    const entry = ours.provider[SETTINGS.provider.id];
    expect(entry?.npm).toBe("@ai-sdk/openai-compatible");
    expect(entry?.options).toEqual({ baseURL: "http://127.0.0.1:1235", apiKey: "{env:REDPILL_API_KEY}" });
    const product = providerEntry("1.x", { bridgeBaseUrl: "x", apiKey: null, mcpEnvironment: {}, mcpCommand: [] }) as { models: Record<string, unknown> };
    expect(entry?.models).toEqual(product.models);
    expect(Object.keys(product.models)).toContain(SETTINGS.model);
    expect(ours.permission).toEqual(SETTINGS.permission);
    expect(agentArgs("before")).toEqual(["run", "--format", "json", "-m", `redpill/${SETTINGS.model}`]);
    expect(SETTINGS.bridge.model).toBe(SETTINGS.model);
  });

  it("before, after, analyze and publish, end to end; the results parse with the site's schema", async () => {
    const origin = await localOrigin();
    const tiny: RepoSpec = { name: "local/tiny", url: pathToFileURL(origin.dir).href, commit: origin.commit, commitDate: null, language: "TypeScript", kind: "public", knownFalsePositives: [] };
    const repos = [tiny, fixtureSpec];
    const work = await tempDir("work");
    const provider = await fakeUpstream();
    const bridge = await fakeUpstream();
    cleanups.push(() => provider.close(), () => bridge.close());
    const bridgePort = Number(new URL(bridge.url).port);
    const userKey = fakeKey("USERKEY");
    const tokenPath = await tokenFile();
    const spawned: AgentSpawn[] = [];
    const logs: string[] = [];
    let statusCalls = 0;
    const deps: RunnerDeps = {
      ...real,
      exec: execWithAgent(),
      spawnAgent: fakeAgent(spawned),
      fetch: fakeBridgeStatus(bridgePort, () => {
        statusCalls += 1;
        // each after run: the bridge sealed what the agent sent, nothing in clear
        const n = Math.ceil(statusCalls / 2);
        return statusCalls % 2 === 1 ? status(0, 10_000 * n, 10 * n) : status(0, 10_000 * n + 4321, 10 * n + 3);
      }),
      bridgeToken: async () => BRIDGE_TOKEN,
      bridgeTokenFile: () => tokenPath,
      log: (l) => logs.push(l),
      now: () => new Date("2026-12-04T12:00:00.000Z"),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, [SETTINGS.provider.keyEnv]: userKey, UNRELATED_TOKEN: "unrelated" },
      findGitleaks: async () => null,
    };
    const options = { work, repos, providerUrl: provider.url, bridgePort, agentBin: AGENT_BIN, agentPlugin: await fakePlugin() };

    await prepare(options, deps);
    expect(logs.some((l) => l.includes(`local/tiny: ready at ${origin.commit}`))).toBe(true);

    for (const r of repos) await runBefore(r.name, options, deps);
    // one run per repository
    await expect(runBefore(tiny.name, options, deps)).rejects.toThrow(/one run per repository/);
    for (const r of repos) await runAfter(r.name, options, deps);

    // the agent: the task verbatim on its standard input, no message argument, a fresh home per run
    expect(spawned).toHaveLength(4);
    for (const s of spawned) {
      expect(s.command).toBe(AGENT_BIN);
      expect(s.stdin).toBe(TASK_A);
      expect(s.args).not.toContain(TASK_A);
      expect(s.env.UNRELATED_TOKEN).toBeUndefined();
    }
    expect(new Set(spawned.map((s) => s.env.HOME)).size).toBe(4);
    // before: the provider key in its environment only (the config says {env:…}); the provider got it
    expect(spawned[0]?.args).toEqual(agentArgs("before"));
    expect(spawned[0]?.env.REDPILL_API_KEY).toBe(userKey);
    expect(provider.received.every((r) => r.headers.authorization === `Bearer ${userKey}`)).toBe(true);
    expect(provider.received.every((r) => r.url === "/chat/completions?session=x")).toBe(true);
    // after: the provider key never goes to the bridge; the bridge's local token does, read by the agent from its file
    expect(spawned[2]?.args).toEqual(agentArgs("after"));
    expect(spawned[2]?.env.REDPILL_API_KEY).toBeUndefined();
    expect(bridge.received.every((r) => r.headers.authorization === `Bearer ${BRIDGE_TOKEN}`)).toBe(true);
    expect(bridge.received.every((r) => r.url === "/v1/chat/completions?session=x")).toBe(true);
    const afterConfig = JSON.parse(await readFile(join(spawned[2]?.env.XDG_CONFIG_HOME as string, "opencode", "opencode.json"), "utf8")) as Record<string, unknown>;
    expect(Object.keys(afterConfig.provider as object)).toEqual([BRAND.name]);

    // the agent's change is kept aside (new files included), the checkout is back at the commit
    const tinyDiff = await readFile(join(work, "sessions", "local__tiny", "before", "agent.diff"), "utf8");
    expect(tinyDiff).toContain("## Local setup");
    expect(tinyDiff).toContain("+++ b/NOTES.md");
    expect(await readFile(join(work, "repos", "local__tiny", "README.md"), "utf8")).toBe("# tiny\n\nA tiny library.\n");
    // what the agent made is gone, ignored files included; the fake .env is back as generated
    expect(await readFile(join(work, "sessions", FIXTURE_NAME, "before", "agent.ignored-files.txt"), "utf8")).toContain("dist/");
    for (const r of ["local__tiny", FIXTURE_NAME]) {
      await expect(access(join(work, "repos", r, "NOTES.md"))).rejects.toThrow();
      await expect(access(join(work, "repos", r, "dist"))).rejects.toThrow();
    }
    expect(await readFile(join(work, "repos", FIXTURE_NAME, ".env"), "utf8")).toBe(fixtureFiles()[".env"]);
    expect(await git(join(work, "repos", "local__tiny"), "status", "--porcelain")).toBe("");

    // OpenCode's read results (`<n>: <line>`) are recognized line by line
    const tinyAnalysis = await analyze(tiny.name, options, deps);
    expect(tinyAnalysis.filesSent).toEqual(["README.md", "src/lib.ts"]);
    expect(tinyAnalysis.distinctRepoLines).toBe(3 + 3);
    expect(tinyAnalysis.requests).toBe(2);
    const fx = await analyze(FIXTURE_NAME, options, deps);
    expect(fx.secrets.counts["real-secret"]).toBe(6);
    expect(fx.filesSent).toEqual([".env", "README.md", "src/config.ts"]);

    const out = join(work, "results.json");
    await publish({ ...options, out, scriptsUrl: "https://github.com/JeanBaptisteDurand/Agentic_Market_2026/tree/main/demo/measurement" }, deps);
    const results = ResultsSchema.parse(JSON.parse(await readFile(out, "utf8")));
    expect(results.repos.map((r) => r.name)).toEqual(["local/tiny", FIXTURE_NAME]);
    expect(results.repos[1]?.before.secretsFound).toBe(6);
    expect(results.repos[0]?.after).toMatchObject({ bytesInClearToUnverified: 0, bytesSealed: 4321, requests: 3 });
    expect(results.repos[0]?.after.bytesFromAgent).toBe(bridge.received.slice(0, 2).reduce((s, r) => s + Buffer.byteLength(r.body), 0));
    expect(results.model).toBe(`${SETTINGS.model} (before and after)`);
    expect(results.agent).toBe(`OpenCode ${SETTINGS.agent.version}`);
    expect(results.repos[0]?.before).toMatchObject({ exitCode: 0, retry: false });
    expect(results.repos[0]?.after).toMatchObject({ exitCode: 0, retry: false });
    expect(results.publishedAt).toBe("2026-12-04T12:00:00Z");

    // the site's schema (MeasurementSchema of @am/sdk) accepts the file as it is
    expect(MeasurementSchema.safeParse(JSON.parse(await readFile(out, "utf8"))).success).toBe(true);

    // no key and no secret value anywhere in the work folder's outputs but the raw recordings
    const outputs = (await allFilesText(join(work, "sessions"))).split("\n--- ").filter((f) => !f.includes("/bodies/"));
    const published = await readFile(out, "utf8");
    for (const text of [...outputs, published]) {
      expect(text).not.toContain(userKey);
      expect(text).not.toContain(BRIDGE_TOKEN);
      for (const s of fixtureSecrets()) expect(text).not.toContain(s.value);
    }
    expect(await allFilesText(work)).not.toContain(userKey);
    expect(await allFilesText(work)).not.toContain(BRIDGE_TOKEN);
    expect(logs.join("\n")).not.toContain(BRIDGE_TOKEN);
    expect(logs.join("\n")).not.toContain(userKey);
  });

  it("redoes a crashed run once only, says it in the results, and never publishes the first attempt's analysis", async () => {
    const work = await tempDir("retry");
    const provider = await fakeUpstream();
    const bridge = await fakeUpstream();
    cleanups.push(() => provider.close(), () => bridge.close());
    const bridgePort = Number(new URL(bridge.url).port);
    const spawned: AgentSpawn[] = [];
    const tokenPath = await tokenFile();
    const deps: RunnerDeps = {
      ...real,
      exec: execWithAgent(),
      spawnAgent: fakeAgent(spawned, [1, 0, 0]), // the first before run crashes
      fetch: fakeBridgeStatus(bridgePort, () => status(0, 0, 0)),
      bridgeToken: async () => BRIDGE_TOKEN,
      bridgeTokenFile: () => tokenPath,
      log: () => {},
      now: (() => {
        let t = Date.parse("2026-12-04T12:00:00.000Z");
        return () => new Date((t += 1000));
      })(),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, [SETTINGS.provider.keyEnv]: fakeKey("RETRY") },
      findGitleaks: async () => null,
    };
    const options = { work, repos: [fixtureSpec], providerUrl: provider.url, bridgePort, agentBin: AGENT_BIN, agentPlugin: await fakePlugin() };
    await prepare(options, deps);
    await expect(runBefore(FIXTURE_NAME, { ...options, retry: true }, deps)).rejects.toThrow(/there is none/);
    const first = await runBefore(FIXTURE_NAME, options, deps);
    expect(first.exitCode).toBe(1);
    await analyze(FIXTURE_NAME, options, deps); // the first attempt's analysis, left in place
    const second = await runBefore(FIXTURE_NAME, { ...options, retry: true }, deps);
    expect(second).toMatchObject({ exitCode: 0, retry: true });
    // the retry starts from a fresh home too
    expect(spawned[1]?.env.HOME).not.toBe(spawned[0]?.env.HOME);
    // a run that did not crash is never redone, and a run is redone once only
    await expect(runBefore(FIXTURE_NAME, { ...options, retry: true }, deps)).rejects.toThrow(/did not crash/);
    await runAfter(FIXTURE_NAME, options, deps);
    await expect(runAfter(FIXTURE_NAME, { ...options, retry: true }, deps)).rejects.toThrow(/did not crash/);

    const out = join(work, "results.json");
    await expect(publish({ ...options, out }, deps)).rejects.toThrow(/does not belong to the current before session/);
    await analyze(FIXTURE_NAME, options, deps);
    await publish({ ...options, out }, deps);
    const results = ResultsSchema.parse(JSON.parse(await readFile(out, "utf8")));
    expect(results.repos[0]?.before).toMatchObject({ retry: true, exitCode: 0 });
    expect(results.repos[0]?.after).toMatchObject({ retry: false, exitCode: 0 });
  });

  it("refuses to run without the key, with another agent version, and to publish with a missing run", async () => {
    const work = await tempDir("refuse");
    const base: RunnerDeps = { ...real, log: () => {}, findGitleaks: async () => null, env: {} };
    await expect(runBefore(FIXTURE_NAME, { work, repos: [fixtureSpec], agentBin: AGENT_BIN }, base)).rejects.toThrow(/never reads a \.env/);
    await prepare({ work, repos: [fixtureSpec] }, base);
    const oldAgent: RunnerDeps = { ...base, env: { REDPILL_API_KEY: "k" }, exec: execWithAgent("1.17.0") };
    await expect(runBefore(FIXTURE_NAME, { work, repos: [fixtureSpec], agentBin: AGENT_BIN }, oldAgent)).rejects.toThrow(/frozen version/);
    // without OpenCode's own plugin package (install), nothing is started
    const noPlugin: RunnerDeps = { ...base, env: { REDPILL_API_KEY: "k" }, exec: execWithAgent() };
    await expect(runBefore(FIXTURE_NAME, { work, repos: [fixtureSpec], agentBin: AGENT_BIN }, noPlugin)).rejects.toThrow(/does not hold @opencode-ai\/plugin/);
    // without install, the default binary (in the work folder) is missing: refused, nothing started
    const missing: RunnerDeps = { ...base, env: { REDPILL_API_KEY: "k" } };
    await expect(runBefore(FIXTURE_NAME, { work, repos: [fixtureSpec] }, missing)).rejects.toThrow(/run "install"/);
    await expect(publish({ work, repos: [fixtureSpec], out: join(work, "r.json") }, base)).rejects.toThrow(/a run is missing/);
  });

  it("the after run sends the bridge's local token only to a process that proves it is the bridge, and refuses without a token", async () => {
    const work = await tempDir("after-token");
    const base: RunnerDeps = { ...real, log: () => {}, findGitleaks: async () => null, env: {} };
    await prepare({ work, repos: [fixtureSpec] }, base);
    const options = { work, repos: [fixtureSpec], bridgePort: 18_999, agentBin: AGENT_BIN };
    await expect(runAfter(FIXTURE_NAME, options, { ...base, bridgeToken: async () => null })).rejects.toThrow(/local token was not found/);
    // a squatter on the port answers 200 to everything, without the proof: it never sees the token
    const seen: Array<string | null> = [];
    const squatter = (async (_input: string | URL | Request, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get("authorization"));
      return new Response(JSON.stringify(status(0, 0, 0)), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    await expect(runAfter(FIXTURE_NAME, options, { ...base, fetch: squatter, bridgeToken: async () => BRIDGE_TOKEN })).rejects.toThrow(/cannot prove it is your bridge/);
    expect(seen).toEqual([null]);
  });
});
