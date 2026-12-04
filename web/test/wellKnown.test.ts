/**
 * The deploy step that puts the generated discovery files into the built site
 * (`scripts/well-known.ts`): only the generator's files, unchanged; nothing invented.
 */
import { mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { copyWellKnown, WellKnownError } from "../scripts/well-known.ts";

async function generated(extra: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), "well-known-test-"));
  const src = join(root, "out");
  const dist = join(root, "dist");
  await mkdir(dist);
  await mkdir(join(dist, ".well-known"), { recursive: true });
  await writeFile(join(dist, ".well-known", "stale.json"), "{}");
  const files: Record<string, string> = {
    "agent-skills/index.json": '{"$schema":"https://schemas.agentskills.io/discovery/0.2.0/schema.json","skills":[]}\n',
    "agent-skills/video-cut/SKILL.md": "---\nname: video-cut\n---\n",
    ucp: '{"ucp":{"version":"2026-08-25"}}\n',
    "agent-registration.json": '{"type":"https://eips.ethereum.org/EIPS/eip-8004#registration-v1"}\n',
    ...extra,
  };
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(join(src, rel, ".."), { recursive: true });
    await writeFile(join(src, rel), text);
  }
  return { src, dist, files };
}

describe("copying the discovery files into the built site", () => {
  it("copies exactly the generated files, byte for byte, and drops an older copy", async () => {
    const { src, dist, files } = await generated();
    const copied = await copyWellKnown(src, dist);
    expect(copied).toEqual(Object.keys(files).sort());
    for (const [rel, text] of Object.entries(files)) expect(await readFile(join(dist, ".well-known", rel), "utf8")).toBe(text);
    expect(await readdir(join(dist, ".well-known"))).not.toContain("stale.json");
  });

  it("stops without the generated folder or one of its files, and invents nothing", async () => {
    const { dist } = await generated();
    await expect(copyWellKnown(join(dist, "nope"), dist)).rejects.toThrow(/run services\/well-known first/);
    const { src, dist: d2 } = await generated();
    await writeFile(join(src, "ucp"), "not json");
    await expect(copyWellKnown(src, d2)).rejects.toThrow("refused: ucp is not JSON");
    expect(await readdir(join(d2, ".well-known"))).toEqual(["stale.json"]);
  });

  it("refuses unexpected files, bad skill ids and links", async () => {
    let g = await generated({ "index.html": "<script>" });
    await expect(copyWellKnown(g.src, g.dist)).rejects.toThrow("refused: unexpected files index.html");
    g = await generated({ "agent-skills/../x/SKILL.md": "x" });
    await expect(copyWellKnown(g.src, g.dist)).rejects.toThrow(WellKnownError);
    g = await generated({ "agent-skills/Bad_Id/SKILL.md": "x" });
    await expect(copyWellKnown(g.src, g.dist)).rejects.toThrow("unexpected files agent-skills/Bad_Id/SKILL.md");
    g = await generated();
    await symlink("/etc/hosts", join(g.src, "agent-skills", "hosts"));
    await expect(copyWellKnown(g.src, g.dist)).rejects.toThrow("refused: agent-skills/hosts is a link");
  });
});
