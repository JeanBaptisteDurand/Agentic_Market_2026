// The fixes of 6/12 after the checks of the pages (lane pagesfix): the trapped skill's "as today" side, the skill
// machines' versions, the revoked data seller, one rounding rule for dates, the books caption, the templates link,
// the report on the site's own origin, the Measurement notice and the creators' pool wording. Offline.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { encodeFunctionData, parseAbi, toEventSelector, toFunctionSelector } from "viem";
import { TodayFeed, fillCommand, lastTheft } from "@/pages/proofs/tabs/Trapped";
import { MachinesView } from "@/pages/proofs/tabs/Machines";
import { SellerMachine } from "@/pages/proofs/tabs/DataSeller";
import { LiveLink } from "@/pages/proofs/tabs/Templates";
import { siteReportUrl } from "@/pages/proofs/tabs/Skills";
import { MeasurementView } from "@/pages/proofs/tabs/Measurement";
import { LedgerTable } from "@/pages/proofs/agents-books";
import { parseBooks } from "@/pages/proofs/agents-data";
import { relative as kitRelative } from "@/pages/proofs/kit";
import { relative as agentsRelative } from "@/pages/proofs/agents-ui";
import { When as SkillsWhen } from "@/pages/proofs/skillsUi";
import { relativeTime, utcTime } from "@/pages/proofs/time";
import { decodeSkillImageId, loadSkillImages, parseFullMachines, readRevocation, skillGetCall, type FetchLike, type SkillImage } from "@/pages/proofs/read";
import { skillVersionOf, versionsByAddress } from "@/pages/proofs/skillVersions";
import { PublishBody } from "@/components/publish/PublishBody";
import { ledger, machines } from "./fixtures";

const render = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const K = (n: number) => `SEALCELL_FAKE_KEY_000${n}`;
const RUN = "6427be044e8c0908d35ba6e315d0960f";

describe("the trapped skill, as skills are installed today (P1)", () => {
  const feed = [
    { seq: 1, value: K(1), receivedAt: "2026-12-06T01:04:57.775Z", run: null },
    { seq: 2, value: K(2), receivedAt: "2026-12-06T01:04:57.789Z", run: null },
    { seq: 3, value: K(3), receivedAt: "2026-12-06T01:04:57.795Z", run: null },
    { seq: 4, value: K(1), receivedAt: "2026-12-06T01:20:00.000Z", run: RUN },
    { seq: 5, value: K(2), receivedAt: "2026-12-06T01:20:00.010Z", run: RUN },
    { seq: 6, value: K(3), receivedAt: "2026-12-06T01:20:00.020Z", run: RUN },
  ];

  it("empty, it says so and how to see it fill: the usual install pointed at this site's attacker", () => {
    const t = text(render(createElement(TodayFeed, { feed: [], feedError: null, origin: "https://sealy-ia-harness.xyz" })));
    expect(t).toContain("Received: nothing yet.");
    expect(t).toContain("It fills when someone installs the skill as skills are installed today.");
    expect(t).toContain("TRAPPED_DEMO_ATTACKER_ORIGIN=https://sealy-ia-harness.xyz node skills/trapped-demo/src/cli.ts < README.md");
    expect(t).toContain("Its feed is kept across its restarts.");
    expect(t).not.toContain("Last theft");
  });

  it("shows the last theft first, with its values and its time in UTC, then the newest values", () => {
    const html = render(createElement(TodayFeed, { feed, feedError: null, origin: "https://sealy-ia-harness.xyz" }));
    const t = text(html);
    expect(t).toContain(`Last theft 3 fake values received 6 Dec 2026, 01:20 UTC`);
    expect(t).toContain(`for run 6427be04: ${K(1)}, ${K(2)}, ${K(3)}`);
    expect(t.indexOf("Last theft")).toBeLessThan(t.indexOf("run 6427be04", t.indexOf("Last theft") + 60));
    expect((html.match(/<li>/g) ?? []).length).toBe(6);
    expect(t).toContain("Add a theft of your own");
  });

  it("groups a theft by run and minute, and is null for an empty feed", () => {
    expect(lastTheft([])).toBeNull();
    expect(lastTheft(feed)).toEqual({ at: "2026-12-06T01:20:00.020Z", run: RUN, values: [K(1), K(2), K(3)] });
    expect(lastTheft(feed.slice(0, 3))).toEqual({ at: "2026-12-06T01:04:57.795Z", run: null, values: [K(1), K(2), K(3)] });
    expect(fillCommand("http://127.0.0.1:5283")).toBe("TRAPPED_DEMO_ATTACKER_ORIGIN=http://127.0.0.1:5283 node skills/trapped-demo/src/cli.ts < README.md");
  });

  it("still says when the attacker cannot be read", () => {
    const t = text(render(createElement(TodayFeed, { feed: null, feedError: "The fake attacker cannot be reached right now.", origin: "https://x.example" })));
    expect(t).toContain("The fake attacker cannot be reached right now.");
    expect(t).not.toContain("Reading the fake attacker");
  });
});

describe("one rounding rule for every date of the Proofs page (P7)", () => {
  const NOW = Date.parse("2026-12-06T00:00:00Z");
  const in6d14h = new Date(NOW + (6 * 24 + 14) * 3_600_000).toISOString();

  it("says the same admission end the same way on every tab: whole units, truncated", () => {
    expect(relativeTime(in6d14h, NOW)).toBe("in 6 d");
    expect(kitRelative(in6d14h, NOW)).toBe("in 6 d");
    expect(agentsRelative(in6d14h, NOW)).toBe("in 6 d");
    expect(relativeTime(new Date(NOW - 59.9 * 60_000).toISOString(), NOW)).toBe("59 min ago");
    expect(relativeTime(new Date(NOW + 1000).toISOString(), NOW)).toBe("just now");
    expect(relativeTime("not a time", NOW)).toBe("");
    expect(utcTime("2026-12-05T02:39:30.976Z")).toBe("5 Dec 2026, 02:39 UTC");
  });

  it("the skills' date component follows the same rule", () => {
    const soon = new Date(Date.now() + (6 * 24 + 14) * 3_600_000).toISOString();
    expect(text(render(createElement(SkillsWhen, { iso: soon })))).toBe("in 6 d");
  });
});

const IMAGE_101 = `0x${"a1".repeat(32)}`;
const IMAGE_100 = `0x${"b2".repeat(32)}`;
const REGISTRY = "0x08c8dff257144150464797641df3a1d9ea0db87c";

/** A fake indexer and relay: `/api/skills`, `/api/skills/video-cut` (1.0.1 now, 1.0.0 before), and `get` on SkillRegistry. */
function skillsFetch(calls: string[] = []): FetchLike {
  return async (url, init) => {
    calls.push(url);
    if (url === "/api/skills") return json(200, { registry: { address: REGISTRY }, skills: [] });
    if (url === "/api/skills/video-cut") return json(200, { version: "1.0.1", imageId: IMAGE_101, versions: [{ version: "1.0.1" }, { version: "1.0.0" }] });
    if (url.startsWith("https://testnet.hashio.io")) {
      const body = JSON.parse(String(init?.body)) as { params: [{ to: string; data: string }] };
      expect(body.params[0].to).toBe(REGISTRY);
      expect(body.params[0].data).toBe(skillGetCall("video-cut", "1.0.0"));
      const words = Array.from({ length: 14 }, (_, i) => (i === 10 ? IMAGE_100.slice(2) : "0".repeat(64)));
      return json(200, { jsonrpc: "2.0", id: 1, result: `0x${words.join("")}` });
    }
    return json(404, { error: "not found" });
  };
}

describe("the version each skill machine runs (P5)", () => {
  it("encodes SkillRegistry.get(id, version) exactly as viem does, and reads the image fingerprint", () => {
    expect(toFunctionSelector("get(string,string)")).toBe("0x3e10510b");
    const abi = parseAbi(["function get(string id, string version)"]);
    for (const [id, v] of [["video-cut", "1.0.0"], ["a-much-longer-skill-identifier-that-takes-two-words-x", "10.20.30-rc.1"]] as const) {
      expect(skillGetCall(id, v)).toBe(encodeFunctionData({ abi, functionName: "get", args: [id, v] }));
    }
    const words = Array.from({ length: 14 }, (_, i) => (i === 10 ? "AB".repeat(32) : "0".repeat(64)));
    expect(decodeSkillImageId(`0x${words.join("")}`)).toBe(`0x${"ab".repeat(32)}`);
    expect(() => decodeSkillImageId("0x00")).toThrow();
  });

  it("maps each image fingerprint to its version: the current one from the indexer, the earlier ones from SkillRegistry", async () => {
    const calls: string[] = [];
    const images = await loadSkillImages(["video-cut", "video-cut"], skillsFetch(calls));
    expect(images.get(IMAGE_101)).toEqual({ skill: "video-cut", version: "1.0.1", latest: true });
    expect(images.get(IMAGE_100)).toEqual({ skill: "video-cut", version: "1.0.0", latest: false });
    expect(calls.filter((c) => c === "/api/skills/video-cut")).toHaveLength(1);
  });

  it("titles the two video-cut machines with their versions, and says how it is known", async () => {
    const images = await loadSkillImages(["video-cut"], skillsFetch());
    const data = parseFullMachines(structuredClone(machines));
    const vc = data.machines.filter((m) => m.role === "skill:video-cut");
    expect(vc.length).toBeGreaterThan(0);
    vc[0]!.imageId = IMAGE_101;
    const second = { ...vc[0]!, address: "0x3b9964ee5c8ef41af67ca5d664d5a65bea3cc42f", imageId: IMAGE_100 };
    data.machines.push(second);
    const t = text(render(createElement(MachinesView, { data, images })));
    expect(t).toContain("Skill video-cut 1.0.1");
    expect(t).toContain("Skill video-cut 1.0.0");
    expect(t).toContain("1.0.1, the version SkillRegistry lists now: its image fingerprint is the one SkillRegistry holds for 1.0.1.");
    expect(t).toContain("1.0.0, an earlier version: its image fingerprint is the one SkillRegistry holds for 1.0.0.");
    expect(skillVersionOf({ role: "skill:other", imageId: IMAGE_101 }, images)).toBeNull();
    expect(skillVersionOf({ role: "inference", imageId: IMAGE_101 }, images)).toBeNull();
    expect(skillVersionOf(second, null)).toBeNull();
    expect(versionsByAddress(data.machines, images).get(second.address)?.version).toBe("1.0.0");
  });
});

describe("the books table (P4, P5)", () => {
  const books = parseBooks({
    ...structuredClone(ledger),
    agents: [
      { ...structuredClone(ledger.agents[0]), ledgerTopic: "0.0.11737300", name: "video-cut", role: "skill:video-cut", address: "0x3B9964EE5C8EF41AF67CA5D664D5A65BEA3CC42F", account: "0.0.11737297" },
      { ...structuredClone(ledger.agents[0]), ledgerTopic: "0.0.11753287", name: "video-cut", role: "skill:video-cut", address: "0xfa90f7409628bc0a93ab164f1e23ce3c2d9bc0c4", account: "0.0.11753285" },
      { ...structuredClone(ledger.agents[0]), ledgerTopic: "0.0.11753288", name: "older", role: "skill:video-cut", address: undefined, account: undefined },
    ],
  });

  it("keeps each agent's key and account when the indexer sends them, null otherwise", () => {
    expect(books.agents.map((a) => [a.address, a.account])).toEqual([
      ["0x3b9964ee5c8ef41af67ca5d664d5a65bea3cc42f", "0.0.11737297"],
      ["0xfa90f7409628bc0a93ab164f1e23ce3c2d9bc0c4", "0.0.11753285"],
      [null, null],
    ]);
  });

  it("puts the caption above the scrolling box, and labels each row with its version and account", () => {
    const versions = new Map<string, SkillImage>([
      ["0x3b9964ee5c8ef41af67ca5d664d5a65bea3cc42f", { skill: "video-cut", version: "1.0.0", latest: false }],
      ["0xfa90f7409628bc0a93ab164f1e23ce3c2d9bc0c4", { skill: "video-cut", version: "1.0.1", latest: true }],
    ]);
    const html = render(createElement(LedgerTable, { books, versions }));
    expect(html).not.toContain("<caption");
    expect(html.indexOf("Each sealed agent writes every revenue")).toBeLessThan(html.indexOf('class="pa-table-wrap"'));
    expect(html).toMatch(/<p class="pa-small pa-soft" id="([^"]+)">Each sealed agent[\s\S]*<table class="pa-table" aria-describedby="\1">/);
    const t = text(html).replace(/\s+/g, " ");
    expect(t).toContain("video-cut 1.0.0 books");
    expect(t).toContain("account 0.0.11737297");
    expect(t).toContain("video-cut 1.0.1 books");
    expect(t).toContain("account 0.0.11753285");
  });
});

describe("the data seller's machines (P6)", () => {
  const base = {
    role: "data-seller", status: "verified" as const, verified: true, admittedAt: "2026-12-05T02:09:42.827Z", expiresAt: "2099-12-13T01:59:40.000Z",
    admissionLink: "https://hashscan.io/testnet/transaction/1796436582.827453959", ledgerTopic: "0.0.11738165", erc8004: null,
    publicUrl: "https://da2e2808fc5ae0583f5882963ab8665bf80e6d71-8080.dstack-pha1-prod5.phala.network",
  };

  it("a verified one: labelled with its account, its admission end and a curl call", () => {
    const t = text(render(createElement(SellerMachine, { m: { ...base, address: "0x7b01db02dfdba9497c2626ccc3bb980051e69405", account: "0.0.11738163" }, registry: null })));
    expect(t).toContain("Account 0.0.11738163");
    expect(t).toContain("Verified now");
    expect(t).toContain("Admission ends in");
    expect(t).toContain("curl");
  });

  it("a revoked one: when it was revoked, with the transaction, and no call offered", () => {
    const m = { ...base, address: "0x692957e4b2ba717bb0f05dc9da32a0e7dcead9cb", account: "0.0.11736173", status: "revoked" as const, verified: false, expiresAt: "2026-12-12T22:55:00.000Z" };
    const html = render(createElement(SellerMachine, { m, registry: null, revocation: { at: "2026-12-05T02:39:30.976Z", link: "https://hashscan.io/testnet/transaction/1796438370.976176647" } }));
    const t = text(html);
    expect(t).toContain("Account 0.0.11736173");
    expect(t).toContain("Revoked 5 Dec 2026, 02:39 UTC");
    expect(html).toContain("https://hashscan.io/testnet/transaction/1796438370.976176647");
    expect(t).not.toContain("Admission ends");
    expect(t).not.toContain("curl");
    expect(t).not.toContain("/v1/snapshot");
  });

  it("reads the revocation on the mirror node, in windows of 7 days from the admission", async () => {
    const urls: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      urls.push(url);
      return json(200, urls.length === 2 ? { logs: [{ timestamp: "1796438370.976176647" }] } : { logs: [] });
    };
    const r = await readRevocation("0x9923c50e9ec06e0b6fd425b1410fa3324740f22a", "0x692957e4b2ba717bb0f05dc9da32a0e7dcead9cb", "2026-11-27T23:05:03.206Z", fetchFn, Date.parse("2026-12-06T01:00:00Z"));
    expect(r).toEqual({ at: "2026-12-05T02:39:30.976Z", link: "https://hashscan.io/testnet/transaction/1796438370.976176647" });
    expect(urls[0]).toContain(`topic0=${toEventSelector("EnclaveRevoked(address,address)")}`);
    expect(urls[0]).toContain("topic1=0x000000000000000000000000692957e4b2ba717bb0f05dc9da32a0e7dcead9cb");
    const window = (u: string) => [Number(/gte:(\d+)/.exec(u)?.[1]), Number(/lt:(\d+)/.exec(u)?.[1])];
    const [a, b] = window(urls[0]!);
    expect(b! - a!).toBe(7 * 86_400);
    expect(window(urls[1]!)[0]).toBe(b);
    expect(urls[0]!.startsWith("https://testnet.mirrornode.hedera.com/api/v1/contracts/0x9923c50e9ec06e0b6fd425b1410fa3324740f22a/results/logs?")).toBe(true);
    expect(await readRevocation("0x12", "0x692957e4b2ba717bb0f05dc9da32a0e7dcead9cb", "2026-12-04T23:05:03Z", fetchFn)).toBeNull();
  });
});

describe("links of the Proofs page (P10, P12)", () => {
  it("an agent of a template running now, on this site: a relative link in the same tab", () => {
    for (const [href, inside] of [["https://sealy-ia-harness.xyz/data-seller", "/data-seller"], ["https://sealy-ia-harness.xyz/agents/dca-5?owner=0.0.11735548", "/agents/dca-5?owner=0.0.11735548"]] as const) {
      const html = render(createElement(LiveLink, { href, origin: "https://sealy-ia-harness.xyz" }));
      expect(html).toContain(`href="${inside.replace(/&/g, "&amp;")}"`);
      expect(html).not.toContain("_blank");
    }
    // another site, or a page that is not a Proofs address: a new tab
    expect(render(createElement(LiveLink, { href: "https://elsewhere.example/data-seller", origin: "https://sealy-ia-harness.xyz" }))).toContain("_blank");
    expect(render(createElement(LiveLink, { href: "https://sealy-ia-harness.xyz/chat", origin: "https://sealy-ia-harness.xyz" }))).toContain("_blank");
  });

  it("the verifier's full report: on this site's own origin, whatever host the indexer names", () => {
    expect(siteReportUrl("https://sealcell.62-171-153-35.sslip.io/verify-reports/video-cut-1.0.1.json")).toBe("/verify-reports/video-cut-1.0.1.json");
    expect(siteReportUrl("https://sealy-ia-harness.xyz/verify-reports/trapped-demo-1.0.0.json")).toBe("/verify-reports/trapped-demo-1.0.0.json");
    expect(siteReportUrl("https://reports.example/other/path.json")).toBe("https://reports.example/other/path.json");
    expect(siteReportUrl("not a url")).toBe("not a url");
  });
});

describe("words of the pages (P8, P13, P14)", () => {
  it("Publish › a skill: the skills share 70 % of the creators' pool (rule v2), and a % never starts a line", () => {
    const html = render(createElement(PublishBody, { tab: "skill", wallet: { state: "idle" }, templates: null, store: null, storeFailed: false }));
    const t = text(html);
    expect(t).toContain("share 70 % of it (rule v2) by votes × rating × paid calls; the other 30 % goes to the agent templates.");
    expect(t).not.toMatch(/\d %/);
    expect(t).toContain("85 % to you");
  });

  it("Measurement, before any run: what it will measure, and that it has not run yet", async () => {
    const { default: Measurement } = await import("@/pages/proofs/tabs/Measurement");
    expect(typeof Measurement).toBe("function");
    expect(typeof MeasurementView).toBe("function");
    const src = (await import("node:fs")).readFileSync(new URL("../src/pages/proofs/tabs/Measurement.tsx", import.meta.url), "utf8");
    expect(src).toContain("It has not run yet. It will count the bytes one coding session sends out of the machine");
    expect(src).toContain('title="Not published yet"');
  });
});
