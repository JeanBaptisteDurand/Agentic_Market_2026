/**
 * `skill_run`'s `credits.json` under concurrency (security review 2, goal 1, "What remains": "two
 * `skill_run` of the same skill at once can lose one kept credit"). The file was read, changed and
 * written back with no lock: two runs that each kept their credit at the same moment both read the
 * old list and wrote their own, and the last write erased the other's credit (one call's price).
 * Now every change of the file is one step under a lock folder next to it (`withFileLock`, bounded
 * wait, a crashed holder's lock broken once stale); the file stays 0600 and a link is still replaced,
 * never written through.
 *
 * On the code before the fix: 12 keeps at once left 1 credit (not 12); a take and a keep at once lost
 * the kept credit; two takes at once both got the same credit.
 */
import { chmod, lstat, mkdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configPath } from "../src/config.ts";
import { keepCredit, takeKeptCredit, type SkillToolDeps } from "../src/mcp/skills.ts";
import { tempDir } from "./helpers.ts";

const MACHINE = "0x00000000000000000000000000000000000c0ffe";
const PAYER = "0x5b38da6a701c568545dcfcb03fcb875f56beddc4";
const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const target = { id: "echo-skill", version: "1.0.0", machine: { address: MACHINE } };
const credit = (n: number) => ({ token: `token-${String(n).padStart(3, "0")}.sig`, expiresAt: new Date(NOW + 86_400_000).toISOString() });

async function setup() {
  const configDir = join(await tempDir(), "cfg");
  const deps = { config: { configDir }, now: () => NOW } as unknown as SkillToolDeps;
  const file = join(configPath(configDir, "skills"), "echo-skill", "credits.json");
  const stored = async () => (JSON.parse(await readFile(file, "utf8")) as { credits: Array<{ token: string }> }).credits.map((c) => c.token).sort();
  return { deps, file, stored, configDir };
}

describe("credits.json under concurrent skill_run calls", () => {
  it("credits kept by many runs at once are all kept", async () => {
    const s = await setup();
    await Promise.all(Array.from({ length: 12 }, (_, i) => keepCredit(s.deps, target, credit(i), PAYER)));
    expect(await s.stored()).toEqual(Array.from({ length: 12 }, (_, i) => credit(i).token));
    expect((await lstat(s.file)).mode & 0o777).toBe(0o600);
  });

  it("a run taking a kept credit while another keeps its own: both credits are accounted for", async () => {
    for (let round = 0; round < 5; round++) {
      const s = await setup();
      await keepCredit(s.deps, target, credit(1), PAYER);
      const [taken] = await Promise.all([takeKeptCredit(s.deps, target, PAYER), keepCredit(s.deps, target, credit(2), PAYER)]);
      expect(taken).not.toBeNull();
      // whichever ran first, nothing is lost: the taken one is out of the file, the other is in it
      const left = await s.stored();
      expect(left).toHaveLength(1);
      expect(left[0]).not.toBe(taken!.token);
      expect([credit(1).token, credit(2).token]).toContain(taken!.token);
    }
  });

  it("two runs taking at once never get the same kept credit", async () => {
    const s = await setup();
    await keepCredit(s.deps, target, credit(1), PAYER);
    const taken = await Promise.all(Array.from({ length: 6 }, () => takeKeptCredit(s.deps, target, PAYER)));
    expect(taken.filter((t) => t !== null)).toHaveLength(1);
    expect(await s.stored()).toEqual([]);
  });

  it("a lock left by a crashed run is broken once stale, and the keep goes on", async () => {
    const s = await setup();
    await keepCredit(s.deps, target, credit(1), PAYER);
    // a crashed holder: its lock is old, so the next keep breaks it and goes on
    const lock = `${s.file}.lock`;
    await mkdir(lock);
    await writeFile(join(lock, "owner"), "a crashed run");
    const old = new Date(Date.now() - 60_000);
    await utimes(lock, old, old);
    await keepCredit(s.deps, target, credit(2), PAYER);
    expect(await s.stored()).toEqual([credit(1).token, credit(2).token]);
  });

  it("still 0600, and a symlinked credits.json is replaced, its target never written", async () => {
    const s = await setup();
    await keepCredit(s.deps, target, credit(1), PAYER);
    const outside = join(s.configDir, "..", "elsewhere.json");
    await writeFile(outside, "do not touch\n", { mode: 0o644 });
    await chmod(s.file, 0o644);
    await rm(s.file);
    await symlink(outside, s.file);
    await Promise.all([keepCredit(s.deps, target, credit(2), PAYER), keepCredit(s.deps, target, credit(3), PAYER)]);
    expect(await readFile(outside, "utf8")).toBe("do not touch\n");
    const st = await lstat(s.file);
    expect(st.isSymbolicLink()).toBe(false);
    expect(st.mode & 0o777).toBe(0o600);
    expect(await s.stored()).toEqual([credit(2).token, credit(3).token]);
  });
});
