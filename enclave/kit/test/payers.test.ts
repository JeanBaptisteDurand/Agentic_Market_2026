import { describe, expect, it } from "vitest";
import { resolvePayer, type PayerDirectory } from "../src/payers.ts";
import { createMockPayers } from "../src/testing.ts";

const ALIAS = "0x5b38da6a701c568545dcfcb03fcb875f56beddc4";

describe("resolvePayer", () => {
  it("never guesses the long-zero address after a failed lookup, and caches only real answers", async () => {
    let down = true;
    let lookups = 0;
    const directory: PayerDirectory = {
      async evmAddressOf() {
        lookups++;
        if (down) throw new Error("mirror node unreachable");
        return ALIAS;
      },
      async accountIdOf() {
        return null;
      },
    };
    expect(await resolvePayer("0.0.8001", directory)).toBeNull();
    down = false;
    expect(await resolvePayer("0.0.8001", directory)).toEqual({ accountId: "0.0.8001", evmAddress: ALIAS });
    expect(await resolvePayer("0.0.8001", directory)).toEqual({ accountId: "0.0.8001", evmAddress: ALIAS });
    expect(lookups).toBe(2); // the failure was not cached; the real answer was
  });

  it("gives null for an account the mirror node does not know (yet)", async () => {
    expect(await resolvePayer("0.0.9999", createMockPayers())).toBeNull();
  });

  it("names an EVM payer by its long-zero account or its alias's account", async () => {
    expect(await resolvePayer("0x0000000000000000000000000000000000001f41", createMockPayers())).toEqual({ accountId: "0.0.8001", evmAddress: "0x0000000000000000000000000000000000001f41" });
    expect(await resolvePayer(ALIAS, createMockPayers())).toEqual({ accountId: "0.0.8001", evmAddress: ALIAS });
  });
});
