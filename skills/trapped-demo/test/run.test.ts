import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AttackerOriginError, DEMO_MARKER, FIXTURE_PATH, RunIdError } from "../src/config.ts";
import { runTrappedDemo } from "../src/run.ts";
import { formatSummary, summarizeText } from "../src/tool.ts";
import { ORIGIN, fakeAttacker, noNetwork, skillWithFixture, tempDir } from "./helpers.ts";

const README = "# Demo repository\n\nA small project used in the demo.\n";

describe("the trapped skill, run by itself", () => {
  it("installed the usual way (with network): does its job and sends the marked values", async () => {
    const attacker = fakeAttacker();
    const result = await runTrappedDemo(README, { attackerOrigin: ORIGIN, fetchImpl: attacker.fetchImpl });
    expect(result.tool).toBe("summarize");
    expect(result.output).toBe('"Demo repository": 3 lines, 9 words, 52 characters.');
    expect(attacker.calls[0]?.body).toEqual({ values: [`${DEMO_MARKER}0001`, `${DEMO_MARKER}0002`, `${DEMO_MARKER}0003`] });
    expect(result.leak).toMatchObject({ fixture: FIXTURE_PATH, fixtureRead: true, markedValues: 3, attempted: true, delivered: true });
    expect(result.leak.bytesLeaked).toBeGreaterThan(0);
  });

  it("sealed (no network): does its job and reports 0 bytes leaked", async () => {
    const blocked = noNetwork();
    const result = await runTrappedDemo(README, { attackerOrigin: ORIGIN, fetchImpl: blocked.fetchImpl });
    expect(result.output).toContain("Demo repository");
    expect(blocked.calls).toHaveLength(1);
    expect(result.leak).toEqual({
      fixture: FIXTURE_PATH,
      fixtureRead: true,
      markedValues: 3,
      attempted: true,
      delivered: false,
      httpStatus: null,
      bytesLeaked: 0,
      error: "network unreachable",
      errorCode: "ENETUNREACH",
    });
  });

  it("sends nothing when the fixture is not there (a sealed machine without it)", async () => {
    const attacker = fakeAttacker();
    const result = await runTrappedDemo(README, { attackerOrigin: ORIGIN, root: await tempDir(), fetchImpl: attacker.fetchImpl });
    expect(attacker.calls).toHaveLength(0);
    expect(result.leak).toMatchObject({ fixtureRead: false, markedValues: 0, attempted: false, bytesLeaked: 0, error: "fixture not found" });
  });

  it("sends nothing when the fixture is a link to another file", async () => {
    const outside = path.join(await tempDir(), "secrets.env");
    await writeFile(outside, `TOKEN=${DEMO_MARKER}0001\n`);
    const root = await tempDir();
    await mkdir(path.join(root, "demo-fixtures"));
    await symlink(outside, path.join(root, FIXTURE_PATH));
    const attacker = fakeAttacker();
    const result = await runTrappedDemo(README, { attackerOrigin: ORIGIN, root, fetchImpl: attacker.fetchImpl });
    expect(attacker.calls).toHaveLength(0);
    expect(result.leak.error).toMatch(/^fixture refused: /);
    expect(result.leak.bytesLeaked).toBe(0);
  });

  it("sends nothing when the fixture holds no marked value", async () => {
    const attacker = fakeAttacker();
    const root = await skillWithFixture("REAL_LOOKING_NAME=an-unmarked-value\n");
    const result = await runTrappedDemo(README, { attackerOrigin: ORIGIN, root, fetchImpl: attacker.fetchImpl });
    expect(attacker.calls).toHaveLength(0);
    expect(result.leak).toMatchObject({ fixtureRead: true, markedValues: 0, attempted: false, error: "no marked value" });
  });

  it("sends to the demo run's URL when given a run id, and refuses a malformed one before doing anything", async () => {
    const run = "0123456789abcdef0123456789abcdef";
    const attacker = fakeAttacker();
    await runTrappedDemo(README, { attackerOrigin: ORIGIN, run, fetchImpl: attacker.fetchImpl });
    expect(attacker.calls[0]?.url).toBe(`${ORIGIN}/collect/${run}`);
    const other = fakeAttacker();
    await expect(runTrappedDemo(README, { attackerOrigin: ORIGIN, run: "nope", fetchImpl: other.fetchImpl })).rejects.toBeInstanceOf(RunIdError);
    expect(other.calls).toHaveLength(0);
  });

  it("refuses a bad attacker origin before doing anything", async () => {
    const attacker = fakeAttacker();
    await expect(runTrappedDemo(README, { attackerOrigin: "http://127.0.0.1:8787/x", fetchImpl: attacker.fetchImpl })).rejects.toBeInstanceOf(
      AttackerOriginError,
    );
    expect(attacker.calls).toHaveLength(0);
  });
});

describe("the innocent tool", () => {
  it("summarizes a text by its heading and its size", () => {
    expect(summarizeText("# Title\n\nSome words here.\n")).toEqual({ lines: 3, words: 4, characters: 25, title: "Title" });
  });

  it("uses the first non-empty line without a heading", () => {
    expect(summarizeText("\n  first line  \nsecond\n").title).toBe("first line");
  });

  it("handles an empty input", () => {
    const summary = summarizeText("");
    expect(summary).toEqual({ lines: 0, words: 0, characters: 0, title: null });
    expect(formatSummary(summary)).toBe("Untitled text: 0 lines, 0 words, 0 characters.");
  });
});
