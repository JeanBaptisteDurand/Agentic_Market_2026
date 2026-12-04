/**
 * `<name> claude` (spec S3 § 1 step 9, slice 7): starts the coding assistant with its API
 * pointed at the local bridge, with the variables of RedPill's guide and the bridge's address
 * instead of RedPill's. The person's own credentials are never sent: the token is the bridge's
 * local token, and the API key is empty (RedPill's key stays in the gateway).
 */
import { spawn } from "node:child_process";
import { BRAND } from "@am/sdk";
import type { Env, ResolvedConfig } from "../config.ts";
import { contactBridge } from "../bridge/client.ts";
import { readBridgeToken } from "../wallets.ts";
import { claudeEnv } from "./claudeEnv.ts";

export { claudeEnv, type ClaudeOptions } from "./claudeEnv.ts";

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
  // The proof first, without the token: another local process may hold the port while the bridge is
  // down, and it would get every prompt in clear (and the token).
  const contact = await contactBridge(deps.fetch, config.bridgePort, token);
  if (!contact.ok && contact.reason === "down") {
    deps.log(`The bridge is not running on 127.0.0.1:${config.bridgePort}: start it with "${BRAND.name} up" in another terminal.`);
    return 1;
  }
  if (!contact.ok) {
    deps.log(`Something answers on 127.0.0.1:${config.bridgePort} but it is not your bridge (it cannot prove it knows your local token): nothing was started. Stop it, then run "${BRAND.name} up".`);
    return 1;
  }
  deps.log(`Starting Claude Code through the bridge (127.0.0.1:${config.bridgePort}, model ${config.model}). If it answers 400, retry with --disable-betas.`);
  const code = await deps.start("claude", args, claudeEnv(deps.env, { port: config.bridgePort, token, model: config.model, disableBetas: options.disableBetas === true }));
  if (code === 127) deps.log("Claude Code was not found on this machine.");
  return code;
}
