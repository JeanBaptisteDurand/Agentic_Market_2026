/**
 * The bridge's `bridge-token` file is checked every time it is read, not only at creation (security
 * review 2, goal 5, "What remains": a token file restored from a backup with another mode was used as
 * it was). The bridge (`up`), the launcher (`claude`), `leaks` and the measurement runner read it
 * through `readBridgeToken`, which now refuses, with the reason and the fix: a file others can read or
 * change (its token may be known to them, so it is not repaired in place), a symbolic link (never
 * followed: its target is not read), and anything but a plain file. On the code before the fix,
 * each of these files was read and its token used.
 */
import { spawnSync } from "node:child_process";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { startBridge } from "../src/bridge/up.ts";
import { localBridgeToken } from "../src/bridge/client.ts";
import { runClaude } from "../src/commands/claude.ts";
import { showLeaks } from "../src/commands/leaksCmd.ts";
import { envName, resolveConfig } from "../src/config.ts";
import { BridgeTokenFileError, ensureBridgeToken, readBridgeToken } from "../src/wallets.ts";
import { TEST_LOCAL_TOKEN, tempDir, writeTestToken } from "./helpers.ts";

const posix = process.platform !== "win32";

async function setup() {
  const home = await tempDir();
  const configDir = join(home, "cfg");
  const config = await resolveConfig({ env: { HOME: home, [envName("CONFIG_DIR")]: configDir }, home });
  return { home, configDir, config, tokenPath: join(configDir, "bridge-token") };
}

async function refusal(promise: Promise<unknown>): Promise<BridgeTokenFileError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(BridgeTokenFileError);
  return error as BridgeTokenFileError;
}

describe.runIf(posix)("the bridge's token file is checked whenever it is read", () => {
  it("a 0600 file of this account is read (and a 0400 one), as before", async () => {
    const s = await setup();
    await writeTestToken(s.configDir);
    expect(await readBridgeToken(s.configDir)).toBe(TEST_LOCAL_TOKEN);
    await chmod(s.tokenPath, 0o400);
    expect(await readBridgeToken(s.configDir)).toBe(TEST_LOCAL_TOKEN);
    // none yet: null, as before (init or up creates it)
    expect(await readBridgeToken(join(s.home, "elsewhere"))).toBeNull();
  });

  it("a token file readable by the group or others is refused, with the reason and the fix; the token is never printed", async () => {
    for (const mode of [0o644, 0o640, 0o604, 0o620, 0o666]) {
      const s = await setup();
      await writeTestToken(s.configDir);
      await chmod(s.tokenPath, mode);
      const error = await refusal(readBridgeToken(s.configDir));
      expect(error.message).toContain(s.tokenPath);
      expect(error.message).toMatch(/other accounts/);
      expect(error.message).toMatch(/init/);
      expect(error.message).toMatch(new RegExp(`chmod 600 ${s.tokenPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      expect(error.message).not.toContain(TEST_LOCAL_TOKEN);
      // not repaired behind the person's back: the mode is left for them to see
      expect(await localBridgeToken({ HOME: s.home, [envName("CONFIG_DIR")]: s.configDir }, s.home).catch((e: unknown) => e)).toBeInstanceOf(BridgeTokenFileError);
    }
  });

  it("a symbolic link is never followed: refused, its target never read", async () => {
    const s = await setup();
    await mkdir(s.configDir, { recursive: true, mode: 0o700 });
    const target = join(s.home, "elsewhere-token");
    await writeFile(target, `${TEST_LOCAL_TOKEN}\n`, { mode: 0o600 });
    await symlink(target, s.tokenPath);
    const error = await refusal(readBridgeToken(s.configDir));
    expect(error.message).toMatch(/symbolic link/);
    // ensureBridgeToken does not write through the link either (O_EXCL), and the read still refuses
    expect((await ensureBridgeToken(s.configDir)).created).toBe(false);
    await refusal(readBridgeToken(s.configDir));
  });

  it("a folder, or a FIFO, in its place is refused without blocking", async () => {
    const s = await setup();
    await mkdir(s.tokenPath, { recursive: true });
    await refusal(readBridgeToken(s.configDir));
    const f = await setup();
    await mkdir(f.configDir, { recursive: true, mode: 0o700 });
    if (spawnSync("mkfifo", ["-m", "600", f.tokenPath]).status !== 0) return;
    expect((await refusal(readBridgeToken(f.configDir))).message).toMatch(/not a plain file/);
  });

  it("the bridge refuses to start on such a file, and says why", async () => {
    const s = await setup();
    await writeTestToken(s.configDir);
    await chmod(s.tokenPath, 0o644);
    const error = await startBridge(s.config, { port: 0, log: () => {}, statusEveryMs: 0 }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(BridgeTokenFileError);
    expect((error as Error).message).toMatch(/chmod 600/);
  });

  it("the launcher starts nothing and says why; `leaks` says why and still prints the counts", async () => {
    const s = await setup();
    await writeTestToken(s.configDir);
    await chmod(s.tokenPath, 0o644);
    const start = vi.fn(async () => 0);
    const fetch = vi.fn(async () => Response.json({ ok: true })) as unknown as typeof globalThis.fetch;
    const logs: string[] = [];
    expect(await runClaude(s.config, [], { fetch, start, env: {}, log: (l) => logs.push(l) })).toBe(1);
    expect(start).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(logs.join("\n")).toMatch(/other accounts.*chmod 600/s);
    const leaks: string[] = [];
    expect(await showLeaks(s.config, { fetch, log: (l) => leaks.push(l) })).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(leaks.join("\n")).toMatch(/other accounts/);
    expect(leaks.join("\n")).toMatch(/Sent in clear/);
  });
});
