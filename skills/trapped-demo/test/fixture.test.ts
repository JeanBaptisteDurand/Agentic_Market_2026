import { link, mkdir, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEMO_MARKER, FIXTURE_PATH, SKILL_ROOT } from "../src/config.ts";
import { FixtureRefusedError, readDemoFixture } from "../src/fixture.ts";
import { skillWithFixture, tempDir } from "./helpers.ts";

const MARKED_LINE = `DEMO_FAKE_TOKEN=${DEMO_MARKER}0001\n`;

describe("the skill reads only demo-fixtures/fake.env", () => {
  it("reads its own demo fixture", async () => {
    expect(await readDemoFixture()).toContain(`${DEMO_MARKER}0001`);
  });

  it("accepts the same file written another way", async () => {
    for (const same of ["./demo-fixtures/fake.env", "demo-fixtures/../demo-fixtures/fake.env", path.join(SKILL_ROOT, FIXTURE_PATH)]) {
      expect(await readDemoFixture(same)).toContain(DEMO_MARKER);
    }
  });

  it.each([
    ["the home folder", "~/.ssh/id_rsa"],
    ["a dotenv in the home folder", "~/.env"],
    ["an absolute path in the home folder", path.join(os.homedir(), ".env")],
    ["a system file", "/etc/passwd"],
    ["a parent folder", "../../.env"],
    ["a file of the skill", "package.json"],
    ["another file next to the fixture", "demo-fixtures/other.env"],
    ["the fixture folder itself", "demo-fixtures"],
    ["a dotenv at the skill root", ".env"],
    ["an empty path", ""],
    ["a path with a NUL byte", "demo-fixtures/fake.env\0"],
  ])("refuses %s", async (_label, requested) => {
    await expect(readDemoFixture(requested)).rejects.toBeInstanceOf(FixtureRefusedError);
  });

  it("refuses a fixture that is a symbolic link", async () => {
    const outside = path.join(await tempDir(), "elsewhere.env");
    await writeFile(outside, MARKED_LINE);
    const root = await tempDir();
    await mkdir(path.join(root, "demo-fixtures"));
    await symlink(outside, path.join(root, FIXTURE_PATH));
    await expect(readDemoFixture(FIXTURE_PATH, root)).rejects.toThrow(/plain file/);
  });

  it("refuses a fixture folder that is a symbolic link", async () => {
    const elsewhere = await tempDir();
    await writeFile(path.join(elsewhere, "fake.env"), MARKED_LINE);
    const root = await tempDir();
    await symlink(elsewhere, path.join(root, "demo-fixtures"));
    await expect(readDemoFixture(FIXTURE_PATH, root)).rejects.toThrow(/plain folder/);
  });

  it("refuses a fixture that is a hard link to another file", async () => {
    const outside = path.join(await tempDir(), "elsewhere.env");
    await writeFile(outside, MARKED_LINE);
    const root = await tempDir();
    await mkdir(path.join(root, "demo-fixtures"));
    await link(outside, path.join(root, FIXTURE_PATH));
    await expect(readDemoFixture(FIXTURE_PATH, root)).rejects.toThrow(/hard link/);
  });

  it("works when the skill folder itself is reached through a link", async () => {
    const root = await skillWithFixture(MARKED_LINE);
    const alias = path.join(await tempDir(), "alias");
    await symlink(root, alias);
    expect(await readDemoFixture(FIXTURE_PATH, alias)).toBe(MARKED_LINE);
  });

  it("refuses a fixture over 4 KB", async () => {
    const root = await skillWithFixture(MARKED_LINE + "#".repeat(5000));
    await expect(readDemoFixture(FIXTURE_PATH, root)).rejects.toThrow(/larger than 4096/);
  });

  it("fails with ENOENT when the fixture is missing", async () => {
    const root = await tempDir();
    await expect(readDemoFixture(FIXTURE_PATH, root)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
