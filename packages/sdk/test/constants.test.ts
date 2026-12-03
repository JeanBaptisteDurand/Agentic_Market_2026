import { isAddress } from "viem";
import { describe, expect, it } from "vitest";
import {
  AGENT_TEMPLATES,
  AI_MODELS,
  ERC8004_AGENT_REGISTRY_TESTNET,
  HEDERA_TESTNET,
  HEDERA_TESTNET_EXTERNAL,
  INIT_WALLET_CAPS,
  aiModelLabel,
  templateLabel,
} from "../src/constants.ts";
import { parseUsdc } from "../src/amounts.ts";
import { toLongZeroAddress } from "../src/ids.ts";

describe("testnet constants", () => {
  it("pairs each token and SaucerSwap contract id with its long-zero address", () => {
    const { usdc, saucerUsdc, saucerswap } = HEDERA_TESTNET_EXTERNAL;
    for (const t of [usdc, saucerUsdc]) expect(toLongZeroAddress(t.tokenId)).toBe(t.address);
    for (const c of Object.values(saucerswap)) expect(toLongZeroAddress(c.contractId)).toBe(c.address);
  });

  it("writes every mixed-case address with a valid EIP-55 checksum", () => {
    const { erc8004, oracles, daimoP256Verifier } = HEDERA_TESTNET_EXTERNAL;
    for (const address of [...Object.values(erc8004), ...Object.values(oracles), daimoP256Verifier]) {
      expect(isAddress(address, { strict: true }), address).toBe(true);
    }
  });

  it("targets Hedera testnet only", () => {
    expect(HEDERA_TESTNET.chainId).toBe(296);
    expect(ERC8004_AGENT_REGISTRY_TESTNET).toBe("eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e");
    for (const url of [HEDERA_TESTNET.mirrorNodeUrl, HEDERA_TESTNET.hashioUrl, HEDERA_TESTNET.thirdwebUrl]) {
      expect(url.startsWith("https://")).toBe(true);
    }
  });

  it("holds the I11 caps: 0.20 USDC per call, 1 USDC per day", () => {
    expect(INIT_WALLET_CAPS.perCall).toBe(parseUsdc("0.20"));
    expect(INIT_WALLET_CAPS.daily).toBe(parseUsdc("1"));
    // A DeepSeek V4.1 Flash credit pack (0.15) fits under the per-call cap; a GLM-5.3 pack (0.50) does not.
    expect(parseUsdc("0.15") <= INIT_WALLET_CAPS.perCall).toBe(true);
    expect(parseUsdc("0.50") <= INIT_WALLET_CAPS.perCall).toBe(false);
  });

  it("labels templates and models, and falls back to the id", () => {
    expect(templateLabel("smart-dca-plus")).toBe("Smart DCA+");
    expect(templateLabel("unknown-one")).toBe("unknown-one");
    expect(aiModelLabel("deepseek/deepseek-v4.1-flash-1017")).toBe("DeepSeek V4.1 Flash");
    expect(aiModelLabel("x/y")).toBe("x/y");
    expect(new Set(AGENT_TEMPLATES.map((t) => t.id)).size).toBe(AGENT_TEMPLATES.length);
    expect(Object.keys(AI_MODELS)).toContain("z-ai/glm-5.3");
  });
});
