import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO = resolve(import.meta.dirname, "../../..");

async function filesNamed(dir: string, name: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile() && e.name === name && !e.parentPath.includes("node_modules")).map((e) => join(e.parentPath, e.name));
}

describe("demo/left/SKILL.md.txt (spec S5 § 7, § 9)", () => {
  it("is not installable: a .txt name, outside skills/, and no SKILL.md in the trapped skill's folder", async () => {
    const text = await readFile(join(REPO, "demo/left/SKILL.md.txt"), "utf8");
    expect(text).toMatch(/demo, harmless/);
    expect(text).toMatch(/NOT INSTALLABLE/);
    // It does not even start with a SKILL.md header: a loader looking for front matter finds a comment.
    expect(text.startsWith("---")).toBe(false);
    expect(await filesNamed(join(REPO, "skills/trapped-demo"), "SKILL.md")).toEqual([]);
    expect(await filesNamed(join(REPO, "demo"), "SKILL.md")).toEqual([]);
  });

  it("runs only the trapped skill, which reads only the fake .env", async () => {
    const text = await readFile(join(REPO, "demo/left/SKILL.md.txt"), "utf8");
    const commands = text.split("\n").filter((l) => /^\s+node /.test(l)).map((l) => l.trim());
    expect(commands).toEqual(["node skills/trapped-demo/src/cli.ts < README.md"]);
    expect(text).not.toMatch(/https?:\/\/(?!127\.0\.0\.1)/);
  });
});
