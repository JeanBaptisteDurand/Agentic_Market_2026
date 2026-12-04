/**
 * Red team, goal 2, "What remains" 2 (ASCII typosquatting of skill ids): the skill page warns when
 * the skill's id looks like another verified skill's, names both creators, and links to the other;
 * the site's rule is the same as the CLI's (`skill_add` asks in that case).
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SkillListItem } from "@am/api/schemas";
import { lookAlikeSkillIds as cliLookAlikes, skillIdsLookAlike as cliClose } from "../../packages/cli/src/mcp/lookAlike.ts";
import { demoSkillDetail, demoSkills } from "../src/api/demo.ts";
import { ApiContext } from "../src/hooks.ts";
import { lookAlikeSkillIds, skillIdsLookAlike } from "../src/lib/lookAlike.ts";
import { SkillPage, SkillView, verifiedLookAlikes } from "../src/pages/Skill.tsx";
import { fakeClient } from "./fakeClient.ts";

const IDS = ["video-cut", "videocut", "video--cut", "video-cuts", "vidoe-cut", "video-cat", "vide0-cvt", "audio-cut", "summarize-pdf", "data-seller", "data-sellers", "trapped-demo", "a", "b", "ab", "abc", "x1", "v-i-d-e-o-c-u-t", "videocut-x", "v-ideocut-s", "cut-video", "video-cut-pro"];

const base = demoSkills.skills[0]!;
const listing = (id: string, status: SkillListItem["status"], account: string | null): SkillListItem => ({ ...base, id, status, creator: { ...base.creator, account } });

describe("look-alike skill ids on the site", () => {
  it("the site's rule is the CLI's: the same answer on every pair of ids, and the same list", () => {
    for (const a of IDS) {
      for (const b of IDS) expect(skillIdsLookAlike(a, b), `${a} ~ ${b}`).toBe(cliClose(a, b));
      expect(lookAlikeSkillIds(a, IDS)).toEqual(cliLookAlikes(a, IDS));
    }
    expect(skillIdsLookAlike("video-cut", "videocut")).toBe(true);
    expect(skillIdsLookAlike("video-cut", "audio-cut")).toBe(false);
    expect(skillIdsLookAlike("video-cut", "videocut-x")).toBe(true);
  });

  it("warns on a skill whose id looks like a verified one, names both creators and links to the other; only verified skills count", () => {
    const squat = { ...demoSkillDetail, id: "videocut", creator: { ...demoSkillDetail.creator, account: "0.0.6666666" } };
    const store = [listing("video-cut", "verified", "0.0.7019300"), listing("video-cuts", "flagged", "0.0.1"), squat as unknown as SkillListItem];
    expect(verifiedLookAlikes("videocut", store).map((x) => x.id)).toEqual(["video-cut"]);
    const { container } = render(<SkillView skill={squat} store={store} />);
    const text = container.textContent ?? "";
    expect(text).toContain("Its id looks like the verified skill video-cut (by account 0.0.7019300)");
    expect(text).toContain("This one, videocut, is by account 0.0.6666666");
    expect(screen.getByRole("link", { name: "video-cut" }).getAttribute("href")).toBe("/skills/video-cut");
  });

  it("no warning without a look-alike, or before the store's list is read", () => {
    const quiet = render(<SkillView skill={demoSkillDetail} store={demoSkills.skills} />);
    expect(quiet.container.textContent).not.toContain("looks like");
    quiet.unmount();
    const unread = render(<SkillView skill={{ ...demoSkillDetail, id: "videocut" }} store={null} />);
    expect(unread.container.textContent).not.toContain("looks like");
  });

  it("the page reads the store's list and shows the warning", async () => {
    const squat = { ...demoSkillDetail, id: "videocut" };
    const client = fakeClient({
      skill: async () => ({ kind: "ok", data: squat }),
      skills: async () => ({ kind: "ok", data: { ...demoSkills, skills: [listing("video-cut", "verified", "0.0.7019300")] } }),
    });
    render(
      <ApiContext.Provider value={client}>
        <SkillPage id="videocut" />
      </ApiContext.Provider>,
    );
    expect(await screen.findByText(/Its id looks like the verified skill/)).toBeTruthy();
  });
});
