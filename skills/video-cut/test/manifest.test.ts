/**
 * manifest.json: the store's validator (`SkillManifestSchema` from @am/sdk, spec S5 § 1 and
 * ARCHITECTURE § 5.1) accepts it, and its limits are the ones the worker enforces.
 */
import { readFileSync } from "node:fs";
import { SkillManifestSchema, checkSummary } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { CLIP_EXTENSIONS, LIMITS, SKILL_NAME } from "../src/limits.ts";

const raw: unknown = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));

/** The manifest as the store reads it: video-cut is a sealed skill. */
function sealed() {
  const manifest = SkillManifestSchema.parse(raw);
  if (manifest.runtime !== "sealed") throw new Error("video-cut must be a sealed skill");
  return manifest;
}

/** The media type of each clip extension the worker accepts. */
const MEDIA_TYPES: Record<(typeof CLIP_EXTENSIONS)[number], string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".mkv": "video/x-matroska",
  ".webm": "video/webm",
};

describe("manifest.json", () => {
  it("passes the store's validator, SkillManifestSchema from @am/sdk (spec S5 § 1)", () => {
    const parsed = SkillManifestSchema.safeParse(raw);
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    expect(Object.keys(raw as object)).toEqual([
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
    expect(sealed()).toMatchObject({ name: SKILL_NAME, version: "1.0.1", runtime: "sealed" });
  });

  it("names the same skill and version as the gate's config (machine/gate.json): the gate refuses to start otherwise", () => {
    const gate = JSON.parse(readFileSync(new URL("../machine/gate.json", import.meta.url), "utf8")) as { skill: string; version: string };
    expect({ skill: gate.skill, version: gate.version }).toEqual({ skill: sealed().name, version: sealed().version });
  });

  it("has a summary that passes the store's filter (I4)", () => {
    expect(checkSummary(sealed().summary)).toEqual([]);
  });

  it("is sealed: no network, /in and /out only, and an input cap that covers every input", () => {
    const { permissions, tool } = sealed();
    expect(permissions).toEqual({ network: "none", files: "in/out", maxInputBytes: LIMITS.maxInputBytes });
    let largest = 0;
    for (const input of tool.inputs) {
      // a text input counts 4 bytes per character (UTF-8)
      largest += input.type === "files" ? input.maxTotalBytes : 4 * input.maxLength;
    }
    expect(largest).toBeLessThanOrEqual(permissions.maxInputBytes);
  });

  it("names the worker image the verifier built and pushed, pinned by sha256 (I13; published on testnet 5/12)", () => {
    expect(sealed().image).toMatch(/^ghcr\.io\/[a-z0-9-]+\/sealcell-workers@sha256:[0-9a-f]{64}$/);
    expect(sealed().image).not.toMatch(/@sha256:0{64}$/);
  });

  it("costs 0.05 USDC per call, split 85/10/5 in basis points", () => {
    const { price, split } = sealed();
    expect(price).toBe("0.05");
    expect(split).toEqual({ creator: 8500, operator: 1000, platform: 500 });
  });

  it("names its creator: the Hedera account that published it and that account's EVM address", () => {
    const { account, address } = sealed().creator;
    expect(account).toMatch(/^0\.0\.[1-9]\d*$/);
    expect(address).toMatch(/^0x[0-9a-f]{40}$/);
    expect(address).not.toBe(`0x${"0".repeat(40)}`);
  });

  it("declares the tool's inputs and outputs with the limits the worker enforces", () => {
    const { tool } = sealed();
    expect(tool.name).toBe("cut_promo");
    expect(tool.inputs).toEqual([
      {
        name: "clips",
        type: "files",
        mediaTypes: CLIP_EXTENSIONS.map((extension) => MEDIA_TYPES[extension]),
        maxCount: LIMITS.maxClips,
        maxTotalBytes: LIMITS.maxTotalBytes,
      },
      { name: "instruction", type: "text", maxLength: LIMITS.maxInstructionChars },
      {
        name: "subtitles",
        type: "files",
        mediaTypes: ["application/x-subrip"],
        maxCount: 1,
        maxTotalBytes: LIMITS.maxSubtitlesBytes,
      },
      // the promo's length in whole seconds, as text (the manifest has no number type)
      { name: "seconds", type: "text", maxLength: String(LIMITS.maxTargetSeconds).length },
    ]);
    expect(tool.outputs).toEqual([
      { name: "promo", type: "file", mediaType: "video/mp4" },
      { name: "report", type: "file", mediaType: "application/json" },
    ]);
  });

  it("carries no free text in the tool block, only names, types and limits (I4)", () => {
    const strings: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === "string") strings.push(value);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") Object.values(value).forEach(walk);
    };
    walk(sealed().tool);
    for (const value of strings) expect(value, value).toMatch(/^[A-Za-z0-9._/-]{1,40}$/);
  });
});
