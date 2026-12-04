/**
 * The MCP signs a launch with the owner key and a low ECDSA `s` (security review 2, goal 4: the fleet
 * host now refuses a high `s`, `enclave/fleet-host/src/host/launchAuth.ts`, `ecdsaHighS`). Checked
 * on the MCP's own signer (`ownerSigner`, `signLaunch`), with fresh keys and many launches.
 */
import { PrivateKey } from "@hiero-ledger/sdk";
import { hexToBytes } from "viem";
import { describe, expect, it } from "vitest";
import { signLaunch } from "../src/mcp/fleet/launchAuth.ts";
import { ownerSigner } from "../src/mcp/fleet/ownerChain.ts";

const SECP256K1_HALF_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n >> 1n;
const HOST = "0x1111111111111111111111111111111111111111";

describe("the MCP's launch signature", () => {
  it("has a low s for every launch, with fresh ECDSA owner keys", () => {
    for (let k = 0; k < 10; k++) {
      const signer = ownerSigner({ version: 1, accountId: "0.0.7019100", keyType: "ecdsa", privateKey: PrivateKey.generateECDSA().toStringRaw() });
      expect(signer.keyType).toBe("ecdsa");
      for (let i = 0; i < 30; i++) {
        const { auth } = signLaunch(signer, { v: 1, name: `dca-${i}`, template: "smart-dca-plus" }, HOST, 1_796_900_000_000 + i);
        const s = BigInt(`0x${Buffer.from(hexToBytes(auth.signature).slice(32)).toString("hex")}`);
        expect(s > 0n && s <= SECP256K1_HALF_N).toBe(true);
      }
    }
  });
});
