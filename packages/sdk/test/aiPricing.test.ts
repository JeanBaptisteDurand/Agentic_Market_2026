import { describe, expect, it } from "vitest";
import {
  AI_MAX_SIZE_UNITS,
  AI_PACK_UNITS,
  AI_REQUEST_MAX_BYTES,
  AI_SEALED_MAX_BYTES,
  AI_SIZE_UNIT_BYTES,
  aiSizePrice,
  aiSizeUnits,
  aiUnitPrice,
  formatMegabytes,
  sealedBytesOf,
  SEALED_REQUEST_OVERHEAD_BYTES,
} from "../src/index.ts";

const FLASH = "deepseek/deepseek-v4.1-flash-1017";
const GLM = "z-ai/glm-5.3";

describe("price by size", () => {
  it("one unit is the old 1 MB limit (1 MB + 16 KiB sealed); a call of 1 MB of body or less is one unit", () => {
    expect(AI_SIZE_UNIT_BYTES).toBe(1_016_384);
    expect(SEALED_REQUEST_OVERHEAD_BYTES).toBe(48);
    expect(aiSizeUnits(0)).toBe(1);
    expect(aiSizeUnits(500_000)).toBe(1);
    // a 1 MB body with its wrapping (token, proof, headers: a few KB) is still one unit
    expect(aiSizeUnits(sealedBytesOf(1_000_000 + 10_000))).toBe(1);
    expect(aiSizeUnits(AI_SIZE_UNIT_BYTES)).toBe(1);
    expect(aiSizeUnits(AI_SIZE_UNIT_BYTES + 1)).toBe(2);
  });

  it("0.5 MB costs the base price; 3.2 MB costs 4 times; 12 MB costs 12 times (0.60 USDC with GLM-5.3)", () => {
    expect(aiSizePrice(aiUnitPrice(FLASH)!, 500_000)).toBe(15_000n);
    expect(aiSizePrice(aiUnitPrice(FLASH)!, 3_200_000)).toBe(60_000n);
    expect(aiSizePrice(aiUnitPrice(GLM)!, sealedBytesOf(AI_REQUEST_MAX_BYTES + 2_000))).toBe(600_000n);
    expect(aiSizeUnits(AI_SEALED_MAX_BYTES)).toBe(12);
    expect(AI_MAX_SIZE_UNITS).toBe(12);
  });

  it("knows the two models the gateway sells, and no other", () => {
    expect(aiUnitPrice(FLASH)).toBe(15_000n);
    expect(aiUnitPrice(GLM)).toBe(50_000n);
    expect(aiUnitPrice("z-ai/glm-5.3-flash")).toBeNull();
    expect(aiUnitPrice("toString")).toBeNull();
    expect(AI_PACK_UNITS).toBe(10);
  });

  it("refuses sizes that are not whole bytes; formats megabytes", () => {
    expect(() => aiSizeUnits(-1)).toThrow(RangeError);
    expect(() => aiSizeUnits(1.5)).toThrow(RangeError);
    expect(() => sealedBytesOf(Number.NaN)).toThrow(RangeError);
    expect(formatMegabytes(3_200_000)).toBe("3.20 MB");
  });
});
