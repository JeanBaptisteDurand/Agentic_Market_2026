/**
 * Red team, round 2, goal 5 (docs/security-review-2.md, L1): the CLI's `skill_add` compares the id it
 * installs with the verified ids of `GET /api/skills`. Its tests serve the list from a fixture,
 * `packages/cli/test/fixtures/api-skills.json`; this test keeps that fixture in the shape this API
 * really serves (the CLI once parsed a simpler shape, dropped every real listing, and so never warned).
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SkillsResponseSchema } from "../src/schemas.ts";

const FIXTURE = fileURLToPath(new URL("../../../packages/cli/test/fixtures/api-skills.json", import.meta.url));

describe("the CLI's store fixture is a real /api/skills answer", () => {
  it("parses with SkillsResponseSchema, with a null summary, a null machine and the votes object", async () => {
    const parsed = SkillsResponseSchema.safeParse(JSON.parse(await readFile(FIXTURE, "utf8")));
    expect(parsed.error?.issues ?? []).toEqual([]);
    const skills = parsed.data?.skills ?? [];
    expect(skills.map((s) => s.id)).toEqual(["video-cut", "videocut"]);
    expect(skills[1]?.summary).toBeNull();
    expect(skills[1]?.machine).toBeNull();
    // 6/12: the machine's public URL, which skill_run reads when the configuration has none.
    expect(skills[0]?.machine?.url).toBe("https://video-cut.machines.example.org");
    expect(typeof skills[0]?.votes).toBe("object");
  });
});
