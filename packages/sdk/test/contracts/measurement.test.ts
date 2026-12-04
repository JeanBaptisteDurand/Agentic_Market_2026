import { describe, expect, it } from "vitest";
import { MeasurementSchema } from "../../src/contracts/measurement.ts";

const sample = {
  version: 1,
  publishedAt: "2026-12-05T12:00:00Z",
  task: "Add a section to the README.",
  agent: "Claude Code 2.1.333",
  model: "before: m; after: deepseek/deepseek-v4.1-flash-1017",
  repos: [
    {
      name: "gin-gonic/gin",
      url: "https://github.com/gin-gonic/gin",
      commit: "0123456789abcdef0123456789abcdef01234567",
      before: { bytesToProvider: 512000, filesSent: 12, secretsFound: 0 },
      after: { bytesInClearToUnverified: 0, bytesSealed: 530000 },
    },
  ],
  limits: ["One task per repository."],
  scriptsUrl: "https://github.com/JeanBaptisteDurand/Agentic_Market_2026/tree/main/demo/measurement",
};

describe("MeasurementSchema (version 1, moved from the site)", () => {
  it("parses a published file and drops the extra fields a writer adds", () => {
    const withExtras = { ...sample, protocol: { frozen: true }, repos: [{ ...sample.repos[0], before: { ...sample.repos[0]!.before, testKeys: 1 } }] };
    const parsed = MeasurementSchema.parse(withExtras);
    expect(parsed).toEqual(sample);
  });

  it("refuses another version, negative counts and a bad URL", () => {
    expect(MeasurementSchema.safeParse({ ...sample, version: 2 }).success).toBe(false);
    expect(MeasurementSchema.safeParse({ ...sample, scriptsUrl: "not a url" }).success).toBe(false);
    expect(MeasurementSchema.safeParse({ ...sample, repos: [{ ...sample.repos[0], after: { bytesInClearToUnverified: -1, bytesSealed: 0 } }] }).success).toBe(false);
  });
});
