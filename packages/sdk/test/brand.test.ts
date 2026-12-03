import { describe, expect, it } from "vitest";
import { BRAND, HEDERA_TESTNET_CHAIN_ID } from "../src/index.ts";

describe("brand", () => {
  it("uses a lowercase CLI name usable as a folder and a command", () => {
    expect(BRAND.name).toMatch(/^[a-z][a-z0-9-]*$/);
  });
  it("targets Hedera testnet only", () => {
    expect(HEDERA_TESTNET_CHAIN_ID).toBe(296);
  });
});
