import { describe, expect, it } from "vitest";
import config, { BASE_TEST_TIMEOUT_MS, scaledTimeout } from "../vitest.config.ts";

describe("PROPERTY_SCALE scales the test timeout (vitest.config.ts)", () => {
  it("multiplies the base by a scale above 1, and keeps it otherwise", () => {
    expect(scaledTimeout(30_000, "10")).toBe(300_000);
    expect(scaledTimeout(30_000, "2.5")).toBe(75_000);
    for (const kept of [undefined, "", "1", "0.5", "0", "-3", "abc", "Infinity"]) expect(scaledTimeout(30_000, kept), String(kept)).toBe(30_000);
  });

  it("gives this package's tests the scaled timeout of the current run", () => {
    expect(config.test?.testTimeout).toBe(scaledTimeout(BASE_TEST_TIMEOUT_MS, process.env.PROPERTY_SCALE));
    expect(config.test?.testTimeout).toBeGreaterThanOrEqual(BASE_TEST_TIMEOUT_MS);
  });
});
