/**
 * The runner of the measurement (design doc § 1.4 to § 1.6). Steps, each a command:
 * - `plan` (the dry run, default): the frozen settings, the task, the repositories, what it would do;
 * - `install`: the pinned OpenCode (`opencode-ai@<version>`) into the work folder, never globally;
 * - `prepare`: clone each repository and check out its noted commit (refused if `git rev-parse HEAD`
 *   differs); generate the fabricated repository;
 * - `before --repo <name>`: one OpenCode session through the recording relay, in front of the
 *   usual provider (RedPill's API), with the team's key taken from the shell environment;
 * - `after --repo <name>`: the same session through our bridge (`<name> up` running), OpenCode set
 *   up as the product's launcher sets it; the bridge's own leak counter gives the bytes in clear to
 *   unverified machines;
 * - `analyze --repo <name>`: the analyzer on the "before" recording;
 * - `publish`: the results file in the site's format, only when every run is there.
 *
 * Each session gets a fresh home (config, data, cache and state folders), an OpenCode config with
 * the provider entry and the permissions only (no MCP server, no instructions of ours), and the task
 * on its standard input, verbatim. Never in tests: the real agent spawner refuses to start under
 * Vitest. The runner never reads a `.env` file and never prints a key: it only checks that the key
 * variable is set, and passes it to the agent's process in a minimal environment; the bridge's
 * token reaches OpenCode by reference to its 0600 file, as the product's launcher does.
 */
import { execFile, spawn } from "node:child_process";
import { access, cp, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, parse as parsePath, resolve } from "node:path";
import { BRAND, BridgeStatusSchema, type BridgeStatus } from "@am/sdk";
import { contactBridge, localBridgeToken } from "@am/cli/bridge-client";
// The product's own OpenCode launcher and config entries, imported (never copied) so that the after run
// is set up exactly as `<name> opencode` sets it. `@am/cli` does not export them by name yet: by path.
import { FILES, resolveConfigDir } from "../../../packages/cli/src/config.ts";
import { OPENCODE_QUIET_ENV, openCodeArgs } from "../../../packages/cli/src/commands/opencode.ts";
import { providerEntry, tokenFileReference } from "../../../packages/cli/src/init/opencode.ts";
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
  /** Written to the agent's standard input, then closed: the task, verbatim. */
  stdin: string;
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
  /** The bridge's local token (the 0600 `bridge-token` of the CLI's config folder): checked against the bridge's proof, never printed nor stored. */
  bridgeToken(): Promise<string | null>;
  /** The path of that file: OpenCode's config references it (`{file:…}`), as the product's launcher writes it. */
  bridgeTokenFile(): string;
  findGitleaks(): Promise<Gitleaks | null>;
};

export type RunnerOptions = {
  /** The work folder (clones, recordings, the pinned OpenCode). Must have no CLAUDE.md or AGENTS.md above it. */
  work: string;
  repos?: readonly RepoSpec[];
  /** Redo a crashed run once (the first attempt is kept aside, and it is said in the results). */
  retry?: boolean;
  bridgePort?: number;
  /** The provider base URL of the "before" run (default: the frozen one). Tests point it at a local fake. */
  providerUrl?: string;
  /** The OpenCode binary (default: the one `install` put in the work folder). Tests pass a fake. */
  agentBin?: string;
  /** OpenCode's own plugin package, installed once (default: the one `install` put in the work folder). Tests pass a fake. */
  agentPlugin?: string;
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
    bridgeTokenFile: () => join(resolveConfigDir(process.env), FILES.bridgeToken),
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
      const child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ["pipe", out, out] });
      child.stdin?.on("error", () => {}); // an agent that exits before reading is reported by its exit code
      child.stdin?.end(spec.stdin);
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
    /** The agent's fresh home for one session (its config, data, cache and state folders). */
    agentHome: (kind: string) => join(work, "agent-home", `${name}-${kind}`),
  };
};

/** Where `install` puts the pinned OpenCode (in the work folder, never globally). */
export const agentInstallDir = (work: string): string => join(work, "tools", "opencode");

/** The OpenCode binary of a run: the one given, or the one `install` put in the work folder. */
export const agentBinary = (options: Pick<RunnerOptions, "work" | "agentBin">): string =>
  options.agentBin ?? join(agentInstallDir(options.work), "node_modules", ".bin", SETTINGS.agent.binary);

/**
 * OpenCode's own plugin package (`@opencode-ai/plugin` of its version), installed once by `install`
 * and copied into each fresh config folder before OpenCode starts. OpenCode 1.18.35 installs it by
 * itself into every config folder it reads, in the background, and the session waits for that
 * install: in a fresh folder it took about 6 minutes for one session alone and 8 or more with three
 * at once here (December 6, 2026; a probe with a fake provider, alone, went on after about 6 minutes
 * without the package, and ended in 34 s with it; of three first attempts run at once, one went on
 * after 8 minutes, two had not after 8). Those first "before" attempts were stopped by hand during
 * that wait, before their time limit, and redone (docs/measurement.md § 0). The package is OpenCode's
 * own code, the same files it would put there: no config, no instruction, no tool of ours.
 */
export const PLUGIN_PACKAGE = "@opencode-ai/plugin";
export const agentPluginDir = (options: Pick<RunnerOptions, "work" | "agentPlugin">): string => options.agentPlugin ?? join(options.work, "tools", "opencode-plugin");

/** Refuses unless the plugin package folder holds OpenCode's own plugin package, of its frozen version. */
async function checkAgentPlugin(dir: string): Promise<void> {
  let version: unknown;
  try {
    version = (JSON.parse(await readFile(join(dir, "node_modules", ...PLUGIN_PACKAGE.split("/"), "package.json"), "utf8")) as { version?: unknown }).version;
  } catch {
    version = null;
  }
  if (version !== SETTINGS.agent.version) throw new Error(`${dir} does not hold ${PLUGIN_PACKAGE}@${SETTINGS.agent.version}: run "install"`);
}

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

/**
 * OpenCode's arguments for one session: `run`, JSON events, the model of the session's provider
 * (`-m <provider>/<model>`, as the product's launcher passes it on OpenCode 1.x). No message
 * argument: the task goes on the standard input, verbatim (`opencode run` wraps a message argument
 * that contains spaces in quotes, and escapes its quotes).
 */
export function agentArgs(kind: "before" | "after"): string[] {
  if (kind === "after") return openCodeArgs(["run", "--format", "json"], SETTINGS.bridge.model, "1.x");
  return ["run", "--format", "json", "-m", `${SETTINGS.provider.id}/${SETTINGS.model}`];
}

const permissionText = (): string => {
  const entries = Object.entries(SETTINGS.permission);
  const allowed = entries.filter(([, v]) => v === "allow").map(([k]) => k);
  const denied = entries.filter(([, v]) => v === "deny").map(([k]) => k);
  return `allowed: ${allowed.join(", ")}; denied: ${denied.join(", ")}`;
};

export function planLines(options: RunnerOptions): string[] {
  const repos = options.repos ?? REPOS;
  const lines = [
    "Measurement plan (dry run: nothing is cloned, started or sent).",
    `Status: ${SETTINGS.status}.`,
    "",
    "Frozen settings:",
    `  agent: ${SETTINGS.agent.name} ${SETTINGS.agent.version} (${SETTINGS.agent.npm}), installed in the work folder by "install" (${agentBinary(options)})`,
    `  model, before and after: ${SETTINGS.model}`,
    `  before: provider ${SETTINGS.provider.name} (${SETTINGS.provider.baseUrl}) through the recording relay, the team's key in $${SETTINGS.provider.keyEnv}`,
    `  after: our bridge on 127.0.0.1:${options.bridgePort ?? SETTINGS.bridge.port}, OpenCode set up as the product's launcher sets it (provider "${BRAND.name}", model ${BRAND.name}/${SETTINGS.bridge.model}, its quiet switches)`,
    `  permissions (OpenCode's permission config): ${permissionText()}`,
    `  one run per repository (one retry if it crashes, and it is said); stop when the agent is done or after ${SETTINGS.timeoutMinutes} minutes`,
    "  a clean agent: a fresh home per run (config, data, cache, state), no MCP server, no instructions of ours, no instruction file above the work folder",
    "",
    "Task (A, verbatim, on the agent's standard input):",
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
    `  2. before: start the relay on 127.0.0.1 → ${SETTINGS.provider.baseUrl} (paths ${SETTINGS.relayPaths.join(", ")}); run: ${SETTINGS.agent.binary} ${agentArgs("before").join(" ")} < task`,
    "     with a fresh HOME and XDG folders, OpenCode's config: the provider (base URL = the relay, key = {env:" + SETTINGS.provider.keyEnv + "}) and the permissions; the relay records bodies only",
    `  3. after: read the bridge's /local/status, run ${SETTINGS.agent.binary} ${agentArgs("after").join(" ")} < task through the relay → bridge, read /local/status again`,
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

/**
 * The pinned OpenCode into the work folder (`npm install --prefix`, never globally), then its
 * version checked. Nothing to do when it is already there.
 */
export async function installAgent(options: RunnerOptions, deps: RunnerDeps): Promise<string> {
  const npmInstall = async (dir: string, spec: string) => {
    await mkdir(dir, { recursive: true });
    const r = await deps.exec("npm", ["install", "--prefix", dir, "--no-fund", "--no-audit", "--loglevel=error", spec]);
    if (r.code !== 0) throw new Error(`npm install ${spec} failed: ${r.stderr.trim().slice(0, 400)}`);
  };
  const bin = agentBinary(options);
  if (options.agentBin === undefined && !(await exists(bin))) await npmInstall(agentInstallDir(options.work), `${SETTINGS.agent.npm}@${SETTINGS.agent.version}`);
  const version = await checkAgentVersion(deps, bin);
  const plugin = agentPluginDir(options);
  if (options.agentPlugin === undefined && !(await exists(join(plugin, "node_modules", ...PLUGIN_PACKAGE.split("/"))))) {
    await npmInstall(plugin, `${PLUGIN_PACKAGE}@${SETTINGS.agent.version}`);
  }
  await checkAgentPlugin(plugin);
  deps.log(`${SETTINGS.agent.name} ${version}: ${bin}; its plugin package: ${plugin}`);
  return bin;
}

// ---------------------------------------------------------------- sessions

/**
 * The agent's environment: minimal, built here (never the user's own settings). A fresh home with
 * its XDG folders (OpenCode's config, data, cache and state), the product launcher's quiet switches
 * (`OPENCODE_QUIET_ENV`: no self-update, no model catalogue, no language server download), and the
 * provider key of the before run only (OpenCode's config reads it with `{env:…}`).
 */
export function agentEnv(input: { shell: Record<string, string | undefined>; home: string; key?: { name: string; value: string } }): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of ["PATH", "LANG", "TERM", "TMPDIR", "USER", "SHELL"]) {
    const v = input.shell[name];
    if (v !== undefined) env[name] = v;
  }
  env.HOME = input.home;
  env.XDG_CONFIG_HOME = join(input.home, ".config");
  env.XDG_DATA_HOME = join(input.home, ".local", "share");
  env.XDG_CACHE_HOME = join(input.home, ".cache");
  env.XDG_STATE_HOME = join(input.home, ".local", "state");
  Object.assign(env, OPENCODE_QUIET_ENV);
  if (input.key !== undefined) env[input.key.name] = input.key.value;
  return env;
}

/**
 * OpenCode's config for one session (its global `opencode.json` in the fresh home): the provider
 * entry and the permissions, nothing else (no MCP server, no command, no agent, no instructions).
 * - before: an OpenAI-compatible provider `redpill` whose base URL is the relay and whose key is
 *   `{env:REDPILL_API_KEY}` (the value is in the agent's environment only), with the same models as
 *   the product's entry;
 * - after: the product's own entry (`providerEntry` of `@am/cli`, OpenCode 1.x format), its base
 *   URL the relay in front of the bridge, its key the `{file:…}` reference to the bridge's token.
 */
export function openCodeConfig(input: { kind: "before" | "after"; baseUrl: string; tokenFile?: string }): Record<string, unknown> {
  const product = providerEntry("1.x", { bridgeBaseUrl: input.baseUrl, apiKey: input.tokenFile === undefined ? null : tokenFileReference(input.tokenFile), mcpEnvironment: {}, mcpCommand: [] });
  if (input.kind === "after") {
    if (input.tokenFile === undefined || tokenFileReference(input.tokenFile) === null) throw new Error("the bridge's token file cannot be referenced from OpenCode's config");
    return { provider: { [BRAND.name]: product }, permission: { ...SETTINGS.permission } };
  }
  const before = {
    npm: "@ai-sdk/openai-compatible",
    name: `${SETTINGS.provider.name} (through the measurement relay)`,
    options: { baseURL: input.baseUrl, apiKey: `{env:${SETTINGS.provider.keyEnv}}` },
    models: product.models,
  };
  return { provider: { [SETTINGS.provider.id]: before }, permission: { ...SETTINGS.permission } };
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

async function checkAgentVersion(deps: Pick<RunnerDeps, "exec">, bin: string): Promise<string> {
  const r = await deps.exec(bin, ["--version"]);
  const version = r.stdout.trim();
  if (r.code !== 0 || version !== SETTINGS.agent.version) {
    throw new Error(`${bin} --version says "${version}", the frozen version is ${SETTINGS.agent.version}: run "install" (${SETTINGS.agent.npm}@${SETTINGS.agent.version} into the work folder) or change the protocol before any run`);
  }
  return SETTINGS.agent.version;
}

type SessionRecord = SessionMeta & { v: 1; repo: string; kind: "before" | "after"; commit: string; endedAt: string };

async function runSession(
  kind: "before" | "after",
  repoName: string,
  options: RunnerOptions,
  deps: RunnerDeps,
  setup: { upstream: string; key?: { name: string; value: string }; tokenFile?: string; model: string },
): Promise<SessionRecord> {
  await checkCleanAncestors(options.work);
  const repo = findRepo(repoName, options.repos);
  const p = paths(options.work, repo);
  const commit = await commitOf(options.work, repo);
  await restoreCheckout(p.checkout, repo, commit, deps);
  const bin = agentBinary(options);
  const agentVersion = await checkAgentVersion(deps, bin);
  const plugin = agentPluginDir(options);
  await checkAgentPlugin(plugin);
  const dir = p.session(kind);
  await sessionFolder(dir, options.retry);
  const home = p.agentHome(`${kind}${options.retry ? "-retry" : ""}`);
  if (await exists(home)) throw new Error(`${home} exists: the agent must start from a fresh home`);
  await mkdir(home, { recursive: true, mode: 0o700 });

  const relay = await startRelay({ upstream: setup.upstream, outDir: dir, allowPaths: SETTINGS.relayPaths, onRecord: (r) => deps.log(`  request ${r.seq}: ${r.bytes} B → ${r.status}`) });
  const startedAt = deps.now().toISOString();
  let outcome: { exitCode: number | null; timedOut: boolean };
  try {
    const env = agentEnv({ shell: deps.env, home, key: setup.key });
    const configDir = join(env.XDG_CONFIG_HOME as string, "opencode");
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    // OpenCode's own plugin package, as OpenCode installs it there (PLUGIN_PACKAGE): copied, not installed per run.
    for (const name of ["node_modules", "package.json", "package-lock.json"]) {
      if (await exists(join(plugin, name))) await cp(join(plugin, name), join(configDir, name), { recursive: true, verbatimSymlinks: true });
    }
    const config = openCodeConfig({ kind, baseUrl: relay.url, tokenFile: setup.tokenFile });
    await writeFile(join(configDir, "opencode.json"), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    deps.log(`${repo.name}: ${kind} run started (relay ${relay.url} → ${relay.upstream.href})`);
    outcome = await deps.spawnAgent({
      command: bin,
      args: agentArgs(kind),
      cwd: p.checkout,
      env,
      stdin: SETTINGS.task,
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

/** The "before" run: through the relay to the usual provider (RedPill's API), with the team's key from the shell. */
export async function runBefore(repoName: string, options: RunnerOptions, deps: RunnerDeps): Promise<SessionRecord> {
  const key = deps.env[SETTINGS.provider.keyEnv];
  if (key === undefined || key === "") throw new Error(`set the provider key in $${SETTINGS.provider.keyEnv} in this shell; the runner never reads a .env file`);
  return runSession("before", repoName, options, deps, { upstream: options.providerUrl ?? SETTINGS.provider.baseUrl, key: { name: SETTINGS.provider.keyEnv, value: key }, model: SETTINGS.model });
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
  // The bridge needs no provider key: the provider key never goes to it, only the bridge's local token,
  // which OpenCode reads itself from the 0600 file its config references (the product launcher's way;
  // the relay forwards headers and never stores them).
  const session = await runSession("after", repoName, options, deps, {
    upstream: `http://127.0.0.1:${port}/v1`,
    tokenFile: deps.bridgeTokenFile(),
    model: SETTINGS.bridge.model,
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
