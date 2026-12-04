/**
 * `<name> claude` (spec S3 § 1 step 9, slice 7): starts the coding assistant with its API
 * pointed at the local bridge, with the variables of RedPill's guide and the bridge's address
 * instead of RedPill's. The person's own credentials are never sent: the token is the bridge's
 * local token, and the API key is empty (RedPill's key stays in the gateway).
 */
import { spawn } from "node:child_process";
import { BRAND } from "@am/sdk";
import type { Env, ResolvedConfig } from "../config.ts";
import { BRIDGE_PROOF_TIMEOUT_MS, contactBridge } from "../bridge/client.ts";
import { BridgeTokenFileError, readBridgeToken } from "../wallets.ts";
import { claudeEnv } from "./claudeEnv.ts";

export { claudeEnv, type ClaudeOptions } from "./claudeEnv.ts";

export type ClaudeDeps = {
  fetch: typeof globalThis.fetch;
  /** Starts the process and resolves with its exit code; `signal` aborts it (the process is stopped). */
  start: (command: string, args: string[], env: Env, signal: AbortSignal) => Promise<number>;
  env: Env;
  log: (line: string) => void;
  /** How often the bridge's proof is checked again while the assistant runs (default `BRIDGE_WATCH_EVERY_MS`). */
  watchEveryMs?: number;
};

/**
 * While the coding assistant runs, the launcher checks the bridge's proof again this often (red team
 * round 2, P2): if the bridge stops, another local process may take its port and would receive the
 * assistant's next requests, with the local token. The assistant is stopped as soon as the port no
 * longer proves it is the bridge.
 */
export const BRIDGE_WATCH_EVERY_MS = 1_000;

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

export async function runClaude(config: ResolvedConfig, args: string[], deps: ClaudeDeps, options: { disableBetas?: boolean } = {}): Promise<number> {
  let token: string | null;
  try {
    token = await readBridgeToken(config.configDir);
  } catch (error) {
    // a link, or a token file others can read: refused with the fix (nothing is started)
    if (error instanceof BridgeTokenFileError) {
      deps.log(error.message);
      return 1;
    }
    throw error;
  }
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
  // The proof again, while the assistant runs: the bridge may stop and another process take its port.
  const stop = new AbortController();
  const watched: { lost: "down" | "not-the-bridge" | null } = { lost: null };
  let checking = false;
  const watch = setInterval(() => {
    if (checking || stop.signal.aborted) return;
    checking = true;
    void contactBridge(deps.fetch, config.bridgePort, token, { timeoutMs: BRIDGE_PROOF_TIMEOUT_MS })
      .then((again) => {
        if (again.ok || stop.signal.aborted) return;
        watched.lost = again.reason;
        stop.abort();
      })
      .finally(() => {
        checking = false;
      });
  }, deps.watchEveryMs ?? BRIDGE_WATCH_EVERY_MS);
  let code: number;
  try {
    code = await deps.start("claude", args, claudeEnv(deps.env, { port: config.bridgePort, token, model: config.model, disableBetas: options.disableBetas === true }), stop.signal);
  } finally {
    clearInterval(watch);
  }
  if (watched.lost !== null) {
    deps.log(
      watched.lost === "down"
        ? `The bridge on 127.0.0.1:${config.bridgePort} stopped: Claude Code was stopped too, so that no other process on that port gets its requests or your local token. Start "${BRAND.name} up" again, then "${BRAND.name} claude -- --continue".`
        : `The process on 127.0.0.1:${config.bridgePort} no longer proves it is your bridge: Claude Code was stopped, so that it sends nothing more to it. Stop that process, start "${BRAND.name} up" again, then "${BRAND.name} claude -- --continue".`,
    );
    return code === 0 ? 1 : code;
  }
  if (code === 127) deps.log("Claude Code was not found on this machine.");
  return code;
}
