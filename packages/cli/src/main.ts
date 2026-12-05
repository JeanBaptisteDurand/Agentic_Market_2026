/**
 * The command line (spec S3): `init`, `up`, `mcp`, `opencode`, `claude`, `skill`, `wallet`, `leaks`.
 * `main` returns the exit code; `cli.ts` is the executable.
 */
import { parseArgs } from "node:util";
import { BRAND, hashscanAccountUrl } from "@am/sdk";
import { startBridge } from "./bridge/up.ts";
import { chainReadsFromConfig } from "./chain.ts";
import { resolveConfig, type Env, type ResolvedConfig } from "./config.ts";
import { runClaude, spawnInherit } from "./commands/claude.ts";
import { onPath, type LaunchDeps } from "./commands/launch.ts";
import { runOpenCode } from "./commands/opencode.ts";
import { discoverMachines, ensureMachines } from "./discovery.ts";
import { showLeaks } from "./commands/leaksCmd.ts";
import { importOwner, setCaps, showWallets } from "./commands/walletCmd.ts";
import { COMMANDS } from "./index.ts";
import { commandRunner } from "./init/exec.ts";
import { completeWithHederaSdk } from "./init/funding.ts";
import { runInit, type GatewayProof } from "./init/index.ts";
import { MachineRefusedError, checkModelAttestation, verifyMachine } from "./machine.ts";
import type { Confirmer } from "./mcp/confirm.ts";
import { mcpDepsFromConfig, runMcpStdio } from "./mcp/server.ts";
import { skillAdd, skillRate, skillRun, skillSearch, type ToolResult } from "./mcp/skills.ts";

export type Io = {
  env: Env;
  out: (line: string) => void;
  err: (line: string) => void;
  readStdin: () => Promise<string>;
};

export const defaultIo: Io = {
  env: process.env,
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  readStdin: async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
    return Buffer.concat(chunks).toString("utf8");
  },
};

export function helpText(): string {
  return [
    `${BRAND.name} <command> · Hedera testnet only`,
    "",
    "Commands:",
    ...COMMANDS.map((c) => `  ${c.name.padEnd(8)} ${c.summary}`),
    "",
    "  init      [--dry-run] [--no-demo-credit] [--skip-opencode] [--skip-plugin]",
    "  up        [--port <n>]",
    "  opencode  [-- <opencode arguments>]",
    "  claude    [--disable-betas] [-- <claude arguments>]",
    "  skill     search [text] | add <id> [--confirm-flagged] | run <id> --file <path>… [--instruction <text>] [--out <dir>] [--confirm-flagged] | rate <id> <1-5>",
    "  wallet    [import-owner [--account 0.0.x] [--key-type ecdsa|ed25519] < key-file] [caps [--per-call <usdc>] [--daily <usdc>]]",
    "  leaks",
  ].join("\n");
}

async function gatewayProof(config: ResolvedConfig): Promise<GatewayProof> {
  const { reads, mirror } = chainReadsFromConfig(config);
  try {
    const machine = await verifyMachine({ baseUrl: config.gatewayUrl, role: "inference", knownKey: config.gatewayKey, reads, fetch: globalThis.fetch });
    const account = (await mirror.getAccount(machine.address).catch(() => null))?.account ?? null;
    const gpu = await checkModelAttestation(globalThis.fetch, config.gatewayUrl, machine, Date.now());
    return {
      verified: true,
      line: `Gateway machine verified on Hedera ✓${account ? ` ${hashscanAccountUrl(account)}` : ""}`,
      gpuLine: gpu.ok ? `GPU link verified ✓ (${gpu.provider}, ${gpu.model})` : `GPU link ✗ (${gpu.reason})`,
    };
  } catch (error) {
    const reason = error instanceof MachineRefusedError ? error.message : "the check failed";
    return { verified: false, line: `Gateway machine not verified ✗ (${reason})`, gpuLine: "GPU link ✗ (not checked)" };
  }
}

/** I1 for the gateway, read-only: is the machine at the configured URL admitted now? */
async function gatewayAdmitted(config: ResolvedConfig): Promise<boolean> {
  const { reads } = chainReadsFromConfig(config);
  try {
    await verifyMachine({ baseUrl: config.gatewayUrl, role: "inference", knownKey: config.gatewayKey, reads, fetch: globalThis.fetch });
    return true;
  } catch (error) {
    if (error instanceof MachineRefusedError) return false;
    throw error;
  }
}

/** Discovery before the bridge starts (a machine URL missing, or the discovered gateway no longer admitted). */
function prepareMachines(config: ResolvedConfig, io: Io): Promise<ResolvedConfig> {
  return ensureMachines(config, { fetch: globalThis.fetch, env: io.env, log: io.err, gatewayAdmitted });
}

/**
 * What `opencode` and `claude` need to start the bridge in this process when none runs: discovery
 * first, then the bridge as `up` serves it, without the periodic status line, its log on stderr until
 * the assistant starts and silent after (the assistant owns the terminal).
 */
function launchDeps(config: ResolvedConfig, io: Io): LaunchDeps {
  let quiet = false;
  const bridgeLog = (line: string) => {
    if (!quiet) io.err(line);
  };
  return {
    fetch: globalThis.fetch,
    start: spawnAssistant,
    env: io.env,
    log: io.err,
    isInstalled: (command) => onPath(command, io.env),
    onAssistantStart: () => {
      quiet = true;
    },
    startBridge: async () => {
      const ready = await prepareMachines(config, io);
      const running = await startBridge(ready, { port: ready.bridgePort, log: bridgeLog, statusEveryMs: 0 });
      return { close: running.close };
    },
  };
}

/**
 * The assistant with inherited stdio. While it runs, an interrupt typed in the terminal is the
 * assistant's to handle (it reaches the whole process group): this process ignores it, so that it can
 * stop its bridge after the assistant exits.
 */
async function spawnAssistant(command: string, args: string[], env: Record<string, string | undefined>, signal: AbortSignal): Promise<number> {
  const ignore = () => undefined;
  process.on("SIGINT", ignore);
  try {
    return await spawnInherit(command, args, env, signal);
  } finally {
    process.off("SIGINT", ignore);
  }
}

function printResult(io: Io, result: ToolResult): number {
  io.out(JSON.stringify(result, null, 2));
  return result.ok ? 0 : 1;
}

/** The CLI has no dialog: a flagged skill needs `--confirm-flagged`, typed by the person. */
function cliConfirmer(confirmed: boolean): Confirmer {
  return {
    confirm: async () => confirmed,
    confirmWithOutcome: async () => (confirmed ? "confirmed" : "unsupported"),
    confirmAnswer: async () => (confirmed ? { confirmed: true } : { confirmed: false, reason: "unsupported" }),
  };
}

async function skillCommand(config: ResolvedConfig, args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      file: { type: "string", multiple: true },
      instruction: { type: "string" },
      out: { type: "string" },
      "confirm-flagged": { type: "boolean" },
    },
  });
  const [sub, id, extra] = positionals;
  const deps = { ...mcpDepsFromConfig(config), confirmer: cliConfirmer(values["confirm-flagged"] === true) };
  switch (sub) {
    case "search":
      return printResult(io, await skillSearch(deps, id === undefined ? {} : { text: id }));
    case "add":
      if (!id) break;
      return printResult(io, await skillAdd(deps, { id }));
    case "run":
      if (!id) break;
      return printResult(
        io,
        await skillRun(deps, { id, files: values.file ?? [], ...(values.instruction !== undefined ? { instruction: values.instruction } : {}), ...(values.out !== undefined ? { outputDir: values.out } : {}) }),
      );
    case "rate":
      if (!id || extra === undefined) break;
      return printResult(io, await skillRate(deps, { id, rating: Number(extra) }));
  }
  io.err(`usage: ${BRAND.name} skill search [text] | add <id> | run <id> --file <path> | rate <id> <1-5>`);
  return 2;
}

async function walletCommand(config: ResolvedConfig, args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { account: { type: "string" }, "key-type": { type: "string" }, "per-call": { type: "string" }, daily: { type: "string" } },
  });
  const sub = positionals[0];
  if (sub === undefined) {
    const { mirror } = chainReadsFromConfig(config);
    return showWallets(config, {
      accountInfo: async (idOrAddress) => {
        const a = await mirror.getAccount(idOrAddress);
        return a === null ? null : { account: a.account, balanceTinybars: a.balanceTinybars, tokens: a.tokens };
      },
      log: io.out,
    });
  }
  if (sub === "import-owner") {
    const keyType = values["key-type"] ?? "ecdsa";
    if (keyType !== "ecdsa" && keyType !== "ed25519") {
      io.err("--key-type is ecdsa or ed25519");
      return 2;
    }
    return importOwner(config, await io.readStdin(), values.account ?? null, keyType, io.out);
  }
  if (sub === "caps") return setCaps(config, { ...(values["per-call"] !== undefined ? { perCall: values["per-call"] } : {}), ...(values.daily !== undefined ? { daily: values.daily } : {}) }, io.out);
  io.err(`usage: ${BRAND.name} wallet [import-owner [--account 0.0.x] < key-file | caps --per-call <usdc> --daily <usdc>]`);
  return 2;
}

export async function main(argv: string[], io: Io = defaultIo): Promise<number> {
  const [command, ...args] = argv;
  if (command === undefined || command === "help" || command === "--help" || command === "-h") {
    io.out(helpText());
    return 0;
  }
  if (!COMMANDS.some((c) => c.name === command)) {
    io.err(`${BRAND.name}: unknown command "${command}". Run "${BRAND.name} help".`);
    return 1;
  }
  let config: ResolvedConfig;
  try {
    config = await resolveConfig({ env: io.env });
  } catch (error) {
    io.err(`${BRAND.name}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  try {
    switch (command) {
      case "init": {
        const { values } = parseArgs({
          args,
          options: { "dry-run": { type: "boolean" }, "no-demo-credit": { type: "boolean" }, "skip-opencode": { type: "boolean" }, "skip-plugin": { type: "boolean" } },
        });
        const { mirror } = chainReadsFromConfig(config);
        const report = await runInit(
          {
            config,
            env: io.env,
            run: commandRunner(io.env),
            fetch: globalThis.fetch,
            mirrorGetJson: (path) => mirror.getJson(path),
            completeAccount: completeWithHederaSdk,
            checkGateway: (current) => gatewayProof(current),
            discover: async (current, write) => discoverMachines(current, { fetch: globalThis.fetch, env: io.env, write }),
            log: io.out,
          },
          {
            dryRun: values["dry-run"] === true,
            demoCredit: values["no-demo-credit"] !== true,
            configureOpenCode: values["skip-opencode"] !== true,
            installPlugin: values["skip-plugin"] !== true,
          },
        );
        return report.dryRun || report.account.state === "completed" || report.account.state === "already-complete" ? 0 : 1;
      }
      case "up": {
        const { values } = parseArgs({ args, options: { port: { type: "string" } } });
        config = await prepareMachines(config, io);
        const port = values.port !== undefined ? Number(values.port) : config.bridgePort;
        const tty = process.stdout.isTTY === true && io === defaultIo;
        const running = await startBridge(config, {
          port,
          log: io.out,
          ...(tty ? { statusLine: (line: string) => void process.stdout.write(`\r\x1b[2K  ${line}`) } : {}),
        });
        await new Promise<void>((resolve) => {
          const stop = () => resolve();
          process.once("SIGINT", stop);
          process.once("SIGTERM", stop);
        });
        await running.close();
        return 0;
      }
      case "mcp":
        await runMcpStdio(config);
        return 0;
      case "claude": {
        const split = args.indexOf("--");
        const own = split === -1 ? args : args.slice(0, split);
        const passThrough = split === -1 ? [] : args.slice(split + 1);
        const { values } = parseArgs({ args: own, options: { "disable-betas": { type: "boolean" } } });
        return runClaude(config, passThrough, launchDeps(config, io), { disableBetas: values["disable-betas"] === true });
      }
      case "opencode": {
        const split = args.indexOf("--");
        if (split === -1 && args.length > 0) {
          io.err(`usage: ${BRAND.name} opencode [-- <opencode arguments>]`);
          return 2;
        }
        return runOpenCode(config, split === -1 ? [] : args.slice(split + 1), { ...launchDeps(config, io), run: commandRunner(io.env) });
      }
      case "skill":
        return skillCommand(config, args, io);
      case "wallet":
        return walletCommand(config, args, io);
      case "leaks":
        return showLeaks(config, { fetch: globalThis.fetch, log: io.out });
    }
  } catch (error) {
    io.err(`${BRAND.name} ${command}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  return 1;
}
