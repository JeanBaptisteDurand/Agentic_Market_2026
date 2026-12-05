/**
 * The site's settings, fixed at build time (`VITE_*`, none of them a secret):
 * - `VITE_API_BASE_URL`: the indexer, same origin by default (`/api/...`);
 * - `VITE_ATTACKER_URL`: the fake attacker of the trapped-skill demo (default `/attacker/`);
 * - `VITE_DEMO_RUNNER_URL`: the demo runner behind the "Try it" button (default `/demo-runner/`);
 * - `VITE_MEASUREMENT_URL`: the published measurement (default `/measurement/results.json`);
 * - `VITE_REPO_URL`: the public repository;
 * - `VITE_TRAPPED_VIDEO_URL`: the dated recording of the "as today" install (optional; a path on
 *   this site or an https address);
 * - `VITE_DEMO_DATA=1`: a build that shows example data, with a banner that says so;
 * - `VITE_CLI_PUBLISHED=1` with `VITE_CLI_VERSION=x.y.z`: the CLI is published on npm at that exact
 *   version. Until both are set, every command the site shows runs the CLI from a clone of the
 *   repository (`node packages/cli/src/cli.ts …`): `npx <name>` would install and run whatever package
 *   holds that npm name, which is not ours yet (red team goal 8, S8-2). Once published, the commands
 *   name the exact version (`npx <name>@x.y.z …`), never a bare name or a range.
 */
import { BRAND, HEDERA_TESTNET } from "@am/sdk";

const env = import.meta.env as Record<string, string | undefined>;

/** A same-site path (`/media/x.mp4`) or an https address without credentials; anything else is dropped. */
export function safeMediaUrl(value: string | undefined): string | null {
  if (!value) return null;
  if (/^\/(?!\/)[A-Za-z0-9._~\/-]*$/.test(value)) return value;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

const slash = (url: string): string => (url.endsWith("/") ? url : `${url}/`);

export const SITE = {
  name: BRAND.displayName,
  cli: BRAND.name,
  apiBase: (env.VITE_API_BASE_URL ?? "").replace(/\/+$/, ""),
  attackerBase: slash(env.VITE_ATTACKER_URL ?? "/attacker/"),
  demoRunnerBase: slash(env.VITE_DEMO_RUNNER_URL ?? "/demo-runner/"),
  measurementUrl: env.VITE_MEASUREMENT_URL ?? "/measurement/results.json",
  trappedVideoUrl: safeMediaUrl(env.VITE_TRAPPED_VIDEO_URL),
  repoUrl: env.VITE_REPO_URL ?? "https://github.com/JeanBaptisteDurand/Agentic_Market_2026",
  hashioUrl: HEDERA_TESTNET.hashioUrl,
  mirrorNodeUrl: HEDERA_TESTNET.mirrorNodeUrl,
  demoBuild: env.VITE_DEMO_DATA === "1",
  cliPublished: cliRelease(env) !== null,
  cliVersion: cliRelease(env),
} as const;

/** The published CLI's exact version, or null (not published, or no exact version given). */
export function cliRelease(vars: Record<string, string | undefined>): string | null {
  const version = vars.VITE_CLI_VERSION ?? "";
  return vars.VITE_CLI_PUBLISHED === "1" && /^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/.test(version) ? version : null;
}

/** The CLI's entry file in a clone of the repository. */
export const CLI_FROM_CLONE = "packages/cli/src/cli.ts";

/**
 * A command line of the CLI as the site shows it: `npx <name>@x.y.z <args>` once published at an
 * exact version, otherwise `node packages/cli/src/cli.ts <args>` (from a clone). Never `npx <name>`.
 */
export function cliCommand(args: string, version: string | null = SITE.cliVersion): string {
  return version === null ? `node ${CLI_FROM_CLONE} ${args}` : `npx ${SITE.cli}@${version} ${args}`;
}

/** The repository's pinned pnpm (`packageManager`) and the lowest Node that runs the CLI's TypeScript (`engines`). */
export const PNPM = { version: "10.26.2" } as const;

/** The hosted installer (front/public/install.sh): it clones the repository, installs the CLI, runs init and starts the assistant. */
export const INSTALLER_URL = "https://sealy-ia-harness.xyz/install.sh";
export const NODE_MIN = "22.18";

/** The two coding assistants: the id is the CLI's subcommand. */
export const ASSISTANTS = [
  { id: "opencode", label: "OpenCode" },
  { id: "claude", label: "Claude Code" },
] as const;
export type AssistantId = (typeof ASSISTANTS)[number]["id"];

/** The README's section that explains the one-line install step by step. */
export const ONE_SHOT_DOCS_URL = `${SITE.repoUrl}#how-to-try-it`;

/**
 * The one line that installs everything and starts the assistant (the same lines as Florent's front,
 * front/src/lib/brand.ts): from a fresh clone while the CLI is not published (`--filter @am/cli...`
 * installs the CLI and what it imports, at the lockfile's versions); once published at an exact
 * version, `npx <name>@x.y.z init && npx <name>@x.y.z <assistant>`.
 */
export function oneShotCommand(assistant: AssistantId, version: string | null = SITE.cliVersion): string {
  if (version !== null) return `${cliCommand("init", version)} && ${cliCommand(assistant, version)}`;
  return assistant === "opencode" ? `curl -fsSL ${INSTALLER_URL} | sh` : `curl -fsSL ${INSTALLER_URL} | sh -s -- ${assistant}`;
}

/** The MCP server's command for OpenCode's settings, in the same two forms. */
export function mcpCommandJson(version: string | null = SITE.cliVersion): string {
  return version === null ? `["node", "<your clone>/${CLI_FROM_CLONE}", "mcp"]` : `["npx", "--yes", "${SITE.cli}@${version}", "mcp"]`;
}

const DEMO_KEY = `${BRAND.name}-demo-data`;

/** Example data is shown only when asked: `?demo=1` (kept for the tab), or a demo build. */
export function demoMode(search: string = typeof location === "undefined" ? "" : location.search): boolean {
  if (SITE.demoBuild) return true;
  const asked = new URLSearchParams(search).get("demo");
  try {
    if (asked === "1") sessionStorage.setItem(DEMO_KEY, "1");
    if (asked === "0") sessionStorage.removeItem(DEMO_KEY);
    return sessionStorage.getItem(DEMO_KEY) === "1";
  } catch {
    return asked === "1";
  }
}

export function leaveDemoMode(): void {
  try {
    sessionStorage.removeItem(DEMO_KEY);
  } catch {
    // nothing kept
  }
}
