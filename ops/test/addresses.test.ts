import { describe, expect, it } from "vitest";
import { addressesCli } from "../src/cli/addresses.ts";
import { readPrivateKey } from "../src/keys.ts";
import { FAKE_MACHINE_VERIFIER_KEY, FAKE_PLATFORM_KEY, capture, keyForms } from "./helpers.ts";

describe("addresses", () => {
  it("prints each key's EVM address, never the key", async () => {
    const io = capture();
    expect(await addressesCli([], { env: { PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY, VERIFIER_KEY: FAKE_MACHINE_VERIFIER_KEY }, ...io })).toBe(0);
    const text = io.text();
    expect(text).toContain(`VERIFIER_KEY: ${readPrivateKey({ K: FAKE_MACHINE_VERIFIER_KEY }, "K")!.evmAddress}  (MACHINE_VERIFIER_ADDRESS`);
    expect(text).toContain("OPERATOR_KEY: not set");
    for (const key of [FAKE_PLATFORM_KEY, FAKE_MACHINE_VERIFIER_KEY]) for (const form of keyForms(key)) expect(text).not.toContain(form);
  });

  it("names a key that cannot be read, without quoting it", async () => {
    const io = capture();
    expect(await addressesCli([], { env: { OPERATOR_KEY: `xx${"3c".repeat(31)}` }, ...io })).toBe(1);
    expect(io.text()).toContain("OPERATOR_KEY is not an ECDSA secp256k1 private key");
    expect(io.text()).not.toContain("3c3c3c");
  });
});
