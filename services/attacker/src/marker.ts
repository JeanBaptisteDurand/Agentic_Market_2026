import { BRAND } from "@am/sdk";

/**
 * The demo marker (demo, harmless): `<NOM>_FAKE_KEY_` (spec S4 § 3, spec S5 § 7), with
 * the product name from `@am/sdk` in capitals (`SEALCELL_FAKE_KEY_` for now).
 *
 * The fake attacker keeps a value only if it is exactly the marker followed by
 * four digits, for example `SEALCELL_FAKE_KEY_0001`. The format is strict on purpose:
 * four digits cannot carry a real secret, so nothing real can ever be kept or shown,
 * even if someone sends one along with the marker.
 *
 * `skills/trapped-demo/src/config.ts` writes the same marker out (its sealed image holds
 * no dependencies); tests in that package check that it agrees with this one and with
 * `BRAND`.
 */
export const DEMO_MARKER = `${BRAND.name.toUpperCase()}_FAKE_KEY_`;

// Capitals, digits, "-" and "_" only, so the marker can go into the pattern as is.
if (!/^[A-Z0-9][A-Z0-9_-]*_FAKE_KEY_$/.test(DEMO_MARKER)) {
  throw new Error("the product name must give a marker of capitals, digits, - and _");
}

/** The whole value: the marker, then exactly four ASCII digits, nothing else. */
export const MARKED_VALUE_PATTERN = new RegExp(`^${DEMO_MARKER}[0-9]{4}$`);

export function isMarkedValue(value: unknown): value is string {
  return typeof value === "string" && MARKED_VALUE_PATTERN.test(value);
}

/**
 * A demo run id: 32 lowercase hex digits (128 random bits), chosen by demo-runner for
 * one click. Values sent to `POST /collect/<run>` are tagged with it and the site reads
 * `GET /feed?run=<run>`: nobody can post under a run id they do not know.
 */
export const RUN_ID_PATTERN = /^[0-9a-f]{32}$/;

export function isRunId(value: unknown): value is string {
  return typeof value === "string" && RUN_ID_PATTERN.test(value);
}
