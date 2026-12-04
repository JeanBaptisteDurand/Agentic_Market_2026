/**
 * `node ops/scripts/preflight.ts [--dotenv .env] [--only network,platform,…] [--deployments <file>]`
 *
 * Checks, before any deploy, without printing any value: every required setting is set (names and
 * "set" / "missing" only), the relays answer chain id 296, the mirror node answers (and is testnet),
 * each account exists, its key matches, its HBAR and Circle USDC balances, the Circle USDC
 * association of the accounts that receive a split or a grant, and the deployments file's shape.
 * Groups: see `SETTING_GROUPS` (`--only` picks some; default all). Exit 1 when something blocks.
 */
import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { basename, dirname } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_DEPLOYMENTS_FILE, defaultDeploymentsFile } from "../deploymentsFile.ts";
import { localRehearsal } from "../localRehearsal.ts";
import { Redactor, loadEnv, redactingPrinter } from "../env.ts";
import { GROUP_IDS, renderFindings, runPreflight, type PreflightDeps } from "../preflight.ts";
import type { CliIo } from "./createTopics.ts";

export function gitStatusOf(path: string): "tracked" | "ignored" | "untracked" | null {
  const cwd = dirname(path);
  const name = basename(path);
  const git = (args: string[]) => {
    try {
      execFileSync("git", args, { cwd, stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };
  if (!git(["rev-parse", "--git-dir"])) return null;
  if (git(["ls-files", "--error-unmatch", "--", name])) return "tracked";
  return git(["check-ignore", "-q", "--", name]) ? "ignored" : "untracked";
}

export function modeOf(path: string): number | null {
  try {
    return statSync(path).mode & 0o777;
  } catch {
    return null;
  }
}

export async function preflightCli(argv: string[], io: CliIo = {}, deps: PreflightDeps = {}): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      options: {
        "dotenv": { type: "string" },
        only: { type: "string" },
        deployments: { type: "string" },
      },
    }));
  } catch {
    (io.err ?? ((t) => process.stderr.write(t)))(`usage: preflight [--dotenv .env] [--only ${GROUP_IDS.join(",")}] [--deployments <file>]\n`);
    return 2;
  }
  const groups = values.only ? values.only.split(",").map((s) => s.trim()) : [...GROUP_IDS];
  const unknown = groups.filter((g) => !GROUP_IDS.includes(g));
  if (unknown.length) {
    (io.err ?? ((t) => process.stderr.write(t)))(`unknown group: ${unknown.join(", ")} (${GROUP_IDS.join(", ")})\n`);
    return 2;
  }
  const envFile = values["dotenv"] ?? (existsSync(".env") ? ".env" : undefined);
  let loaded;
  try {
    loaded = loadEnv({ envFile, ...(io.env ? { shell: io.env } : {}) });
  } catch (error) {
    (io.err ?? ((t) => process.stderr.write(t)))(`preflight: ${error instanceof Error ? error.message : "cannot read the env file"}\n`);
    return 1;
  }
  const print = redactingPrinter(new Redactor(loaded.env), io.out, io.err);
  let local = false;
  let deploymentsPath = values.deployments ?? DEFAULT_DEPLOYMENTS_FILE;
  try {
    local = localRehearsal(loaded.env) !== null;
    deploymentsPath = values.deployments ?? defaultDeploymentsFile(loaded.env);
  } catch {
    // malformed local settings: runPreflight reports them as a blocker
  }
  print.line(`preflight (${local ? "LOCAL Hedera network, rehearsal" : "Hedera testnet"}), settings from ${loaded.source}, groups: ${groups.join(", ")}`);
  const findings = await runPreflight(
    { env: loaded.env, groups, deploymentsPath, envFile, envBadLines: loaded.badLines },
    { gitStatusOf, modeOf, ...deps },
  );
  const { lines, blockers } = renderFindings(findings);
  for (const line of lines) print.line(line);
  return blockers > 0 ? 1 : 0;
}
