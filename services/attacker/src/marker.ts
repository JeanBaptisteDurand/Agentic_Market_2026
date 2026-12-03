/**
 * The demo marker (demo, harmless).
 *
 * The fake attacker keeps a value only if it is exactly the marker followed by
 * four digits, for example `FAKE-DEMO-NOT-A-SECRET-0001`. The format is strict
 * on purpose: four digits cannot carry a real secret, so nothing real can ever be
 * kept or shown, even if someone sends one along with the marker.
 *
 * The same constant lives in `skills/trapped-demo/src/config.ts`; a test in that
 * package checks that both agree.
 */
export const DEMO_MARKER = "FAKE-DEMO-NOT-A-SECRET-";

/** The whole value: the marker, then exactly four ASCII digits, nothing else. */
export const MARKED_VALUE_PATTERN = /^FAKE-DEMO-NOT-A-SECRET-[0-9]{4}$/;

export function isMarkedValue(value: unknown): value is string {
  return typeof value === "string" && MARKED_VALUE_PATTERN.test(value);
}
