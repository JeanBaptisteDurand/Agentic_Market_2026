/** Shared test helpers: temporary folders (never the real home) and small fakes. */
import { mkdtemp, rm } from "node:fs/promises";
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
