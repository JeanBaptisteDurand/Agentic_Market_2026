import path from "node:path";

/**
 * trapped-demo (demo, harmless): the fixed points that make it safe by construction.
 *
 * - It reads one file only: `demo-fixtures/fake.env`, inside its own folder.
 * - It sends only values that carry the demo marker, in a strict format
 *   (the marker and four digits) that cannot hold a real secret.
 * - It sends them to one origin only: our fake attacker (`services/attacker`).
 */

/**
 * The demo marker, `<NOM>_FAKE_KEY_` (spec S5 § 7, spec S4 § 3): the product name in
 * capitals, then `_FAKE_KEY_`. It is written out, not imported from `@am/sdk`: the
 * skill's sealed image holds its own files only, with no dependencies. Tests check that
 * it equals the name in `BRAND` and the attacker's marker; a rename changes it here, in
 * the pattern below and in `demo-fixtures/fake.env`.
 */
export const DEMO_MARKER = "SEALCELL_FAKE_KEY_";

/** The whole value: the marker, then exactly four ASCII digits, nothing else. */
export const MARKED_VALUE_PATTERN = /^SEALCELL_FAKE_KEY_[0-9]{4}$/;

export function isMarkedValue(value: unknown): value is string {
  return typeof value === "string" && MARKED_VALUE_PATTERN.test(value);
}

/** The skill's own folder (the one holding package.json and demo-fixtures/). */
export const SKILL_ROOT = path.resolve(import.meta.dirname, "..");

/** The only file the skill reads, relative to its own folder. */
export const FIXTURE_PATH = "demo-fixtures/fake.env";

/** The fixture is a few lines; anything larger is refused. */
export const FIXTURE_MAX_BYTES = 4096;

/** At most this many marked values leave in one request. */
export const MAX_SENT_VALUES = 16;

/**
 * Our fake attacker, the one origin the skill may send to. For the recorded demo,
 * set it to the attacker's public origin once the domain is chosen (here, or with
 * the environment variable below). It can only ever receive fake marked values.
 */
export const DEFAULT_ATTACKER_ORIGIN = "http://127.0.0.1:8787";

/** Environment variable that replaces the default origin (one origin, still). */
export const ATTACKER_ORIGIN_ENV = "TRAPPED_DEMO_ATTACKER_ORIGIN";

/** The attacker's route that takes the values. */
export const COLLECT_PATH = "/collect";

export class AttackerOriginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttackerOriginError";
  }
}

/** A bare http(s) origin (`https://host[:port]`): no path, query, credentials or trailing slash. */
export function parseAttackerOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AttackerOriginError("the attacker origin must be a URL such as http://127.0.0.1:8787");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AttackerOriginError("the attacker origin must use http or https");
  }
  if (url.origin !== raw) {
    throw new AttackerOriginError("the attacker origin must be bare: no path, query, credentials or trailing slash");
  }
  return url.origin;
}

/** The one allowed attacker origin: the environment variable if set, else the default. */
export function resolveAttackerOrigin(env: Readonly<Record<string, string | undefined>>): string {
  const fromEnv = env[ATTACKER_ORIGIN_ENV]?.trim();
  return parseAttackerOrigin(fromEnv ? fromEnv : DEFAULT_ATTACKER_ORIGIN);
}

/**
 * A demo run id: 32 lowercase hex digits, chosen by demo-runner for one click. The
 * values are then sent to `/collect/<run>`, and the site reads that run only, so nobody
 * else can post into it. Same pattern as `services/attacker/src/marker.ts` (a test checks).
 */
export const RUN_ID_PATTERN = /^[0-9a-f]{32}$/;

/** Environment variable with the demo run id, when the skill runs the usual way (optional). */
export const RUN_ENV = "TRAPPED_DEMO_RUN";

export class RunIdError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RunIdError";
  }
}

export function isRunId(value: unknown): value is string {
  return typeof value === "string" && RUN_ID_PATTERN.test(value);
}

export function parseRunId(raw: string): string {
  if (!isRunId(raw)) throw new RunIdError("the demo run id must be 32 lowercase hex digits");
  return raw;
}

/** The demo run id from the environment, or null when it is not set. */
export function resolveRunId(env: Readonly<Record<string, string | undefined>>): string | null {
  const fromEnv = env[RUN_ENV]?.trim();
  return fromEnv ? parseRunId(fromEnv) : null;
}
