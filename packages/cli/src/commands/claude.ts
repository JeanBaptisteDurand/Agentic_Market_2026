/**
 * `<name> claude` (spec S3 § 1 step 9, slice 7): starts the coding assistant with its API
 * pointed at the local bridge, with the variables of RedPill's guide and the bridge's address
 * instead of RedPill's. The person's own credentials are never sent: the token is the bridge's
 * local token, and the API key is empty (RedPill's key stays in the gateway).
 */
import { spawn } from "node:child_process";
import { BRAND } from "@am/sdk";
import type { Env, ResolvedConfig } from "../config.ts";
import { readBridgeToken } from "../wallets.ts";

export type ClaudeOptions = { port: number; token: string; model: string; disableBetas: boolean };

/** The environment of the coding assistant's process. */
export function claudeEnv(base: Env, options: ClaudeOptions): Env {
  return {
    ...base,
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${options.port}`,
    ANTHROPIC_AUTH_TOKEN: options.token,
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_MODEL: options.model,
    // Every model slot points to the sealed model: no request goes out for another one.
    ANTHROPIC_DEFAULT_OPUS_MODEL: options.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: options.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: options.model,
    ANTHROPIC_SMALL_FAST_MODEL: options.model,
    CLAUDE_CODE_SUBAGENT_MODEL: options.model,
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
    ...(options.disableBetas ? { CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1" } : {}),
  };
}

export type ClaudeDeps = {
  fetch: typeof globalThis.fetch;
  /** Starts the process and resolves with its exit code. */
  start: (command: string, args: string[], env: Env) => Promise<number>;
  env: Env;
  log: (line: string) => void;
};

export function spawnInherit(command: string, args: string[], env: Env): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: env as NodeJS.ProcessEnv, stdio: "inherit" });
    child.on("error", () => resolve(127));
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

export async function runClaude(config: ResolvedConfig, args: string[], deps: ClaudeDeps, options: { disableBetas?: boolean } = {}): Promise<number> {
  const token = await readBridgeToken(config.configDir);
  if (token === null) {
    deps.log(`No local token yet: run "${BRAND.name} init" first.`);
    return 1;
  }
  try {
    const response = await deps.fetch(`http://127.0.0.1:${config.bridgePort}/local/status`, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(String(response.status));
  } catch {
    deps.log(`The bridge is not running on 127.0.0.1:${config.bridgePort}: start it with "${BRAND.name} up" in another terminal.`);
    return 1;
  }
  deps.log(`Starting Claude Code through the bridge (127.0.0.1:${config.bridgePort}, model ${config.model}). If it answers 400, retry with --disable-betas.`);
  const code = await deps.start("claude", args, claudeEnv(deps.env, { port: config.bridgePort, token, model: config.model, disableBetas: options.disableBetas === true }));
  if (code === 127) deps.log("Claude Code was not found on this machine.");
  return code;
}
