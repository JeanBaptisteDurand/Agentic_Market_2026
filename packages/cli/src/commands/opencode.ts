/**
 * `<name> opencode [-- <opencode arguments>]`: starts OpenCode through the local bridge, the bridge
 * started in this process when none runs (`launch.ts`), and stopped when OpenCode exits.
 *
 * Before it starts: OpenCode must be on PATH (`opencode --version`; otherwise one line says how to
 * install it), and its config gets our entries in the format of its version, as `init` writes them
 * (idempotent: a config already set is not rewritten, a changed one is backed up first). OpenCode
 * reads the local token itself, from the 0600 file its config references (`{file:…}`): the token is
 * never in its environment nor on its command line.
 *
 * The sealed model is selected with `-m <name>/<model>` unless the arguments already choose a model
 * (or ask for help or the version), or contain `--`.
 */
import { BRAND } from "@am/sdk";
import type { ResolvedConfig } from "../config.ts";
import { detectVersion, type RunCommand } from "../init/exec.ts";
import { openCodeEntries } from "../init/index.ts";
import { applyOpenCodePlan, formatFor, openCodeConfigDir, planOpenCode } from "../init/opencode.ts";
import { runAssistant, type LaunchDeps } from "./launch.ts";

export type OpenCodeDeps = LaunchDeps & {
  /** Runs `opencode --version` (tests pass fake binaries). */
  run: RunCommand;
};

/** How to get OpenCode, when it is not on PATH. */
export const OPENCODE_INSTALL_HINT = "OpenCode is not installed (no opencode on PATH): install it with \"npm install -g opencode-ai\" (or see https://opencode.ai/docs), then run this command again.";

const CHOOSES_ITSELF = new Set(["-m", "--model", "-h", "--help", "-v", "--version", "--"]);

/** OpenCode's arguments: the person's, then `-m <name>/<model>` unless they choose otherwise. */
export function openCodeArgs(args: string[], model: string): string[] {
  if (args.some((a) => CHOOSES_ITSELF.has(a) || a.startsWith("--model="))) return [...args];
  return [...args, "-m", `${BRAND.name}/${model}`];
}

export async function runOpenCode(config: ResolvedConfig, args: string[], deps: OpenCodeDeps): Promise<number> {
  const version = await detectVersion(deps.run, "opencode");
  if (version === null) {
    deps.log(OPENCODE_INSTALL_HINT);
    return 1;
  }
  const plan = await planOpenCode({ dir: openCodeConfigDir(deps.env, config.home), format: formatFor(version), entries: openCodeEntries(config, deps.env) });
  if (plan.action === "manual") {
    deps.log(`OpenCode ${version.text}: ${plan.reason}; add this to ${plan.path} yourself, then run "${BRAND.name} opencode" again:`);
    for (const line of plan.snippet.split("\n")) deps.log(`  ${line}`);
    return 1;
  }
  await applyOpenCodePlan(plan);
  if (plan.action !== "unchanged") deps.log(`OpenCode ${version.text} (${plan.format}): ${plan.action === "create" ? "created" : "updated"} ${plan.path}${plan.action === "update" && plan.backupPath ? `, backup ${plan.backupPath}` : ""}`);
  return runAssistant(
    config,
    {
      label: "OpenCode",
      subcommand: "opencode",
      command: "opencode",
      args: openCodeArgs(args, config.model),
      env: () => ({ ...deps.env }),
      startLine: `Starting OpenCode ${version.text} through the bridge (127.0.0.1:${config.bridgePort}, model ${BRAND.name}/${config.model}).`,
      notFound: OPENCODE_INSTALL_HINT,
    },
    deps,
  );
}
