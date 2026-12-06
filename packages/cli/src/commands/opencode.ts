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
 * The sealed model is selected unless the arguments already choose a model (or ask for help or the
 * version), or contain `--`: with `-m <name>/<model>` on OpenCode 1.x; on 2.x, whose interactive command
 * has no `-m` any more ("Unrecognized flag: -m", seen on 2.4.5), with a config for this launch only,
 * `OPENCODE_CONFIG_CONTENT={"model":"<name>/<model>"}` (read by 2.4.4 as one more config document), so
 * the person's own default model is never changed. A person's own `OPENCODE_CONFIG_CONTENT` is kept.
 * Every launch also turns off OpenCode's self-update, model catalogue and language server downloads
 * (`OPENCODE_QUIET_ENV`), unless the person set those variables.
 */
import { BRAND } from "@am/sdk";
import type { Env, ResolvedConfig } from "../config.ts";
import { detectVersion, type RunCommand } from "../init/exec.ts";
import { openCodeEntries } from "../init/index.ts";
import { applyOpenCodePlan, formatFor, openCodeConfigDir, planOpenCode, type OpenCodeFormat } from "../init/opencode.ts";
import { runAssistant, type LaunchDeps } from "./launch.ts";

export type OpenCodeDeps = LaunchDeps & {
  /** Runs `opencode --version` (tests pass fake binaries). */
  run: RunCommand;
};

/** How to get OpenCode, when it is not on PATH. */
export const OPENCODE_INSTALL_HINT = "OpenCode is not installed (no opencode on PATH): install it with \"npm install -g opencode-ai\" (or see https://opencode.ai/docs), then run this command again.";

const CHOOSES_ITSELF = new Set(["-m", "--model", "-h", "--help", "-v", "--version", "--"]);

const choosesItself = (args: string[]): boolean => args.some((a) => CHOOSES_ITSELF.has(a) || a.startsWith("--model="));

/** OpenCode's arguments: the person's, then, on 1.x, `-m <name>/<model>` unless they choose otherwise. */
export function openCodeArgs(args: string[], model: string, format: OpenCodeFormat = "1.x"): string[] {
  if (format === "2.x" || choosesItself(args)) return [...args];
  return [...args, "-m", `${BRAND.name}/${model}`];
}

/**
 * OpenCode's switches for a launch through the bridge (1.x and 2.x): no self-update, no download of the
 * model catalogue, no language server download, so OpenCode only talks to the bridge (the rehearsal ran
 * with the same ones). And npm's audit off: OpenCode 1.x installs its own plugin package with npm on its
 * first start in each config folder, and the audit step of that install kept a first session waiting from
 * 43 s to several minutes (measured on 6/12; with the audit off, the same session ran without a wait). The
 * one-line installer also lays that package out ahead; this switch covers the folders it does not reach
 * (an install with "none", a project's .opencode folder). A value the person set is kept.
 */
export const OPENCODE_QUIET_ENV = {
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
  npm_config_audit: "false",
} as const;

/** OpenCode's environment: the quiet switches, then, on 2.x, the sealed model as a config for this launch only, unless the person chose. */
export function openCodeEnv(base: Env, args: string[], model: string, format: OpenCodeFormat): Env {
  const env: Env = { ...OPENCODE_QUIET_ENV, ...base };
  if (format !== "2.x" || choosesItself(args) || base.OPENCODE_CONFIG_CONTENT !== undefined) return env;
  return { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: `${BRAND.name}/${model}` }) };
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
      args: openCodeArgs(args, config.model, plan.format),
      env: () => openCodeEnv({ ...deps.env }, args, config.model, plan.format),
      startLine: `Starting OpenCode ${version.text} through the bridge (127.0.0.1:${config.bridgePort}, model ${BRAND.name}/${config.model}).`,
      notFound: OPENCODE_INSTALL_HINT,
    },
    deps,
  );
}
