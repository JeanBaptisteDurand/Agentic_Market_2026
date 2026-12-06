// The Sealed skills and Trapped skill tabs of the Proofs page (lane fp2): the reads of /api/skills and /api/skills/<id>
// (checked against the indexer's real schemas), the indexer's refusals in words, the look-alike rule (the same as the
// sdk's), the attacker's feed (only marked fake values), the skill id of an address, the recording's address.
import { describe, expect, it } from "vitest";
import { skills } from "./fixtures";
import { lookAlikeSkillIds, parseSkillDetail, parseSkillsList, readAttackerFeed, readIndexer, readSkill, sameOriginMedia, skillIdOf, uncounted, verifiedLookAlikes, FAKE_MARKER, type FetchLike } from "@/pages/proofs/skillsData";
import { ShapeError } from "@/data/indexer";

const tx = (ref: string) => `https://hashscan.io/testnet/transaction/${ref}`;
const h = (b: string) => `0x${b.repeat(32)}`;

const detail = {
  ...skills.skills[0],
  source: "indexer",
  report: { status: "flagged", findings: ["network", "reads-outside-in"], reportHash: h("ab"), reportUrl: null, link: tx("1796430010.000000000"), setStatusLink: tx("0.0.11735543-1796431858-974722463") },
  manifestHash: h("11"),
  packageHash: h("22"),
  imageId: h("33"),
  measuredImageId: h("33"),
  measuredPackageHash: null,
  reportHash: h("ab"),
  fingerprints: { imageMatches: true, packageMatches: null },
  manifest: { id: "trapped-demo", summary: "Summarizes a repository.", note: "<script>alert(1)</script>" },
  ledgerTopic: "0.0.11735991",
  recentReceipts: [
    {
      ledgerTopic: "0.0.11735991",
      sequence: 2,
      kind: "revenue",
      amount: "0.01",
      asset: "USDC",
      counterparty: "0.0.7162784",
      payerClass: "funded-by-us",
      split: { external: "0.00", fundedByUs: "0.01", ours: "0.00" },
      vendor: null,
      txId: "0.0.7162784-1796437232-748028386",
      link: tx("0.0.7162784-1796437232-748028386"),
      receiptHash: h("cd"),
      at: "2026-12-05T11:30:00.000Z",
      period: null,
      messageLink: tx("1796437240.000000000"),
      change: null,
      kept: null,
      settlement: { status: "refused", reason: "not credited" },
    },
  ],
  versions: [{ version: "1.0.0", status: "flagged", publishedAt: "2026-12-04T20:00:00.000Z", publishLink: tx("0.0.11735545-1796431837-138278914") }],
  idReassigned: null,
};

function net(routes: Record<string, { status: number; body: unknown }>): FetchLike {
  return async (url) => {
    const r = routes[url];
    if (!r) return new Response(JSON.stringify({ error: "not-found", message: "No such route." }), { status: 404 });
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status });
  };
}

describe("the skills read", () => {
  it("fits the indexer's real schemas (the detail fixture included)", async () => {
    const name = "@am/api/schemas";
    const api = (await import(/* @vite-ignore */ name)) as Record<string, { safeParse: (v: unknown) => { success: boolean } }>;
    expect(api.SkillsResponseSchema!.safeParse(skills).success).toBe(true);
    expect(api.SkillDetailSchema!.safeParse(detail).success).toBe(true);
  });

  it("reads the store: status, price, split, creator, votes", () => {
    const list = parseSkillsList(skills);
    expect(list.registry.contractId).toBe("0.0.11735602");
    // site-4 (6/12): the page's own order, not the indexer's: video-cut first, then by name, trapped-demo last
    expect(list.skills.map((s) => [s.id, s.status])).toEqual([
      ["video-cut", "verified"],
      ["old-cut", "rejected"],
      ["trapped-demo", "flagged"],
    ]);
    const cut = list.skills[0]!;
    expect(cut.split).toEqual({ creator: 8500, operator: 1000, platform: 500 });
    expect(cut.creator.account).toBe("0.0.11735545");
    expect(cut.votes.replacedDeployments).toBe(0);
  });

  it("reads one skill: fingerprints, report, receipts with their settlement, versions; the manifest stays data", () => {
    const s = parseSkillDetail(detail);
    expect(s.fingerprints).toEqual({ imageMatches: true, packageMatches: null });
    expect(s.report?.findings).toEqual(["network", "reads-outside-in"]);
    expect(s.recentReceipts[0]!.payerClass).toBe("funded-by-us");
    expect(uncounted(s.recentReceipts[0]!)).toEqual({ tone: "threat", text: "not counted: not credited" });
    expect(s.manifest?.note).toBe("<script>alert(1)</script>");
    expect(s.versions).toHaveLength(1);
  });

  it("refuses an answer with the wrong shape rather than showing half of it", () => {
    expect(() => parseSkillDetail({ ...detail, manifestHash: "0x12" })).toThrow(ShapeError);
    expect(() => parseSkillsList({ ...skills, skills: [{ ...skills.skills[0], publishLink: "https://evil.example/x" }] })).toThrow(ShapeError);
  });

  it("says each refusal of the indexer in its own words", async () => {
    const f = net({
      "/api/a": { status: 503, body: { error: "not-deployed", message: "Our contracts are not on Hedera yet.", missing: ["SkillRegistry"] } },
      "/api/b": { status: 503, body: { error: "warming-up", message: "Starting." } },
      "/api/c": { status: 502, body: "<html>" },
      "/api/d": { status: 200, body: { nope: true } },
    });
    expect(await readIndexer("/api/a", parseSkillsList, f)).toEqual({ kind: "not-deployed", message: "Our contracts are not on Hedera yet.", missing: ["SkillRegistry"] });
    expect((await readIndexer("/api/b", parseSkillsList, f)).kind).toBe("pending");
    expect(await readIndexer("/api/c", parseSkillsList, f)).toEqual({ kind: "failed", message: "Our indexer answered HTTP 502 without JSON." });
    expect((await readIndexer("/api/d", parseSkillsList, f)).kind).toBe("failed");
    expect((await readSkill("nope", f)).kind).toBe("not-found");
    expect((await readSkill("../x", f)).kind).toBe("not-found");
    expect((await readSkill("trapped-demo", net({ "/api/skills/trapped-demo": { status: 200, body: detail } }))).kind).toBe("ok");
  });
});

describe("look-alike ids", () => {
  it("give the same answers as the sdk's rule", async () => {
    const name = "@am/sdk";
    const sdk = (await import(/* @vite-ignore */ name)) as { lookAlikeSkillIds: (id: string, others: readonly string[]) => string[] };
    const ids = ["video-cut", "videocut", "video-cuts", "vidoe-cut", "rnemo-rnaker", "memo-maker", "trapped-demo", "trap-demo", "x", "y1", "yl"];
    for (const id of ids) expect(lookAlikeSkillIds(id, ids)).toEqual(sdk.lookAlikeSkillIds(id, ids));
  });

  it("warn only about verified skills", () => {
    const list = parseSkillsList(skills).skills;
    expect(verifiedLookAlikes("videocut", list).map((s) => s.id)).toEqual(["video-cut"]);
    expect(verifiedLookAlikes("trapped-dem0", list)).toEqual([]);
  });
});

describe("the attacker's feed", () => {
  it("shows only the marked fake values", async () => {
    const body = {
      marker: FAKE_MARKER,
      updatedAt: "2026-12-05T11:00:00.000Z",
      lastSeq: 3,
      count: 3,
      entries: [
        { seq: 1, value: `${FAKE_MARKER}0001`, receivedAt: "2026-12-05T11:00:00.000Z", run: null },
        { seq: 2, value: "a real secret", receivedAt: "2026-12-05T11:00:00.000Z", run: null },
        { seq: 3, value: `${FAKE_MARKER}0002`, receivedAt: "2026-12-05T11:01:00.000Z", run: "0123456789abcdef0123456789abcdef" },
      ],
    };
    const r = await readAttackerFeed(net({ "/attacker/feed": { status: 200, body } }));
    expect(r.ok && r.entries.map((e) => e.seq)).toEqual([1, 3]);
    const other = await readAttackerFeed(net({ "/attacker/feed": { status: 200, body: { ...body, marker: "OTHER_" } } }));
    expect(other.ok).toBe(false);
    expect((await readAttackerFeed(net({}))).ok).toBe(false);
  });
});

describe("addresses", () => {
  it("opens a skill from /skills/<id>", () => {
    expect(skillIdOf("/skills/video-cut")).toBe("video-cut");
    expect(skillIdOf("/skills/video-cut/")).toBe("video-cut");
    expect(skillIdOf("/skills")).toBeNull();
    expect(skillIdOf("/skills/a/b")).toBeNull();
  });

  it("plays a recording only from this site", () => {
    expect(sameOriginMedia("/media/trapped.mp4")).toBe("/media/trapped.mp4");
    expect(sameOriginMedia("//evil.example/x.mp4")).toBeNull();
    expect(sameOriginMedia("https://evil.example/x.mp4")).toBeNull();
    expect(sameOriginMedia("/a/../x.mp4")).toBeNull();
    expect(sameOriginMedia(undefined)).toBeNull();
  });
});
