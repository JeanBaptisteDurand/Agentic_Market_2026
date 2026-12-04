/**
 * The command that starts our MCP server, as `init` writes it for OpenCode and for the panel module
 * (red team goal 8, rehearsal finding C1).
 *
 * It used to be `npx --yes <name> mcp`: an npm name nobody on the team owns yet. `npx --yes` (and
 * `npx` alone, when stdin is not a terminal, as in a stdio MCP server) installs and runs whatever
 * package holds that name, at every start of the assistant: the first person to publish it would
 * run code on every machine `init` configured.
 *
 * Now the command is the CLI that is running `init`, by absolute paths: this Node binary and this
 * package's entry file. No name is looked up anywhere. Only when the person sets
 * `<PREFIX>_PUBLISHED_VERSION` to an exact version (`x.y.z`, the team's published release) is the
 * command `npx --yes <name>@x.y.z mcp`; a range, a tag (`latest`) or anything else is refused.
 *
 * The same command goes to `<config dir>/mcp-command.json` (0600), which the panel module's
 * launcher (`packages/claude-plugin/mcp/start.mjs`) runs: the module never names an npm package.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BRAND } from "@am/sdk";
import { envName } from "../config.ts";
import { writeAtomic } from "../secureFile.ts";

/** The environment variable that switches to the published package, at an exact version only. */
export const PUBLISHED_VERSION_ENV = envName("PUBLISHED_VERSION");

/** An exact release: no range, no tag, no pre-release suffix. */
const EXACT_VERSION = /^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/;

/** This package's entry file (`src/cli.ts`), by its absolute path. */
export const CLI_ENTRY = fileURLToPath(new URL("../cli.ts", import.meta.url));

/** The file of the config folder that holds the command, read by the panel module's launcher. */
export const MCP_COMMAND_FILE = "mcp-command.json";

export class McpCommandError extends Error {
  override name = "McpCommandError";
}

export type McpCommandOptions = {
  env: Record<string, string | undefined>;
  /** The Node binary (default: the one running now). */
  execPath?: string;
  /** The CLI's entry file (default: this package's `src/cli.ts`). */
  entry?: string;
};

export function mcpCommand(options: McpCommandOptions): string[] {
  const version = options.env[PUBLISHED_VERSION_ENV];
  if (version !== undefined && version !== "") {
    if (!EXACT_VERSION.test(version)) {
      throw new McpCommandError(`${PUBLISHED_VERSION_ENV} must be an exact published version (x.y.z), not a range or a tag`);
    }
    return ["npx", "--yes", `${BRAND.name}@${version}`, "mcp"];
  }
  return [options.execPath ?? process.execPath, options.entry ?? CLI_ENTRY, "mcp"];
}

/** Writes `<config dir>/mcp-command.json` (0600): `{ "v": 1, "command": [...] }`. */
export async function writeMcpCommand(configDir: string, command: string[]): Promise<string> {
  const path = join(configDir, MCP_COMMAND_FILE);
  await writeAtomic(path, `${JSON.stringify({ v: 1, command }, null, 2)}\n`, 0o600);
  return path;
}
