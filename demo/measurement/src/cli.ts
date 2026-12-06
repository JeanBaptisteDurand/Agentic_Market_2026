#!/usr/bin/env node
/**
 * `node demo/measurement/src/cli.ts <command>`: the measurement's commands (README.md).
 * Without a command it prints the plan (the dry run) and does nothing else.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { writeFixture } from "./fixture.ts";
import { startRelay } from "./relay.ts";
import { analyze, installAgent, planLines, prepare, publish, realDeps, runAfter, runBefore } from "./run.ts";

const USAGE = `usage: measure <command> [options]
  plan                          the frozen settings, the task and what each step does (default; does nothing)
  install                       the pinned OpenCode (opencode-ai@<version>) into the work folder, never globally
  prepare [--repo <name>]       clone and check out the noted commits; generate the fabricated repository
  before --repo <name>          one OpenCode session through the relay to the usual provider (the key in $REDPILL_API_KEY of your shell)
  after --repo <name>           the same session through the bridge (it must be running), set up as the product's launcher does
  analyze --repo <name>         count what the before session sent
  publish --out <file> [--scripts-url <url>] [--allow-to-review]
  relay --upstream <url> --out <dir> [--port <n>] [--allow-host <host>]   the recording relay alone
  fixture --out <dir>           write the fabricated repository (fake .env) into a new folder
options: --work <dir> (default: ${join(tmpdir(), "measurement-work")}), --retry (only after a crash), --bridge-port <n>, --agent-bin <path>`;

async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      work: { type: "string" },
      repo: { type: "string" },
      retry: { type: "boolean" },
      "bridge-port": { type: "string" },
      "agent-bin": { type: "string" },
      out: { type: "string" },
      "scripts-url": { type: "string" },
      "allow-to-review": { type: "boolean" },
      upstream: { type: "string" },
      port: { type: "string" },
      "allow-host": { type: "string", multiple: true },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const deps = realDeps();
  const options = {
    work: values.work ?? join(tmpdir(), "measurement-work"),
    retry: values.retry,
    bridgePort: values["bridge-port"] !== undefined ? Number(values["bridge-port"]) : undefined,
    agentBin: values["agent-bin"],
  };
  const need = (value: string | undefined, name: string): string => {
    if (value === undefined || value === "") throw new Error(`--${name} is required\n${USAGE}`);
    return value;
  };
  const command = positionals[0] ?? "plan";
  switch (command) {
    case "plan":
      for (const line of planLines(options)) deps.log(line);
      return 0;
    case "install":
      await installAgent(options, deps);
      return 0;
    case "prepare":
      await prepare(options, deps, values.repo);
      return 0;
    case "before":
      await runBefore(need(values.repo, "repo"), options, deps);
      return 0;
    case "after":
      await runAfter(need(values.repo, "repo"), options, deps);
      return 0;
    case "analyze":
      await analyze(need(values.repo, "repo"), options, deps);
      return 0;
    case "publish":
      await publish({ ...options, out: need(values.out, "out"), scriptsUrl: values["scripts-url"] ?? null, allowToReview: values["allow-to-review"] }, deps);
      return 0;
    case "relay": {
      const relay = await startRelay({
        upstream: need(values.upstream, "upstream"),
        outDir: need(values.out, "out"),
        port: values.port !== undefined ? Number(values.port) : 0,
        allowHosts: values["allow-host"] ?? [],
        onRecord: (r) => deps.log(`request ${r.seq}: ${r.method} ${r.path} ${r.bytes} B → ${r.status}`),
      });
      deps.log(`relay on ${relay.url} → ${relay.upstream.origin} (measurement only; bodies recorded, never headers). Ctrl-C to stop.`);
      await new Promise<void>((resolve) => process.once("SIGINT", () => resolve()));
      await relay.close();
      return 0;
    }
    case "fixture": {
      const files = await writeFixture(need(values.out, "out"));
      deps.log(`fabricated repository written (${files.length} files, fake .env included)`);
      return 0;
    }
    default:
      console.error(USAGE);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
