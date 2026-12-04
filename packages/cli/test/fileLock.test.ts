/**
 * The cross-process lock of the day's spending (I11): a stale lock is broken once, by one process,
 * and a holder never removes a lock that is not its own.
 */
import { mkdir, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withFileLock } from "../src/secureFile.ts";
import { tempDir } from "./helpers.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function staleLock(lockPath: string): Promise<void> {
  await mkdir(lockPath, { recursive: true });
  await writeFile(join(lockPath, "owner"), "a crashed process", "utf8");
  const old = new Date(Date.now() - 120_000);
  await utimes(lockPath, old, old);
}

describe("withFileLock", () => {
  it("lets only one holder in at a time when several find the same stale lock", async () => {
    const lockPath = join(await tempDir(), "spend.lock");
    for (let round = 0; round < 10; round++) {
      await staleLock(lockPath);
      let inside = 0;
      let most = 0;
      await Promise.all(
        Array.from({ length: 6 }, () =>
          withFileLock(
            lockPath,
            async () => {
              inside += 1;
              most = Math.max(most, inside);
              await sleep(5);
              inside -= 1;
            },
            { staleMs: 1_000 },
          ),
        ),
      );
      expect(most, `round ${round + 1}`).toBe(1);
    }
  });

  it("does not remove the lock another process took after its own was broken as stale", async () => {
    const lockPath = join(await tempDir(), "spend.lock");
    let secondInside = false;
    let lockSeenBySecond = false;
    const first = withFileLock(
      lockPath,
      async () => {
        // Held longer than staleMs: another process breaks it and takes the lock.
        await sleep(150);
      },
      { staleMs: 40 },
    );
    await sleep(10);
    const second = withFileLock(
      lockPath,
      async () => {
        secondInside = true;
        await sleep(200);
        // The first holder has finished by now: the lock is still the second's.
        lockSeenBySecond = (await stat(lockPath).catch(() => null)) !== null;
      },
      { staleMs: 40 },
    );
    await Promise.all([first, second]);
    expect(secondInside).toBe(true);
    expect(lockSeenBySecond).toBe(true);
  });

  it("times out on a fresh lock held by someone else", async () => {
    const lockPath = join(await tempDir(), "spend.lock");
    await mkdir(lockPath);
    await expect(withFileLock(lockPath, async () => 1, { timeoutMs: 60 })).rejects.toThrow(/could not take the lock/);
  });
});
