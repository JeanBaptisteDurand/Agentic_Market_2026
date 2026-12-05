/** The commands of the CLI (spec S3). Each one is implemented in its own module. */
export const COMMANDS = [
  { name: "init", summary: "set up the wallet, the coding agent and the panel module" },
  { name: "up", summary: "start the local bridge on 127.0.0.1" },
  { name: "mcp", summary: "run the MCP server (stdio)" },
  { name: "opencode", summary: "start OpenCode through the bridge (starts the bridge if needed)" },
  { name: "claude", summary: "start Claude Code through the bridge (starts the bridge if needed)" },
  { name: "skill", summary: "search, install and run sealed skills" },
  { name: "wallet", summary: "show the wallets (never the keys)" },
  { name: "leaks", summary: "show the leak counter" },
] as const;

export type { BridgeRuntime, RunningBridge } from "./bridge/up.ts";
export type { ConfirmOutcome, Confirmer } from "./mcp/confirm.ts";
export type { ResolvedConfig } from "./config.ts";
