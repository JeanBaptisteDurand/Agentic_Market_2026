/**
 * Starting a coding assistant through the local bridge (`<name> claude`, `<name> opencode`).
 *
 * 1. The proof first, without the token (`contactBridge`): another local process may hold the port
 *    while the bridge is down, and it would get every prompt in clear (and the token).
 * 2. Your bridge answers: it is used and left running. Nothing answers: when the launcher can start the
 *    bridge (`startBridge`), it starts it in this process, as `up` does, and waits for its proof;
 *    otherwise it says to run `up`. Something else answers: nothing is started (today's message).
 * 3. The assistant runs with inherited stdio; the proof is checked again every second, and the
 *    assistant is stopped as soon as the port no longer proves it is your bridge (red team round 2, P2).
 * 4. When the assistant exits, a bridge this process started is stopped. The exit code is the assistant's.
 */
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { launcherName } from "../init/index.ts";
import type { Env, ResolvedConfig } from "../config.ts";
import { BRIDGE_PROOF_TIMEOUT_MS, contactBridge } from "../bridge/client.ts";
import { BridgeTokenFileError, readBridgeToken } from "../wallets.ts";

/** A bridge this process started; `close` stops it. */
export type LocalBridge = { close: () => Promise<void> };

export type LaunchDeps = {
  fetch: typeof globalThis.fetch;
  /** Starts the process and resolves with its exit code; `signal` aborts it (the process is stopped). */
  start: (command: string, args: string[], env: Env, signal: AbortSignal) => Promise<number>;
  env: Env;
  log: (line: string) => void;
  /** How often the bridge's proof is checked again while the assistant runs (default `BRIDGE_WATCH_EVERY_MS`). */
  watchEveryMs?: number;
  /** Starts the bridge in this process when none answers (the CLI passes `startBridge`); absent: "run up" instead. */
  startBridge?: () => Promise<LocalBridge>;
  /** How long to wait for the proof of a bridge this process started (default `BRIDGE_START_WAIT_MS`). */
  bridgeWaitMs?: number;
  /** Is the assistant's executable there? Checked before a bridge is started (the CLI passes `onPath`); absent: not checked. */
  isInstalled?: (command: string) => Promise<boolean>;
  /** Called just before the assistant starts (the CLI silences the in-process bridge's log there: the assistant owns the terminal). */
  onAssistantStart?: () => void;
};

/**
 * While the coding assistant runs, the launcher checks the bridge's proof again this often (red team
 * round 2, P2): if the bridge stops, another local process may take its port and would receive the
 * assistant's next requests, with the local token. The assistant is stopped as soon as the port no
 * longer proves it is the bridge.
 */
export const BRIDGE_WATCH_EVERY_MS = 1_000;

/** How long a bridge started by the launcher has to prove itself on its port. */
export const BRIDGE_START_WAIT_MS = 10_000;

export type AssistantSpec = {
  /** "Claude Code", "OpenCode". */
  label: string;
  /** The CLI's own subcommand (`claude`, `opencode`), for the messages. */
  subcommand: string;
  /** The executable. */
  command: string;
  args: string[];
  /** The assistant's environment, given the local token. */
  env: (token: string) => Env;
  /** The line printed before it starts. */
  startLine: string;
  /** The line printed when its executable is not found (exit 127). */
  notFound: string;
};

/** Is `command` an executable file in one of `PATH`'s folders (nothing is run)? */
export async function onPath(command: string, env: Env): Promise<boolean> {
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (dir === "" || !isAbsolute(dir)) continue;
    try {
      await access(join(dir, command), constants.X_OK);
      return true;
    } catch {
      // next folder
    }
  }
  return false;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForProof(deps: LaunchDeps, port: number, token: string): Promise<"ok" | "down" | "not-the-bridge"> {
  const deadline = Date.now() + (deps.bridgeWaitMs ?? BRIDGE_START_WAIT_MS);
  for (;;) {
    const contact = await contactBridge(deps.fetch, port, token, { timeoutMs: BRIDGE_PROOF_TIMEOUT_MS });
    if (contact.ok) return "ok";
    if (contact.reason === "not-the-bridge" || Date.now() >= deadline) return contact.reason;
    await sleep(100);
  }
}

export async function runAssistant(config: ResolvedConfig, spec: AssistantSpec, deps: LaunchDeps): Promise<number> {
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
    deps.log(`No local token yet: run "${launcherName(deps.env)} init" first.`);
    return 1;
  }
  if (deps.isInstalled !== undefined && !(await deps.isInstalled(spec.command))) {
    deps.log(spec.notFound);
    return 1;
  }
  const port = config.bridgePort;
  const notTheBridge = `Something answers on 127.0.0.1:${port} but it is not your bridge (it cannot prove it knows your local token): nothing was started. Stop it, then run "${launcherName(deps.env)} up".`;
  const contact = await contactBridge(deps.fetch, port, token);
  let owned: LocalBridge | null = null;
  if (!contact.ok && contact.reason === "not-the-bridge") {
    deps.log(notTheBridge);
    return 1;
  }
  if (!contact.ok) {
    if (deps.startBridge === undefined) {
      deps.log(`The bridge is not running on 127.0.0.1:${port}: start it with "${launcherName(deps.env)} up" in another terminal.`);
      return 1;
    }
    deps.log(`No bridge on 127.0.0.1:${port}: starting it in this process (it stops when ${spec.label} exits).`);
    try {
      owned = await deps.startBridge();
    } catch (error) {
      deps.log(`The bridge could not start on 127.0.0.1:${port} (${error instanceof Error ? error.message.split("\n")[0] : "error"}): nothing was started.`);
      return 1;
    }
    const proof = await waitForProof(deps, port, token);
    if (proof !== "ok") {
      await owned.close().catch(() => undefined);
      deps.log(proof === "not-the-bridge" ? notTheBridge : `The bridge started but did not prove itself on 127.0.0.1:${port}: nothing was started.`);
      return 1;
    }
  }
  try {
    deps.log(spec.startLine);
    // The proof again, while the assistant runs: the bridge may stop and another process take its port.
    const stop = new AbortController();
    const watched: { lost: "down" | "not-the-bridge" | null } = { lost: null };
    let checking = false;
    const watch = setInterval(() => {
      if (checking || stop.signal.aborted) return;
      checking = true;
      void contactBridge(deps.fetch, port, token, { timeoutMs: BRIDGE_PROOF_TIMEOUT_MS })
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
      deps.onAssistantStart?.();
      code = await deps.start(spec.command, spec.args, spec.env(token), stop.signal);
    } finally {
      clearInterval(watch);
    }
    if (watched.lost !== null) {
      const run = launcherName(deps.env);
      const again = owned === null ? `Start "${run} up" again, then "${run} ${spec.subcommand} -- --continue".` : `Run "${run} ${spec.subcommand} -- --continue" to start again.`;
      deps.log(
        watched.lost === "down"
          ? `The bridge on 127.0.0.1:${port} stopped: ${spec.label} was stopped too, so that no other process on that port gets its requests or your local token. ${again}`
          : `The process on 127.0.0.1:${port} no longer proves it is your bridge: ${spec.label} was stopped, so that it sends nothing more to it. Stop that process. ${again}`,
      );
      return code === 0 ? 1 : code;
    }
    if (code === 127) deps.log(spec.notFound);
    return code;
  } finally {
    if (owned !== null) await owned.close().catch(() => undefined);
  }
}
