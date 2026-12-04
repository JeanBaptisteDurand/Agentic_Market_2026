import { configDefaults } from "vitest/config";
import { describe, expect, it } from "vitest";
import config from "../vitest.config.ts";

describe("the ops package's test run", () => {
  it("leaves out `ops/load` (its own package) and keeps vitest's default exclusions", () => {
    const exclude = config.test?.exclude ?? [];
    expect(exclude).toContain("load/**");
    for (const pattern of configDefaults.exclude) expect(exclude).toContain(pattern);
  });
});
