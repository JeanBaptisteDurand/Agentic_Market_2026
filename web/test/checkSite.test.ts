import { describe, expect, it } from "vitest";
import { expectedFailure } from "../scripts/check-site.ts";

describe("the site check's expected failures", () => {
  it("allows only the indexer's 503 and the unpublished measurement's 404", () => {
    expect(expectedFailure("http://localhost:4173/api/fleet?owner=0.0.1", 503)).toBe(true);
    expect(expectedFailure("http://localhost:4173/measurement/results.json", 404)).toBe(true);
  });

  it("reports a missing script, font or route, and any other status", () => {
    expect(expectedFailure("http://localhost:4173/assets/index-abc.js", 404)).toBe(false);
    expect(expectedFailure("http://localhost:4173/assets/inter-latin-400.woff2", 404)).toBe(false);
    expect(expectedFailure("http://localhost:4173/api/nope", 404)).toBe(false);
    expect(expectedFailure("http://localhost:4173/api/fleet", 500)).toBe(false);
    expect(expectedFailure("http://localhost:4173/measurement/results.json", 503)).toBe(false);
    expect(expectedFailure("http://localhost:4173/demo-runner/run", 503)).toBe(false);
  });
});
