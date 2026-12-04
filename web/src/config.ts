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
 * - `VITE_CLI_PUBLISHED=1`: the CLI is published on npm (until then the home page says how to run it
 *   from the repository instead of offering `npx` as if it worked).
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
  cliPublished: env.VITE_CLI_PUBLISHED === "1",
} as const;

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
