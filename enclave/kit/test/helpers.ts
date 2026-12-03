/**
 * Test helpers: deterministic keys (derived from labels at run time, so no key literal sits in
 * the repository) and small fakes.
 */
import { deriveHpkeKeyPair } from "@am/sdk";
import { keccak256, toBytes, type Hex } from "viem";
import { createMachineKeys, type MachineKeys } from "../src/keys.ts";

/** A valid secp256k1 secret derived from a label (tests only). */
export function testSecret(label: string): Hex {
  return keccak256(toBytes(`enclave-kit test key: ${label}`));
}

/** Machine keys derived from a label: the same label gives the same keys. */
export async function testKeys(label = "machine"): Promise<MachineKeys> {
  const hpke = await deriveHpkeKeyPair(toBytes(keccak256(toBytes(`enclave-kit test hpke: ${label}`))));
  return createMachineKeys({ fixed: { secp256k1: testSecret(label), hpke } });
}

/** Collects log lines. */
export function captureLogs(): { lines: string[]; sink: (line: string) => void } {
  const lines: string[] = [];
  return { lines, sink: (line) => lines.push(line) };
}
