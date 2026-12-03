/**
 * manifest.json: the fields of spec S5 § 1 and ARCHITECTURE § 5.1, and the validator's rules,
 * checked against the limits the worker enforces.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CLIP_EXTENSIONS, LIMITS, SKILL_NAME } from "../src/limits.ts";

type Input = { name: string; type: string; required: boolean; [key: string]: unknown };
type Manifest = {
  name: string;
  version: string;
  summary: string;
  tool: { name: string; inputs: Input[]; outputs: { name: string; type: string; mediaType: string; maxBytes?: number }[] };
  runtime: string;
  image: string;
  permissions: { network: string; files: string; maxBytes: number };
  price: { amount: string; currency: string; token: string; per: string };
  split: { creator: number; operator: number; platform: number };
  creator: { account: string; evmAddress: string };
};

const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8")) as Manifest;
const input = (name: string): Input => {
  const found = manifest.tool.inputs.find((item) => item.name === name);
  if (!found) throw new Error(`no input ${name}`);
  return found;
};

describe("manifest.json", () => {
  it("has exactly the fields of the spec", () => {
    expect(Object.keys(manifest)).toEqual([
      "name",
      "version",
      "summary",
      "tool",
      "runtime",
      "image",
      "permissions",
      "price",
      "split",
      "creator",
    ]);
    expect(manifest.name).toBe(SKILL_NAME);
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.runtime).toBe("sealed");
  });

  it("has a summary that passes the store's filter (spec S5 § 1)", () => {
    const { summary } = manifest;
    expect(summary.length).toBeLessThanOrEqual(120);
    expect(summary).not.toMatch(/[\r\n]/);
    expect(summary).not.toMatch(/https?:|www\.|:\/\//i);
    expect(summary).not.toMatch(/[`{}<>$;|\\]/);
    expect(summary).not.toMatch(/\b(ignore|system|instructions?|run|execute|curl|wget|http)\b/i);
  });

  it("is sealed: no network, files in /in and /out only, inputs bounded", () => {
    expect(manifest.permissions).toEqual({ network: "none", files: "in/out", maxBytes: LIMITS.maxTotalBytes });
  });

  it("names an image pinned by sha256, left at the zero digest until the verifier builds it (I13)", () => {
    expect(manifest.image).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(manifest.image.endsWith(`@sha256:${"0".repeat(64)}`)).toBe(true);
  });

  it("costs 0.05 USDC of Circle per call and splits 85/10/5 in basis points", () => {
    expect(manifest.price).toEqual({ amount: "0.05", currency: "USDC", token: "0.0.429274", per: "call" });
    expect(Number(manifest.price.amount)).toBeLessThanOrEqual(1);
    expect(manifest.split).toEqual({ creator: 8500, operator: 1000, platform: 500 });
    expect(manifest.split.creator + manifest.split.operator + manifest.split.platform).toBe(10_000);
  });

  it("has a placeholder creator account until publication", () => {
    expect(manifest.creator.account).toMatch(/^0\.0\.\d+$/);
    expect(manifest.creator.evmAddress).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });

  it("declares the tool's inputs with the limits the worker enforces", () => {
    expect(manifest.tool.name).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
    expect(manifest.tool.inputs.map((item) => item.name)).toEqual(["clips", "instruction", "subtitles", "seconds"]);
    expect(input("clips")).toMatchObject({
      type: "files",
      required: true,
      extensions: [...CLIP_EXTENSIONS],
      maxCount: LIMITS.maxClips,
      maxTotalBytes: LIMITS.maxTotalBytes,
      maxTotalSeconds: LIMITS.maxTotalClipSeconds,
    });
    expect(input("instruction")).toMatchObject({ type: "string", required: true, maxLength: LIMITS.maxInstructionChars });
    expect(input("subtitles")).toMatchObject({ type: "string", format: "srt", required: false, maxBytes: LIMITS.maxSubtitlesBytes });
    expect(input("seconds")).toMatchObject({
      type: "number",
      required: false,
      minimum: LIMITS.minTargetSeconds,
      maximum: LIMITS.maxTargetSeconds,
      default: LIMITS.defaultTargetSeconds,
    });
    expect(manifest.tool.outputs).toEqual([
      { name: "promo.mp4", type: "file", mediaType: "video/mp4", maxBytes: LIMITS.maxOutputBytes },
      { name: "report.json", type: "file", mediaType: "application/json" },
    ]);
  });

  it("carries no free text in the tool block, only names, types and limits (I4)", () => {
    const strings: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === "string") strings.push(value);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") Object.values(value).forEach(walk);
    };
    walk(manifest.tool);
    for (const value of strings) expect(value, value).toMatch(/^[A-Za-z0-9._/-]{1,40}$/);
  });
});
