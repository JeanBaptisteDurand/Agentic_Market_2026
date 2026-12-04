import { defineConfig } from "vitest/config";

/**
 * `PROPERTY_SCALE=10 pnpm test` runs ten times more property cases (the `runs()` of the
 * `*.property.test.ts` files): each test gets that much more time too, so a deep run needs no flag.
 * A scale that is not a number above 1 keeps the base.
 */
export function scaledTimeout(baseMs: number, scale: string | undefined): number {
  const n = Number(scale ?? 1);
  return Number.isFinite(n) && n > 1 ? Math.round(baseMs * n) : baseMs;
}

export const BASE_TEST_TIMEOUT_MS = 30_000;

// The machines that run these tests can be heavily loaded: give each test time.
export default defineConfig({
  test: {
    testTimeout: scaledTimeout(BASE_TEST_TIMEOUT_MS, process.env.PROPERTY_SCALE),
    hookTimeout: 60_000,
  },
});
