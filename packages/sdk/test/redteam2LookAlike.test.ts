/**
 * Red team, round 2, goal 5 (docs/security-review-2.md, L2): skill ids are lowercase ASCII, but some
 * ASCII sequences read as one letter in most fonts (`rn` as `m`, `vv` as `w`, `cl` as `d`, `0` as `o`,
 * `1` as `l`). Repeated, they are more than two edits apart and the rule missed them.
 */
import { describe, expect, it } from "vitest";
import { lookAlikeSkillIds, skeletonSkillId, skillIdsLookAlike } from "../src/lookAlike.ts";

describe("look-alike skill ids: ASCII sequences that read as one letter", () => {
  it("L2: flags ids that read the same once rn, vv, cl, 0 and 1 are read as m, w, d, o and l", () => {
    const cases: Array<[string, string]> = [
      ["memo-maker", "rnemo-rnaker"],
      ["swap-watch", "svvap-vvatch"],
      ["mail-sum", "rnail-surn"],
      ["word-count", "vvord-c0unt"],
      ["cloud-docs", "clouc-clocs"],
      ["minimum", "rninirnurn"],
      ["video-cut", "vicle0-cut"],
    ];
    for (const [a, b] of cases) {
      expect(skillIdsLookAlike(a, b), `${a} ~ ${b}`).toBe(true);
      expect(skillIdsLookAlike(b, a), `${b} ~ ${a}`).toBe(true);
    }
    // read the same once folded: first in the list, like an id that differs only by its dashes
    expect(lookAlikeSkillIds("rnemo-rnaker", ["memo-makers", "memo-maker"])).toEqual(["memo-maker", "memo-makers"]);
    expect(skeletonSkillId("vvord-c0unt")).toBe("wordcount");
  });

  it("keeps far ids apart, and an id is never its own look-alike", () => {
    for (const [a, b] of [
      ["memo-maker", "memo-maker"],
      ["word-count", "line-count"],
      ["video-cut", "summarize-pdf"],
      ["video-cut", "cut-video"],
    ] as const) {
      expect(skillIdsLookAlike(a, b), `${a} ~ ${b}`).toBe(false);
    }
  });
});
