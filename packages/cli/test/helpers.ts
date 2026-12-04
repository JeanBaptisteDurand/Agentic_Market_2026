/** Shared test helpers: temporary folders (never the real home) and small fakes. */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keccak256, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach } from "vitest";

const created: string[] = [];

/** A new temporary folder, removed after the test. */
export async function tempDir(prefix = "cli-test-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

afterEach(async () => {
  while (created.length > 0) {
    const dir = created.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

/**
 * A deterministic secp256k1 secret for tests, derived from a label at run time, so that no
 * key-shaped literal is ever committed. Never funded, never used on a network.
 */
export function testSecret(label: string): `0x${string}` {
  return keccak256(stringToHex(`cli test secret: ${label}`));
}

export function testAccount(label: string) {
  return privateKeyToAccount(testSecret(label));
}

/** The bridge's local token in tests (derived at run time: no token-shaped literal is committed). */
export const TEST_LOCAL_TOKEN = createHash("sha256").update("cli test: the bridge's local token").digest("hex");

/** The header a local client sends with that token. */
export const TEST_AUTH = { authorization: `Bearer ${TEST_LOCAL_TOKEN}` } as const;

/** Writes `TEST_LOCAL_TOKEN` as the config folder's `bridge-token` (0600), as `init` would, before `startBridge`. */
export async function writeTestToken(configDir: string): Promise<void> {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await writeFile(join(configDir, "bridge-token"), `${TEST_LOCAL_TOKEN}\n`, { mode: 0o600 });
}
