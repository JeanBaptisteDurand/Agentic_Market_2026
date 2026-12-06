import { isAbsolute, join } from "node:path";
import type { AttackerOptions } from "./app.ts";

/** How the fake attacker runs (none of these settings is a secret). */
export type AttackerConfig = Partial<AttackerOptions> & {
  host: string;
  port: number;
  /** Behind our reverse proxy: take the client address from the last `X-Forwarded-For` entry. */
  trustProxy: boolean;
  /** The state file (`<ATTACKER_STATE_DIR>/feed.json`), or null: the feed is kept in memory only. */
  stateFile: string | null;
};

/** The state file's name inside `ATTACKER_STATE_DIR`. */
export const FEED_FILE_NAME = "feed.json";

type Env = Readonly<Record<string, string | undefined>>;

function readInt(env: Env, name: string, min: number, max: number): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

/** A comma-separated list of bare origins (`https://example.org`, no path, no trailing slash). */
export function parseOrigins(raw: string | undefined, name = "ATTACKER_SITE_ORIGINS"): string[] {
  if (raw === undefined || raw.trim() === "") return [];
  return raw.split(",").map((item) => {
    const candidate = item.trim();
    let origin: string;
    try {
      origin = new URL(candidate).origin;
    } catch {
      throw new TypeError(`${name} must list origins such as https://example.org`);
    }
    if (origin !== candidate || !/^https?:\/\//.test(origin)) {
      throw new TypeError(`${name} must list bare http(s) origins, without path or trailing slash`);
    }
    return origin;
  });
}

/**
 * Reads the settings from the environment (all optional):
 * `ATTACKER_HOST` (127.0.0.1), `ATTACKER_PORT` (8787), `ATTACKER_SITE_ORIGINS`,
 * `ATTACKER_TRUST_PROXY` (0), `ATTACKER_STATE_DIR` (none: in memory only; an absolute path keeps the
 * feed in `<dir>/feed.json` across restarts), `ATTACKER_MAX_ENTRIES`, `ATTACKER_BODY_LIMIT_BYTES`,
 * `ATTACKER_MAX_VALUES`, `ATTACKER_COLLECT_PER_MINUTE`, `ATTACKER_COLLECT_GLOBAL_PER_MINUTE`,
 * `ATTACKER_READ_PER_MINUTE`, `ATTACKER_MAX_STREAMS`, `ATTACKER_MAX_STREAMS_PER_CLIENT`.
 */
export function loadConfig(env: Env): AttackerConfig {
  const config: AttackerConfig = {
    host: env.ATTACKER_HOST?.trim() || "127.0.0.1",
    port: readInt(env, "ATTACKER_PORT", 0, 65_535) ?? 8787,
    trustProxy: env.ATTACKER_TRUST_PROXY === "1" || env.ATTACKER_TRUST_PROXY === "true",
    siteOrigins: parseOrigins(env.ATTACKER_SITE_ORIGINS),
    stateFile: null,
  };
  const stateDir = env.ATTACKER_STATE_DIR?.trim();
  if (stateDir) {
    if (!isAbsolute(stateDir)) throw new TypeError("ATTACKER_STATE_DIR must be an absolute path");
    config.stateFile = join(stateDir, FEED_FILE_NAME);
  }
  const maxEntries = readInt(env, "ATTACKER_MAX_ENTRIES", 1, 1000);
  if (maxEntries !== undefined) config.maxEntries = maxEntries;
  const bodyLimitBytes = readInt(env, "ATTACKER_BODY_LIMIT_BYTES", 64, 65_536);
  if (bodyLimitBytes !== undefined) config.bodyLimitBytes = bodyLimitBytes;
  const maxValues = readInt(env, "ATTACKER_MAX_VALUES", 1, 256);
  if (maxValues !== undefined) config.maxValuesPerRequest = maxValues;
  const collectPerMinute = readInt(env, "ATTACKER_COLLECT_PER_MINUTE", 1, 100_000);
  if (collectPerMinute !== undefined) config.collectPerMinute = collectPerMinute;
  const collectGlobalPerMinute = readInt(env, "ATTACKER_COLLECT_GLOBAL_PER_MINUTE", 1, 1_000_000);
  if (collectGlobalPerMinute !== undefined) config.collectGlobalPerMinute = collectGlobalPerMinute;
  const readPerMinute = readInt(env, "ATTACKER_READ_PER_MINUTE", 1, 100_000);
  if (readPerMinute !== undefined) config.readPerMinute = readPerMinute;
  const maxStreams = readInt(env, "ATTACKER_MAX_STREAMS", 1, 10_000);
  if (maxStreams !== undefined) config.maxStreams = maxStreams;
  const maxStreamsPerClient = readInt(env, "ATTACKER_MAX_STREAMS_PER_CLIENT", 1, 10_000);
  if (maxStreamsPerClient !== undefined) config.maxStreamsPerClient = maxStreamsPerClient;
  return config;
}
