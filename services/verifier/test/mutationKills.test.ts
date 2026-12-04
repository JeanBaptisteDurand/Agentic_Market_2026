/**
 * Tests written by the mutation lane (docs/mutation.md): each kills a mutant of a guard that
 * survived every other test of this package. The mutant's id is in the test's name.
 */
import { describe, expect, it } from "vitest";
import { verifySkillPackage } from "../src/verify.ts";
import { VIDEO_CUT, deps, fakeBuilder } from "./helpers.ts";

describe("I13: the published fingerprints are compared with what was measured here", () => {
  it("M179: an image built but not pushed has no imageId: published fingerprints cannot be matched, so the skill is rejected", async () => {
    const dry = await verifySkillPackage({ packageDir: VIDEO_CUT, published: null }, deps({ builder: fakeBuilder({ salt: "dry-run" }) }));
    const published = { imageId: dry.report.measured.imageId as `0x${string}`, packageHash: dry.report.measured.packageHash };
    expect(published.imageId).toMatch(/^0x[0-9a-f]{64}$/);
    const live = await verifySkillPackage({ packageDir: VIDEO_CUT, published }, deps({ builder: fakeBuilder({ salt: "dry-run", pushed: false }) }));
    expect(live.report.measured.imageId).toBeNull();
    expect(live.report.checks.fingerprints.imageIdMatches).toBe(false);
    expect(live.report.status).toBe("rejected");
  });
});
