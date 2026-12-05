import { describe, expect, it } from "vitest";
import { keccak256 } from "viem";
import { SkillDetailSchema, SkillsResponseSchema } from "../src/schemas.ts";
import { hashscanLinksOk, start } from "./helpers.ts";
import { ID, IMAGE, VIDEO_CUT_MANIFEST_BYTES } from "./world.ts";

describe("GET /api/skills", () => {
  it("lists each skill's status (flagged included), price, split, receipts, votes and creator", async () => {
    const s = await start();
    const r = await s.get("/api/skills");
    const body = SkillsResponseSchema.parse(r.json);
    expect(body.skills.map((x) => [x.id, x.status])).toEqual([
      ["video-cut", "verified"],
      ["trapped-demo", "flagged"],
    ]);
    const videoCut = body.skills[0]!;
    expect(videoCut).toMatchObject({
      version: "1.0.0",
      summary: "Cuts a short promo from video clips.",
      price: "0.05",
      split: { creator: 8500, operator: 1000, platform: 500 },
      creator: { account: ID.creator, external: true },
      receipts: { count: 4, revenue: "0.20" },
      creatorEarnings: "0.02975",
      votes: { count: 2, distinctPayers: 2, totalWeight: "0.10", averageRating: "4.50", costOfFakeReview: "0.0075" },
      manifestAvailable: true,
      listedOnHcs2: true,
    });
    expect(videoCut.machine).toMatchObject({ account: ID.videoCut, verified: true });
    const trapped = body.skills[1]!;
    expect(trapped.report).toMatchObject({ status: "flagged", findings: ["network", "reads-outside-in"] });
    expect(trapped.creator.external).toBe(false); // published by our platform
    expect(trapped.manifestAvailable).toBe(false);
    expect(hashscanLinksOk(r.json).ok).toBe(true);
  });
});

describe("GET /api/skills/<id>", () => {
  it("compares the published fingerprints with the verifier's (I13)", async () => {
    const s = await start();
    const detail = SkillDetailSchema.parse((await s.get("/api/skills/video-cut")).json);
    expect(detail.imageId).toBe(IMAGE.videoCut);
    expect(detail.measuredImageId).toBe(IMAGE.videoCut);
    expect(detail.fingerprints).toEqual({ imageMatches: true, packageMatches: true });
    expect(detail.manifestHash).toBe(keccak256(VIDEO_CUT_MANIFEST_BYTES));
    expect(detail.manifest).toMatchObject({ name: "video-cut", runtime: "sealed" });
    expect(detail.recentReceipts).toHaveLength(4);
    expect(detail.recentReceipts.every((r) => r.kind === "revenue" && r.receiptHash !== null)).toBe(true);
    expect(detail.versions).toEqual([{ version: "1.0.0", status: "verified", publishedAt: "2026-12-04T04:53:20.000Z", publishLink: "https://hashscan.io/testnet/transaction/1796360000.000000000" }]);
  });

  it("says when there is no such skill, and refuses a bad id", async () => {
    const s = await start();
    expect((await s.get("/api/skills/no-such-skill")).status).toBe(404);
    expect((await s.get("/api/skills/Bad_Id")).status).toBe(400);
  });
});

describe("GET /api/skills/<id>/manifest (I5)", () => {
  it("serves the exact registered bytes, whose keccak256 is the hash on chain", async () => {
    const s = await start();
    const r = await s.get("/api/skills/video-cut/manifest");
    expect(r.status).toBe(200);
    const bytes = new TextEncoder().encode(r.text);
    expect(bytes).toEqual(VIDEO_CUT_MANIFEST_BYTES);
    expect(keccak256(bytes)).toBe(r.headers.get("x-manifest-hash"));
    expect(r.headers.get("x-skill-version")).toBe("1.0.0");
    expect((await s.get("/api/skills/video-cut/manifest?version=1.0.0")).status).toBe(200);
  });

  it("serves nothing rather than bytes that do not match the chain", async () => {
    const s = await start();
    const r = await s.get("/api/skills/trapped-demo/manifest");
    expect(r.status).toBe(404);
    expect(r.json).toMatchObject({ error: "not-found" });
    expect((await s.get("/api/skills/video-cut/manifest?version=2.0.0")).status).toBe(404);
    expect((await s.get("/api/skills/video-cut/manifest?version=latest")).status).toBe(400);
  });
});
