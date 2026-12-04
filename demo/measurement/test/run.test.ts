/**
 * The runner, end to end, offline: local git repositories, a fake agent (never the real one), a
 * fake provider and a fake bridge on 127.0.0.1. The results file is parsed with the site's
 * `MeasurementSchema` (of `@am/sdk`).
 */
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BRIDGE_NONCE_HEADER, BRIDGE_PROOF_HEADER, bridgeProof } from "@am/cli/bridge-client";
import { CLAUDE_ENV_CONNECTION_VARIABLES, claudeEnv } from "@am/cli/claude-env";
import { MeasurementSchema, type BridgeStatus } from "@am/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { fixtureFiles, fixtureSecrets } from "../src/fixture.ts";
import { FIXTURE_NAME, REPOS, SETTINGS, TASK_A, type RepoSpec } from "../src/protocol.ts";
import { ResultsSchema } from "../src/results.ts";
import {
  BRIDGE_MODEL_SLOTS,
  agentEnv,
  analyze,
  checkCleanAncestors,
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

/**
 * A fake agent: reads files of its folder and sends them (its history grows), then edits README.md,
 * adds a new file and a build folder (ignored in the fabricated repository).
 */
function fakeAgent(spawned: AgentSpawn[], exitCodes: number[] = []) {
  return async (spec: AgentSpawn) => {
    spawned.push(spec);
    const base = spec.env.ANTHROPIC_BASE_URL as string;
    const names = ["README.md", ".env", "src/lib.ts", "src/config.ts"];
    const read: string[] = [];
    for (const n of names) {
      try {
        read.push(await readFile(join(spec.cwd, n), "utf8"));
      } catch {
        // not in this repository
      }
    }
    const messages: unknown[] = [{ role: "user", content: spec.args[1] }];
    for (const text of read) {
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: text }] });
      const response = await fetch(`${base}/v1/messages?beta=true`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": spec.env.ANTHROPIC_API_KEY as string },
        body: JSON.stringify({ model: spec.args[3], messages }),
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
    const text = planLines({ work: "/tmp/w", model: "model-x" }).join("\n");
    expect(text).toContain(TASK_A);
    expect(text).toContain("dry run");
    expect(text).toContain(`Claude Code ${SETTINGS.agent.version}`);
    for (const r of REPOS) if (r.commit) expect(text).toContain(r.commit);
    expect(text).toContain("--disallowedTools Bash,WebFetch,WebSearch");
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
    await expect(spawnAgentForReal({ command: "claude", args: [], cwd: ".", env: {}, timeoutMs: 1, outputFile: "/dev/null" })).rejects.toThrow(/never runs an agent in tests/);
  });

  it("gives the agent a minimal environment: the relay, the key, a fresh config folder, nothing else", () => {
    const env = agentEnv({ shell: { PATH: "/bin", HOME: "/h", ANTHROPIC_BASE_URL: "https://x", OTHER_SECRET: "s", CLAUDE_CONFIG_DIR: "/h/.c" }, baseUrl: "http://127.0.0.1:9", configDir: "/w/c", key: "k" });
    expect(env).toEqual({
      PATH: "/bin",
      HOME: "/h",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
      ANTHROPIC_API_KEY: "k",
      CLAUDE_CONFIG_DIR: "/w/c",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    });
  });

  it("sets the after run exactly as the product's launcher (claudeEnv of @am/cli), but the address and the credentials", () => {
    for (const disableBetas of [false, true]) {
      const product = claudeEnv({}, { port: 8402, token: "t", model: "sealed-model", disableBetas });
      const ours = agentEnv({ shell: {}, baseUrl: "http://127.0.0.1:1", configDir: "/c", key: "k", bridge: { model: "sealed-model", disableBetas } });
      const connection: readonly string[] = CLAUDE_ENV_CONNECTION_VARIABLES;
      const launcherVars = Object.keys(product).filter((k) => !connection.includes(k));
      // every model slot and model switch of the launcher, with the launcher's value
      expect(launcherVars.filter((k) => k.endsWith("_MODEL")).length).toBeGreaterThanOrEqual(6);
      for (const k of launcherVars) expect(ours[k], k).toBe(product[k]);
      // and nothing else of the agent's own settings: the address (our relay), a placeholder key, the config folder, telemetry off
      const own = ["ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "DISABLE_TELEMETRY", "DISABLE_ERROR_REPORTING", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"];
      expect(Object.keys(ours).sort()).toEqual([...launcherVars, ...own].sort());
      expect(BRIDGE_MODEL_SLOTS).toEqual(launcherVars.filter((k) => k.endsWith("_MODEL")));
    }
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
    const spawned: AgentSpawn[] = [];
    const logs: string[] = [];
    let statusCalls = 0;
    const deps: RunnerDeps = {
      ...real,
      exec: (command, args, options) => (command === SETTINGS.agent.binary ? Promise.resolve({ code: 0, stdout: `${SETTINGS.agent.version} (Claude Code)\n`, stderr: "" }) : real.exec(command, args, options)),
      spawnAgent: fakeAgent(spawned),
      fetch: fakeBridgeStatus(bridgePort, () => {
        statusCalls += 1;
        // each after run: the bridge sealed what the agent sent, nothing in clear
        const n = Math.ceil(statusCalls / 2);
        return statusCalls % 2 === 1 ? status(0, 10_000 * n, 10 * n) : status(0, 10_000 * n + 4321, 10 * n + 3);
      }),
      bridgeToken: async () => BRIDGE_TOKEN,
      log: (l) => logs.push(l),
      now: () => new Date("2026-12-04T12:00:00.000Z"),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, [SETTINGS.provider.keyEnv]: userKey, UNRELATED_TOKEN: "unrelated" },
      findGitleaks: async () => null,
    };
    const options = { work, repos, model: "model-before", providerUrl: provider.url, bridgePort };

    await prepare(options, deps);
    expect(logs.some((l) => l.includes(`local/tiny: ready at ${origin.commit}`))).toBe(true);

    for (const r of repos) await runBefore(r.name, options, deps);
    // one run per repository
    await expect(runBefore(tiny.name, options, deps)).rejects.toThrow(/one run per repository/);
    for (const r of repos) await runAfter(r.name, options, deps);

    // the agent got the relay, the user's key (before) and never the user's other variables
    expect(spawned).toHaveLength(4);
    expect(spawned[0]?.env.ANTHROPIC_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(spawned[0]?.env.ANTHROPIC_API_KEY).toBe(userKey);
    expect(spawned[0]?.env.UNRELATED_TOKEN).toBeUndefined();
    expect(spawned[0]?.args).toContain(TASK_A);
    // after: the user's key never goes to the bridge; the bridge's local token does (the bridge requires it)
    expect(spawned[2]?.env.ANTHROPIC_API_KEY).toBe(BRIDGE_TOKEN);
    expect(bridge.received.every((r) => r.headers["x-api-key"] === BRIDGE_TOKEN)).toBe(true);
    expect(provider.received.every((r) => r.headers["x-api-key"] === userKey)).toBe(true);

    // the after run is set up as the product's launcher sets it: every model slot is the sealed model
    for (const slot of BRIDGE_MODEL_SLOTS) expect(spawned[2]?.env[slot]).toBe(SETTINGS.bridge.model);
    expect(spawned[2]?.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY).toBe("1");
    expect(spawned[0]?.env.ANTHROPIC_SMALL_FAST_MODEL).toBeUndefined();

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
    expect(results.model).toBe(`before: model-before; after: ${SETTINGS.bridge.model}`);
    expect(results.repos[0]?.before).toMatchObject({ exitCode: 0, retry: false });
    expect(results.repos[0]?.after).toMatchObject({ exitCode: 0, retry: false });
    expect(results.publishedAt).toBe("2026-12-04T12:00:00Z");

    // the site's schema (MeasurementSchema of @am/sdk, imported by web/src/pages/Measurement.tsx) accepts the file as it is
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
  });

  it("redoes a crashed run once only, says it in the results, and never publishes the first attempt's analysis", async () => {
    const work = await tempDir("retry");
    const provider = await fakeUpstream();
    const bridge = await fakeUpstream();
    cleanups.push(() => provider.close(), () => bridge.close());
    const bridgePort = Number(new URL(bridge.url).port);
    const spawned: AgentSpawn[] = [];
    const deps: RunnerDeps = {
      ...real,
      exec: (command, args, options) => (command === SETTINGS.agent.binary ? Promise.resolve({ code: 0, stdout: `${SETTINGS.agent.version} (Claude Code)\n`, stderr: "" }) : real.exec(command, args, options)),
      spawnAgent: fakeAgent(spawned, [1, 0, 0]), // the first before run crashes
      fetch: fakeBridgeStatus(bridgePort, () => status(0, 0, 0)),
      bridgeToken: async () => BRIDGE_TOKEN,
      log: () => {},
      now: (() => {
        let t = Date.parse("2026-12-04T12:00:00.000Z");
        return () => new Date((t += 1000));
      })(),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, [SETTINGS.provider.keyEnv]: fakeKey("RETRY") },
      findGitleaks: async () => null,
    };
    const options = { work, repos: [fixtureSpec], model: "model-before", providerUrl: provider.url, bridgePort };
    await prepare(options, deps);
    await expect(runBefore(FIXTURE_NAME, { ...options, retry: true }, deps)).rejects.toThrow(/there is none/);
    const first = await runBefore(FIXTURE_NAME, options, deps);
    expect(first.exitCode).toBe(1);
    await analyze(FIXTURE_NAME, options, deps); // the first attempt's analysis, left in place
    const second = await runBefore(FIXTURE_NAME, { ...options, retry: true }, deps);
    expect(second).toMatchObject({ exitCode: 0, retry: true });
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

  it("refuses to run without a model, without the key, with another agent version, and to publish with a missing run", async () => {
    const work = await tempDir("refuse");
    const base: RunnerDeps = { ...real, log: () => {}, findGitleaks: async () => null, env: {} };
    await expect(runBefore(FIXTURE_NAME, { work, repos: [fixtureSpec] }, base)).rejects.toThrow(/--model/);
    await expect(runBefore(FIXTURE_NAME, { work, repos: [fixtureSpec], model: "m" }, base)).rejects.toThrow(/never reads a \.env/);
    await prepare({ work, repos: [fixtureSpec] }, base);
    const oldAgent: RunnerDeps = { ...base, env: { ANTHROPIC_API_KEY: "k" }, exec: (c, a, o) => (c === "claude" ? Promise.resolve({ code: 0, stdout: "2.0.1 (Claude Code)", stderr: "" }) : real.exec(c, a, o)) };
    await expect(runBefore(FIXTURE_NAME, { work, repos: [fixtureSpec], model: "m" }, oldAgent)).rejects.toThrow(/frozen version/);
    await expect(publish({ work, repos: [fixtureSpec], out: join(work, "r.json") }, base)).rejects.toThrow(/a run is missing/);
  });

  it("the after run sends the bridge's local token only to a process that proves it is the bridge, and refuses without a token", async () => {
    const work = await tempDir("after-token");
    const base: RunnerDeps = { ...real, log: () => {}, findGitleaks: async () => null, env: {} };
    await prepare({ work, repos: [fixtureSpec] }, base);
    const options = { work, repos: [fixtureSpec], bridgePort: 18_999 };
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
