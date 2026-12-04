/** Look-alike skill ids (red team goal 2, "What remains" 2): the rule shared with the site. */
import { describe, expect, it } from "vitest";
import { editDistance, lookAlikeSkillIds, skillIdsLookAlike, squashSkillId } from "../src/mcp/lookAlike.ts";

/** The cases; the site's copy (`web/src/lib/lookAlike.ts`) is checked against this file's functions in web/test/redteamLookAlike.test.tsx. */
const LOOK_ALIKE_CASES: ReadonlyArray<[string, string, boolean]> = [
  ["video-cut", "videocut", true], // separators removed
  ["video-cut", "video--cut", true],
  ["video-cut", "video-cuts", true], // one insert
  ["video-cut", "vidoe-cut", true], // two neighbours swapped
  ["video-cut", "video-cat", true], // one replace
  ["video-cut", "vide0-cvt", true], // two replaces
  ["video-cut", "video-cut", false], // itself
  ["video-cut", "audio-cut", false], // three edits
  ["video-cut", "summarize-pdf", false],
  ["data-seller", "data-sellers", true],
  ["v-i-d-e-o-c-u-t", "video-cut", true],
  ["video-cut", "videocut-x", true], // a separator moved plus one insert: one edit once squashed
  ["video-cut", "v-ideocut-s", true],
  ["video-cut", "cut-video", false],
  ["video-cut", "video-cut-pro", false], // three edits even once squashed
  ["video-cut", "video-cut-official", false],
];

describe("look-alike skill ids", () => {
  it("is close when the same without separators, or one or two edits away; never an id and itself", () => {
    for (const [a, b, close] of LOOK_ALIKE_CASES) {
      expect(skillIdsLookAlike(a, b), `${a} ~ ${b}`).toBe(close);
      expect(skillIdsLookAlike(b, a), `${b} ~ ${a}`).toBe(close);
    }
  });

  it("counts edits with swaps of neighbours, and stops past the limit", () => {
    expect(editDistance("abc", "abc")).toBe(0);
    expect(editDistance("abc", "acb")).toBe(1);
    expect(editDistance("abc", "abcd")).toBe(1);
    expect(editDistance("abc", "xyz")).toBe(3);
    expect(editDistance("a", "abcdefgh")).toBe(3);
    expect(squashSkillId("Video-Cut")).toBe("videocut");
  });

  it("lists the look-alikes of an id, closest first", () => {
    expect(lookAlikeSkillIds("videocut", ["video-cut", "video-cuts", "summarize-pdf", "videocut"])).toEqual(["video-cut", "video-cuts"]);
    expect(lookAlikeSkillIds("summarize-pdf", ["video-cut"])).toEqual([]);
  });
});
