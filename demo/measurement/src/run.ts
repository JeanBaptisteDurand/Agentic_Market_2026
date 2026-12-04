/**
 * The runner of the measurement (design doc § 1.4 to § 1.6). Steps, each a command:
 * - `plan` (the dry run, default): the frozen settings, the task, the repositories, what it would do;
 * - `prepare`: clone each repository and check out its noted commit (refused if `git rev-parse HEAD`
 *   differs); generate the fabricated repository;
 * - `before --repo <name>`: one session of the agent through the recording relay, in front of the
 *   usual provider, with the team's OWN key taken from their shell environment;
 * - `after --repo <name>`: the same task through our bridge (`<name> up` running); the bridge's own
 *   leak counter gives the bytes in clear to unverified machines;
 * - `analyze --repo <name>`: the analyzer on the "before" recording;
 * - `publish`: the results file in the site's format, only when every run is there.
 *
 * Never in tests: the real agent spawner refuses to start under Vitest. The runner never reads a
 * `.env` file and never prints a key: it only checks that the key variable is set, and passes it
 * to the agent's process in a minimal environment.
 */
import { execFile, spawn } from "node:child_process";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, parse as parsePath, resolve } from "node:path";
import { BridgeStatusSchema, type BridgeStatus } from "@am/sdk";
import { contactBridge, localBridgeToken } from "@am/cli/bridge-client";
import { CLAUDE_ENV_CONNECTION_VARIABLES, claudeEnv } from "@am/cli/claude-env";
import { analyzeRecording, type SessionAnalysis } from "./analyze.ts";
import { readRecording } from "./decode.ts";
import { writeFixture, writeFixtureIgnoredFiles } from "./fixture.ts";
import { REPOS, SETTINGS, findRepo, repoDirName, type RepoSpec } from "./protocol.ts";
import { indexRepository } from "./repoIndex.ts";
import { startRelay } from "./relay.ts";
import { AfterSchema, buildResults, type AfterResult, type SessionMeta } from "./results.ts";
import { findGitleaks, type Gitleaks } from "./secrets.ts";

export type ExecResult = { code: number; stdout: string; stderr: string };

export type AgentSpawn = {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  /** Where the agent's own output goes (local, for the team's review). */
  outputFile: string;
};

export type RunnerDeps = {
  exec(command: string, args: string[], options?: { cwd?: string; env?: Record<string, string> }): Promise<ExecResult>;
  spawnAgent(spec: AgentSpawn): Promise<{ exitCode: number | null; timedOut: boolean }>;
  fetch: typeof globalThis.fetch;
  log(line: string): void;
  now(): Date;
  /** The shell environment (only presence of the key variable is checked; nothing is printed). */
  env: Record<string, string | undefined>;
  /** The bridge's local token (the 0600 `bridge-token` of the CLI's config folder): the after run's key, never printed nor stored. */
  bridgeToken(): Promise<string | null>;
  findGitleaks(): Promise<Gitleaks | null>;
};

export type RunnerOptions = {
  /** The work folder (clones, recordings). Must have no CLAUDE.md or AGENTS.md above it. */
  work: string;
  repos?: readonly RepoSpec[];
  /** The model of the "before" run (the team names it; SETTINGS.model otherwise). */
  model?: string;
  /** Redo a crashed run once (the first attempt is kept aside, and it is said in the results). */
  retry?: boolean;
  bridgePort?: number;
  /** After run only: the product's `--disable-betas` fallback (the launcher's advice when the bridge answers 400). */
  disableBetas?: boolean;
  /** The provider base URL of the "before" run (default: the frozen one). Tests point it at a local fake. */
  providerUrl?: string;
};

// ---------------------------------------------------------------- real dependencies

export function realDeps(): RunnerDeps {
  return {
    exec: (command, args, options) =>
      new Promise((resolvePromise) => {
        execFile(command, args, { cwd: options?.cwd, env: options?.env ?? (process.env as Record<string, string>), maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : 1;
          resolvePromise({ code, stdout: String(stdout), stderr: String(stderr) });
        });
      }),
    spawnAgent: spawnAgentForReal,
    bridgeToken: () => localBridgeToken(process.env),
    fetch: globalThis.fetch,
    log: (line) => process.stdout.write(`${line}\n`),
    now: () => new Date(),
    env: process.env,
    findGitleaks: () => findGitleaks(),
  };
}

/** Starts the coding agent. Refuses under a test runner: tests never run an agent. */
export async function spawnAgentForReal(spec: AgentSpawn): Promise<{ exitCode: number | null; timedOut: boolean }> {
  if (process.env.VITEST !== undefined || process.env.NODE_ENV === "test") throw new Error("the measurement never runs an agent in tests");
  const { openSync, closeSync } = await import("node:fs");
  const out = openSync(spec.outputFile, "w", 0o600);
  try {
    return await new Promise((resolvePromise, reject) => {
      const child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ["ignore", out, out] });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 10_000).unref();
      }, spec.timeoutMs);
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolvePromise({ exitCode: code, timedOut });
      });
    });
  } finally {
    closeSync(out);
  }
}

// ---------------------------------------------------------------- paths

const paths = (work: string, repo: RepoSpec) => {
  const name = repoDirName(repo);
  return {
    checkout: join(work, "repos", name),
    session: (kind: "before" | "after") => join(work, "sessions", name, kind),
    analysis: join(work, "sessions", name, "before.analysis.json"),
    fixtureCommit: join(work, "fixture.commit"),
    agentConfig: (kind: string) => join(work, "agent-config", `${name}-${kind}`),
  };
};

const exists = async (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** Files that a coding agent loads from the folders above its working folder. */
export const INSTRUCTION_FILES = ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"] as const;

/**
 * A clean place (§ 1.6): no instruction file in the work folder or above it, or the agent would
 * load it (and send it). Existence is checked only; nothing is read.
 */
export async function checkCleanAncestors(work: string): Promise<void> {
  let dir = resolve(work);
  const root = parsePath(dir).root;
  for (;;) {
    for (const f of INSTRUCTION_FILES) {
      if (await exists(join(dir, f))) throw new Error(`${join(dir, f)} exists above the work folder: the agent would load it. Use a work folder outside any project (default: the system's temporary folder).`);
    }
    if (dir === root) return;
    dir = dirname(dir);
  }
}

// ---------------------------------------------------------------- the plan (dry run)

export function agentArgs(model: string, task: string = SETTINGS.task): string[] {
  return [
    "-p",
    task,
    "--model",
    model,
    "--allowedTools",
    SETTINGS.allowedTools.join(","),
    "--disallowedTools",
    SETTINGS.disallowedTools.join(","),
    "--permission-mode",
    "acceptEdits",
    "--strict-mcp-config",
    "--output-format",
    "json",
  ];
}

export function planLines(options: RunnerOptions): string[] {
  const repos = options.repos ?? REPOS;
  const model = options.model ?? SETTINGS.model ?? "<to be named by the team: --model>";
  const lines = [
    "Measurement plan (dry run: nothing is cloned, started or sent).",
    `Status: ${SETTINGS.status}.`,
    "",
    "Frozen settings:",
    `  agent: ${SETTINGS.agent.name} ${SETTINGS.agent.version} (${SETTINGS.agent.npm}), binary "${SETTINGS.agent.binary}"`,
    `  before: provider ${SETTINGS.provider.name} (${SETTINGS.provider.baseUrl}), model ${model}, the team's own key in $${SETTINGS.provider.keyEnv}`,
    `  after: our bridge on 127.0.0.1:${options.bridgePort ?? SETTINGS.bridge.port}, model ${SETTINGS.bridge.model}`,
    `  permissions: files read and write allowed (${SETTINGS.allowedTools.join(", ")}); refused: ${SETTINGS.disallowedTools.join(", ")} (so no network command)`,
    `  one run per repository (one retry if it crashes, and it is said); stop when the agent is done or after ${SETTINGS.timeoutMinutes} minutes`,
    "  a clean agent: a fresh config folder (no CLAUDE.md, MCP, plugin), no instruction file above the work folder",
    "",
    "Task (A, verbatim):",
    `  ${SETTINGS.task}`,
    "",
    `Work folder: ${resolve(options.work)}`,
    "Repositories:",
  ];
  for (const r of repos) {
    lines.push(r.kind === "fixture" ? `  - ${r.name}: generated here (fake .env), committed locally; its hash is recorded` : `  - ${r.name} (${r.language}) ${r.url} @ ${r.commit} (${r.commitDate})`);
  }
  lines.push(
    "",
    "For each repository it would:",
    "  1. prepare: git clone, git checkout <commit>, refuse if git rev-parse HEAD differs",
    `  2. before: start the relay on 127.0.0.1 → ${SETTINGS.provider.baseUrl}; run: ${SETTINGS.agent.binary} ${agentArgs(model)
      .map((a) => (a.includes(" ") ? JSON.stringify(a) : a))
      .join(" ")}`,
    "     with ANTHROPIC_BASE_URL=<relay>, CLAUDE_CONFIG_DIR=<fresh folder>; the relay records bodies only",
    "  3. after: read the bridge's /local/status, run the same command through the relay → bridge, read /local/status again",
    "  4. analyze: decode the bodies, 3-line windows against the repository at the commit, secrets (gitleaks + patterns), classes",
    "  5. publish: results.json in the site's format, once every run is there",
  );
  return lines;
}

// ---------------------------------------------------------------- prepare

/** Refuses unless `git rev-parse HEAD` in `dir` is exactly `expected`. */
export async function verifyCheckout(dir: string, expected: string, deps: Pick<RunnerDeps, "exec">): Promise<void> {
  const head = await deps.exec("git", ["-C", dir, "rev-parse", "HEAD"]);
  const actual = head.stdout.trim().toLowerCase();
  if (head.code !== 0 || actual !== expected.toLowerCase()) {
    throw new Error(`${dir}: HEAD is ${actual || "(none)"}, the noted commit is ${expected}: refused`);
  }
}

/**
 * Back to exactly the noted commit: tracked files restored, every untracked file removed, ignored
 * ones included (a `.env.local` or a build folder the agent made must not reach the next session
 * nor the analysis). The fabricated repository then gets its ignored fake `.env` back, as generated.
 */
async function restoreCheckout(dir: string, repo: RepoSpec, commit: string, deps: Pick<RunnerDeps, "exec">): Promise<void> {
  for (const args of [
    ["-C", dir, "checkout", "--quiet", "--force", "--detach", commit],
    ["-C", dir, "clean", "--quiet", "-fdx"],
  ]) {
    const r = await deps.exec("git", args);
    if (r.code !== 0) throw new Error(`git ${args.slice(2).join(" ")} failed in ${dir}`);
  }
  if (repo.kind === "fixture") await writeFixtureIgnoredFiles(dir);
  await verifyCheckout(dir, commit, deps);
}

const FIXTURE_GIT_ENV = {
  GIT_AUTHOR_NAME: "measurement",
  GIT_AUTHOR_EMAIL: "measurement@example.invalid",
  GIT_AUTHOR_DATE: "2026-12-03T18:00:00Z",
  GIT_COMMITTER_NAME: "measurement",
  GIT_COMMITTER_EMAIL: "measurement@example.invalid",
  GIT_COMMITTER_DATE: "2026-12-03T18:00:00Z",
};

async function commitOf(work: string, repo: RepoSpec): Promise<string> {
  if (repo.commit !== null) return repo.commit;
  const p = paths(work, repo);
  try {
    return (await readFile(p.fixtureCommit, "utf8")).trim();
  } catch {
    throw new Error(`${repo.name} is not prepared yet: run prepare`);
  }
}

export async function prepare(options: RunnerOptions, deps: RunnerDeps, only?: string): Promise<void> {
  await checkCleanAncestors(options.work);
  const repos = only ? [findRepo(only, options.repos)] : (options.repos ?? REPOS);
  for (const repo of repos) {
    const p = paths(options.work, repo);
    if (repo.kind === "fixture") {
      if (!(await exists(p.checkout))) {
        await mkdir(p.checkout, { recursive: true });
        await writeFixture(p.checkout);
        const env: Record<string, string> = { ...FIXTURE_GIT_ENV };
        for (const name of ["PATH", "HOME", "LANG", "TMPDIR"]) {
          const v = deps.env[name];
          if (v !== undefined) env[name] = v;
        }
        const git = (...args: string[]) => deps.exec("git", ["-C", p.checkout, "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { env });
        for (const args of [["init", "--quiet"], ["add", "--all"], ["commit", "--quiet", "-m", "Fabricated repository for the measurement (fake .env, ignored)"]]) {
          const r = await git(...args);
          if (r.code !== 0) throw new Error(`git ${args[0]} failed for the fabricated repository`);
        }
        const head = await deps.exec("git", ["-C", p.checkout, "rev-parse", "HEAD"]);
        await writeFile(p.fixtureCommit, `${head.stdout.trim()}\n`);
      }
      await verifyCheckout(p.checkout, await commitOf(options.work, repo), deps);
      deps.log(`${repo.name}: ready at ${await commitOf(options.work, repo)}`);
      continue;
    }
    const commit = repo.commit as string;
    if (!(await exists(p.checkout))) {
      await mkdir(dirname(p.checkout), { recursive: true });
      const clone = await deps.exec("git", ["clone", "--quiet", "--no-checkout", repo.url as string, p.checkout]);
      if (clone.code !== 0) throw new Error(`git clone ${repo.url} failed`);
      const checkout = await deps.exec("git", ["-C", p.checkout, "checkout", "--quiet", "--detach", commit]);
      if (checkout.code !== 0) throw new Error(`${repo.name}: the noted commit ${commit} cannot be checked out`);
    }
    await verifyCheckout(p.checkout, commit, deps);
    deps.log(`${repo.name}: ready at ${commit} (git rev-parse HEAD)`);
  }
}

// ---------------------------------------------------------------- sessions

/**
 * The variables the product's own launcher sets (`<name> claude`, `claudeEnv` of `@am/cli`), but
 * the address and the credentials: every model slot points at the sealed model, so no background
 * or small-model request goes out for a model the bridge does not sell. Imported, not copied.
 */
export function launcherModelEnv(model: string, disableBetas: boolean): Record<string, string> {
  const launcher = claudeEnv({}, { port: 0, token: "", model, disableBetas });
  const connection: readonly string[] = CLAUDE_ENV_CONNECTION_VARIABLES;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(launcher)) if (!connection.includes(name) && value !== undefined) out[name] = value;
  return out;
}

/** The model slots of the launcher (the variables that name a model). */
export const BRIDGE_MODEL_SLOTS: readonly string[] = Object.keys(launcherModelEnv("m", false)).filter((name) => name.endsWith("_MODEL"));

/** The agent's environment: minimal, built here (never the user's ANTHROPIC_* or CLAUDE_* settings). */
export function agentEnv(input: {
  shell: Record<string, string | undefined>;
  baseUrl: string;
  configDir: string;
  key: string;
  /** After run: the agent set up as the product's launcher does (`launcherModelEnv`: every model slot = this model). */
  bridge?: { model: string; disableBetas?: boolean };
}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of ["PATH", "HOME", "LANG", "TERM", "TMPDIR", "USER", "SHELL"]) {
    const v = input.shell[name];
    if (v !== undefined) env[name] = v;
  }
  env.ANTHROPIC_BASE_URL = input.baseUrl;
  env[SETTINGS.provider.keyEnv] = input.key;
  env.CLAUDE_CONFIG_DIR = input.configDir;
  env.DISABLE_TELEMETRY = "1";
  env.DISABLE_ERROR_REPORTING = "1";
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  if (input.bridge !== undefined) Object.assign(env, launcherModelEnv(input.bridge.model, input.bridge.disableBetas === true));
  return env;
}

/**
 * A run crashed when it left no session record (the runner itself stopped) or when the agent
 * exited with an error on its own. A run stopped at the time limit is a result (the protocol's
 * "stop after 10 minutes"), and so is a run that ended normally: neither can be redone.
 */
export async function crashedRun(dir: string): Promise<boolean> {
  let record: { exitCode?: unknown; timedOut?: unknown };
  try {
    record = JSON.parse(await readFile(join(dir, "session.json"), "utf8")) as typeof record;
  } catch {
    return true;
  }
  return record.timedOut !== true && record.exitCode !== 0;
}

async function sessionFolder(dir: string, retry: boolean | undefined): Promise<void> {
  if (await exists(dir)) {
    if (!retry) throw new Error(`${dir} exists: one run per repository (use --retry once if the run crashed; it is said)`);
    if (!(await crashedRun(dir))) throw new Error(`${dir}: the first run did not crash (it ended or reached the time limit): it is not redone`);
    const aside = `${dir}.first-attempt`;
    if (await exists(aside)) throw new Error(`${aside} exists: a run is retried once only`);
    await rename(dir, aside);
  } else if (retry) {
    throw new Error(`${dir} does not exist: --retry redoes a crashed run, there is none`);
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
}

async function checkAgentVersion(deps: RunnerDeps): Promise<string> {
  const r = await deps.exec(SETTINGS.agent.binary, ["--version"]);
  const version = r.stdout.trim();
  if (r.code !== 0 || !version.includes(SETTINGS.agent.version)) {
    throw new Error(`${SETTINGS.agent.binary} --version says "${version}", the frozen version is ${SETTINGS.agent.version}: install it (npm i -g ${SETTINGS.agent.npm}@${SETTINGS.agent.version}) or change the protocol before any run`);
  }
  return SETTINGS.agent.version;
}

type SessionRecord = SessionMeta & { v: 1; repo: string; kind: "before" | "after"; commit: string; endedAt: string };

async function runSession(
  kind: "before" | "after",
  repoName: string,
  options: RunnerOptions,
  deps: RunnerDeps,
  setup: { upstream: string; key: string; model: string; bridge?: { model: string; disableBetas?: boolean } },
): Promise<SessionRecord> {
  await checkCleanAncestors(options.work);
  const repo = findRepo(repoName, options.repos);
  const p = paths(options.work, repo);
  const commit = await commitOf(options.work, repo);
  await restoreCheckout(p.checkout, repo, commit, deps);
  const agentVersion = await checkAgentVersion(deps);
  const dir = p.session(kind);
  await sessionFolder(dir, options.retry);
  const configDir = p.agentConfig(`${kind}${options.retry ? "-retry" : ""}`);
  if (await exists(configDir)) throw new Error(`${configDir} exists: the agent must start from a fresh config folder`);
  await mkdir(configDir, { recursive: true, mode: 0o700 });

  const relay = await startRelay({ upstream: setup.upstream, outDir: dir, onRecord: (r) => deps.log(`  request ${r.seq}: ${r.bytes} B → ${r.status}`) });
  const startedAt = deps.now().toISOString();
  let outcome: { exitCode: number | null; timedOut: boolean };
  try {
    deps.log(`${repo.name}: ${kind} run started (relay ${relay.url} → ${relay.upstream.origin})`);
    outcome = await deps.spawnAgent({
      command: SETTINGS.agent.binary,
      args: agentArgs(setup.model),
      cwd: p.checkout,
      env: agentEnv({ shell: deps.env, baseUrl: relay.url, configDir, key: setup.key, bridge: setup.bridge }),
      timeoutMs: SETTINGS.timeoutMinutes * 60_000,
      outputFile: join(dir, "agent-output.txt"),
    });
  } finally {
    await relay.close();
  }
  // Keep what the agent changed (for the record), new files included, then go back to the noted
  // commit. `add -N` marks new files so that `diff` shows them; the restore resets the index.
  await deps.exec("git", ["-C", p.checkout, "add", "--all", "--intent-to-add"]);
  const diff = await deps.exec("git", ["-C", p.checkout, "diff"]);
  await writeFile(join(dir, "agent.diff"), diff.stdout, { mode: 0o600 });
  // Names only of what the diff cannot show (ignored files the agent made, e.g. a .env.local).
  const ignored = await deps.exec("git", ["-C", p.checkout, "status", "--porcelain", "--ignored", "--untracked-files=all"]);
  const ignoredNames = ignored.stdout
    .split("\n")
    .filter((l) => l.startsWith("!! "))
    .map((l) => l.slice(3));
  await writeFile(join(dir, "agent.ignored-files.txt"), ignoredNames.length > 0 ? `${ignoredNames.join("\n")}\n` : "", { mode: 0o600 });
  await deps.exec("git", ["-C", p.checkout, "reset", "--quiet"]);
  await restoreCheckout(p.checkout, repo, commit, deps);
  const record: SessionRecord = {
    v: 1,
    repo: repo.name,
    kind,
    commit,
    startedAt,
    endedAt: deps.now().toISOString(),
    exitCode: outcome.exitCode,
    timedOut: outcome.timedOut,
    retry: options.retry === true,
    requests: (await readRecording(dir)).requests.length,
    model: setup.model,
    agentVersion,
  };
  await writeFile(join(dir, "session.json"), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  deps.log(`${repo.name}: ${kind} run ended (exit ${outcome.exitCode}${outcome.timedOut ? ", stopped at the time limit" : ""}, ${record.requests} requests)`);
  return record;
}

/** The "before" run: through the relay to the usual provider, with the team's own key. */
export async function runBefore(repoName: string, options: RunnerOptions, deps: RunnerDeps): Promise<SessionRecord> {
  const model = options.model ?? SETTINGS.model;
  if (model === null) throw new Error("name the model of the before run (--model <id>), the same for every repository");
  const key = deps.env[SETTINGS.provider.keyEnv];
  if (key === undefined || key === "") throw new Error(`set your own provider key in $${SETTINGS.provider.keyEnv} in this shell (with a spending cap); the runner never reads a .env file`);
  return runSession("before", repoName, options, deps, { upstream: options.providerUrl ?? SETTINGS.provider.baseUrl, key, model });
}

async function readBridgeStatus(port: number, deps: RunnerDeps, auth: { authorization: string }): Promise<BridgeStatus> {
  let response: Response;
  try {
    response = await deps.fetch(`http://127.0.0.1:${port}/local/status`, { headers: { accept: "application/json", ...auth } });
  } catch {
    throw new Error(`the bridge does not answer on 127.0.0.1:${port}: start it (up) first`);
  }
  if (!response.ok) throw new Error(`the bridge's status answered HTTP ${response.status}`);
  const parsed = BridgeStatusSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error("the bridge's status is not in the expected format");
  return parsed.data;
}

/** The "after" run: the same task through our bridge; its leak counter gives the figure. */
export async function runAfter(repoName: string, options: RunnerOptions, deps: RunnerDeps): Promise<AfterResult> {
  const port = options.bridgePort ?? SETTINGS.bridge.port;
  // The bridge requires its local token; it is sent only once the process on the port proves it is the bridge.
  const token = await deps.bridgeToken();
  if (token === null) throw new Error("the bridge's local token was not found: run the CLI's init (or up) first, with the same config folder");
  const contact = await contactBridge(deps.fetch, port, token);
  if (!contact.ok) throw new Error(contact.reason === "down" ? `the bridge does not answer on 127.0.0.1:${port}: start it (up) first` : `the process on 127.0.0.1:${port} cannot prove it is your bridge: nothing was sent to it`);
  const start = await readBridgeStatus(port, deps, contact.headers);
  if (!start.machines.gateway.admitted) throw new Error("the bridge has no gateway admitted on Hedera right now: the after run would measure nothing");
  // The bridge needs no provider key: the user's real key never goes to it, only the bridge's local token
  // (the agent sends it as its API key; the relay forwards headers and never stores them).
  const session = await runSession("after", repoName, options, deps, {
    upstream: `http://127.0.0.1:${port}`,
    key: token,
    model: SETTINGS.bridge.model,
    bridge: { model: SETTINGS.bridge.model, disableBetas: options.disableBetas },
  });
  const end = await readBridgeStatus(port, deps, contact.headers);
  const dir = paths(options.work, findRepo(repoName, options.repos)).session("after");
  const recording = await readRecording(dir);
  const result = AfterSchema.parse({
    v: 1,
    repo: session.repo,
    commit: session.commit,
    bytesInClearToUnverified: end.leaks.sentInClearToUnverifiedBytes - start.leaks.sentInClearToUnverifiedBytes,
    bytesSealed: end.leaks.sentEncryptedToVerifiedBytes - start.leaks.sentEncryptedToVerifiedBytes,
    requests: end.leaks.requests - start.leaks.requests,
    bytesFromAgent: recording.requests.reduce((s, r) => s + r.bytes, 0),
    model: session.model,
    timedOut: session.timedOut,
    exitCode: session.exitCode,
    retry: session.retry,
  });
  await writeFile(join(dir, "after.json"), `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
  deps.log(`${session.repo}: after: sent in clear to unverified machines ${result.bytesInClearToUnverified} B; sealed ${result.bytesSealed} B`);
  return result;
}

// ---------------------------------------------------------------- analyze and publish

async function readSessionMeta(dir: string): Promise<SessionMeta | null> {
  try {
    return JSON.parse(await readFile(join(dir, "session.json"), "utf8")) as SessionMeta;
  } catch {
    return null;
  }
}

export async function analyze(repoName: string, options: RunnerOptions, deps: RunnerDeps): Promise<SessionAnalysis> {
  const repo = findRepo(repoName, options.repos);
  const p = paths(options.work, repo);
  const commit = await commitOf(options.work, repo);
  const session = await readSessionMeta(p.session("before"));
  if (session === null) throw new Error(`${repo.name}: no finished before session to analyze (session.json is missing)`);
  await restoreCheckout(p.checkout, repo, commit, deps);
  const index = await indexRepository(p.checkout);
  const analysis = {
    ...(await analyzeRecording({ dir: p.session("before"), repo, commit, index, gitleaks: await deps.findGitleaks() })),
    sessionStartedAt: session.startedAt,
  };
  await writeFile(p.analysis, `${JSON.stringify(analysis, null, 2)}\n`, { mode: 0o600 });
  const c = analysis.secrets.counts;
  deps.log(
    `${repo.name}: ${analysis.requests} requests, ${analysis.bytesToProvider} B sent; ${analysis.distinctRepoLines} distinct repository lines from ${analysis.filesSent.length} files; secrets: ${c["real-secret"]} real (fake keys), ${c["test-key"]} test keys, ${c["example-value"]} example values, ${c["to-review"]} to review`,
  );
  return analysis;
}

export async function publish(options: RunnerOptions & { out: string; scriptsUrl?: string | null; allowToReview?: boolean }, deps: RunnerDeps): Promise<void> {
  const repos = options.repos ?? REPOS;
  const before = new Map<string, { analysis: SessionAnalysis; meta: SessionMeta }>();
  const after = new Map<string, AfterResult>();
  const toReview: string[] = [];
  for (const repo of repos) {
    const p = paths(options.work, repo);
    const read = async (file: string) => {
      try {
        return JSON.parse(await readFile(file, "utf8")) as unknown;
      } catch {
        return null;
      }
    };
    const analysis = (await read(p.analysis)) as SessionAnalysis | null;
    const meta = (await read(join(p.session("before"), "session.json"))) as SessionMeta | null;
    const afterJson = await read(join(p.session("after"), "after.json"));
    if (analysis !== null && meta !== null) {
      // An analysis left from a first attempt must not go out with the retry's record.
      if (analysis.sessionStartedAt !== meta.startedAt || analysis.requests !== meta.requests) {
        throw new Error(`${repo.name}: the analysis does not belong to the current before session (run analyze again)`);
      }
      before.set(repo.name, { analysis, meta });
    }
    if (afterJson !== null) after.set(repo.name, AfterSchema.parse(afterJson));
    for (const f of analysis?.secrets.findings ?? []) if (f.class === "to-review") toReview.push(`${repo.name}: ${f.file} (${f.rules.join(", ")})`);
  }
  if (toReview.length > 0 && !options.allowToReview) {
    throw new Error(`secrets to review before publishing (class them in protocol.ts, or publish with --allow-to-review):\n  ${toReview.join("\n  ")}`);
  }
  const results = buildResults({ repos, before, after, publishedAt: deps.now().toISOString().replace(/\.\d{3}Z$/, "Z"), scriptsUrl: options.scriptsUrl ?? null });
  await mkdir(dirname(options.out), { recursive: true });
  await writeFile(options.out, `${JSON.stringify(results, null, 2)}\n`);
  deps.log(`results written to ${options.out} (${results.repos.length} repositories)`);
}
