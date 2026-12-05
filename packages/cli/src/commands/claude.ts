/**
 * `<name> claude` (spec S3 § 1 step 9, slice 7): starts the coding assistant with its API
 * pointed at the local bridge (started in this process when none runs: `launch.ts`), with the
 * variables of RedPill's guide and the bridge's address instead of RedPill's. The person's own credentials are never sent: the token is the bridge's
 * local token, and the API key is empty (RedPill's key stays in the gateway).
 */
import { spawn } from "node:child_process";
import type { Env, ResolvedConfig } from "../config.ts";
import { claudeEnv } from "./claudeEnv.ts";
import { runAssistant, type LaunchDeps } from "./launch.ts";

export { claudeEnv, type ClaudeOptions } from "./claudeEnv.ts";
export { BRIDGE_WATCH_EVERY_MS } from "./launch.ts";

/** The launcher's dependencies (`launch.ts`): with `startBridge`, a missing bridge is started in this process. */
export type ClaudeDeps = LaunchDeps;

export function spawnInherit(command: string, args: string[], env: Env, signal?: AbortSignal): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: env as NodeJS.ProcessEnv, stdio: "inherit", ...(signal ? { signal } : {}) });
    // an abort stops the child (SIGTERM) and emits an AbortError: its exit gives the code
    child.on("error", () => {
      if (!signal?.aborted) resolve(127);
    });
    child.on("exit", (code, exitSignal) => resolve(code ?? (exitSignal ? 1 : 0)));
  });
}

/** When the `claude` command is not there. */
export const CLAUDE_INSTALL_HINT = "Claude Code was not found on this machine: install it (https://docs.claude.com/en/docs/claude-code/setup), then run this command again.";

export async function runClaude(config: ResolvedConfig, args: string[], deps: ClaudeDeps, options: { disableBetas?: boolean } = {}): Promise<number> {
  return runAssistant(
    config,
    {
      label: "Claude Code",
      subcommand: "claude",
      command: "claude",
      args,
      env: (token) => claudeEnv(deps.env, { port: config.bridgePort, token, model: config.model, disableBetas: options.disableBetas === true }),
      startLine: `Starting Claude Code through the bridge (127.0.0.1:${config.bridgePort}, model ${config.model}). If it answers 400, retry with --disable-betas.`,
      notFound: CLAUDE_INSTALL_HINT,
    },
    deps,
  );
}
