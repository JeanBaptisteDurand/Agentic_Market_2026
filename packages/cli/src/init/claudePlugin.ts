/**
 * Installing the panel module (spec S3 § 1 step 9, spec S7 § 3.3) with the coding assistant's
 * own CLI, without touching the person's global settings: `plugin marketplace add`, then
 * `plugin install <name>@<marketplace>`. The module carries the MCP server, so `mcp add` is
 * never used (the tools would be listed twice).
 */
import { BRAND } from "@am/sdk";
import type { RunCommand, Version } from "./exec.ts";

/** The coding assistant's command line. */
export const ASSISTANT_BIN = "claude";

/** The marketplace's name in `.claude-plugin/marketplace.json` and the module's name: both `BRAND.name`. */
export const MARKETPLACE_NAME = BRAND.name;
export const PLUGIN_NAME = BRAND.name;

export function installCommands(marketplace: string): string[][] {
  return [
    [ASSISTANT_BIN, "plugin", "marketplace", "add", marketplace],
    [ASSISTANT_BIN, "plugin", "install", `${PLUGIN_NAME}@${MARKETPLACE_NAME}`],
  ];
}

export const AFTER_INSTALL = [
  "In an open session, type /reload-plugins (or start a new session).",
  "For the side panel, type /tui fullscreen once.",
  `Then /${BRAND.name} opens the Online agents panel.`,
];

export type PluginInstallResult = { status: "installed" | "skipped" | "failed"; lines: string[] };

const already = (text: string) => /already/i.test(text);

export async function installPanelModule(run: RunCommand, options: { version: Version | null; marketplace: string }): Promise<PluginInstallResult> {
  const commands = installCommands(options.marketplace);
  const manual = commands.map((c) => `  ${c.join(" ")}`);
  if (options.version === null) {
    return { status: "skipped", lines: ["Claude Code not found: install it, then run:", ...manual] };
  }
  const [addCommand, installCommand] = commands as [string[], string[]];
  const add = await run(addCommand[0] as string, addCommand.slice(1), { timeoutMs: 120_000 });
  if (add.code !== 0 && !already(`${add.stdout}${add.stderr}`)) {
    return { status: "failed", lines: ["Adding the marketplace failed; run it yourself:", ...manual] };
  }
  const install = await run(installCommand[0] as string, installCommand.slice(1), { timeoutMs: 120_000 });
  if (install.code !== 0 && !already(`${install.stdout}${install.stderr}`)) {
    return { status: "failed", lines: ["Installing the module failed; run it yourself:", ...manual] };
  }
  return { status: "installed", lines: [`Claude Code module ${PLUGIN_NAME} installed (panel, MCP server, skills).`, ...AFTER_INSTALL] };
}
