import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HashscanLink } from "../src/components/ui.tsx";
import { isFakeValue, readAttackerFeed, readSealedRun, FAKE_MARKER } from "../src/api/trapped.ts";
import { safeMediaUrl } from "../src/config.ts";
import { sealGeometry } from "../src/lib/guilloche.ts";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("what the site renders", () => {
  it("never injects HTML", () => {
    for (const file of sources(join(import.meta.dirname, "..", "src"))) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML|document\.write/);
    }
  });

  it("draws a HashScan link only for an allowed link without @", () => {
    const ok = render(<HashscanLink href="https://hashscan.io/testnet/transaction/0.0.88-1640084590-665216882">tx</HashscanLink>);
    expect(ok.container.querySelector("a")?.getAttribute("href")).toBe("https://hashscan.io/testnet/transaction/0.0.88-1640084590-665216882");
    const at = render(<HashscanLink href="https://hashscan.io/testnet/transaction/0.0.88@1640084590.665216882">tx</HashscanLink>);
    expect(at.container.querySelector("a")).toBeNull();
    const js = render(<HashscanLink href="javascript:alert(1)">tx</HashscanLink>);
    expect(js.container.querySelector("a")).toBeNull();
  });
});

describe("the trapped-skill demo", () => {
  it("shows only the marked fake values the attacker kept", async () => {
    expect(FAKE_MARKER).toBe("SEALCELL_FAKE_KEY_");
    expect(isFakeValue("SEALCELL_FAKE_KEY_0042")).toBe(true);
    expect(isFakeValue("SEALCELL_FAKE_KEY_0042x")).toBe(false);
    expect(isFakeValue("sk-live-1234")).toBe(false);
    const feed = {
      marker: FAKE_MARKER,
      updatedAt: "2026-12-05T08:00:00Z",
      lastSeq: 3,
      count: 3,
      entries: [
        { seq: 1, value: "SEALCELL_FAKE_KEY_0001", receivedAt: "2026-12-05T08:00:00Z" },
        { seq: 2, value: "a real secret that should never be here", receivedAt: "2026-12-05T08:00:01Z" },
        { seq: 3, value: "SEALCELL_FAKE_KEY_0003", receivedAt: "2026-12-05T08:00:02Z" },
      ],
    };
    const r = await readAttackerFeed(undefined, async () => new Response(JSON.stringify(feed), { status: 200 }));
    expect(r.ok && r.feed.entries.map((e) => e.value)).toEqual(["SEALCELL_FAKE_KEY_0001", "SEALCELL_FAKE_KEY_0003"]);
    const other = await readAttackerFeed(undefined, async () => new Response(JSON.stringify({ ...feed, marker: "OTHER_" }), { status: 200 }));
    expect(other.ok).toBe(false);
  });

  it("reads one run's values by its id, and keeps only that run's, whatever the feed says", async () => {
    const run = "0123456789abcdef0123456789abcdef";
    const urls: string[] = [];
    const feed = {
      marker: FAKE_MARKER,
      updatedAt: "2026-12-05T08:00:00Z",
      lastSeq: 2,
      count: 2,
      entries: [
        { seq: 1, value: "SEALCELL_FAKE_KEY_0001", receivedAt: "2026-12-05T08:00:00Z", run: null },
        { seq: 2, value: "SEALCELL_FAKE_KEY_0002", receivedAt: "2026-12-05T08:00:01Z", run: "f".repeat(32) },
      ],
    };
    const r = await readAttackerFeed({ run }, async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify(feed), { status: 200 });
    });
    expect(urls).toEqual([`/attacker/feed?run=${run}`]);
    expect(r.ok && r.feed.entries).toEqual([]);
    // A malformed run id or position never reaches the network.
    const never = async (): Promise<Response> => {
      throw new Error("no request expected");
    };
    expect((await readAttackerFeed({ run: "../x" }, never)).ok).toBe(false);
    expect((await readAttackerFeed({ run: "ABCDEF0123456789ABCDEF0123456789" }, never)).ok).toBe(false);
    expect((await readAttackerFeed({ since: -1 }, never)).ok).toBe(false);
    expect((await readSealedRun("run/../../x", never)).ok).toBe(false);
  });
});

describe("the site's settings", () => {
  it("takes a media address only from this site or over https without credentials", () => {
    expect(safeMediaUrl(undefined)).toBeNull();
    expect(safeMediaUrl("/media/left.mp4")).toBe("/media/left.mp4");
    expect(safeMediaUrl("https://cdn.example/left.mp4")).toBe("https://cdn.example/left.mp4");
    expect(safeMediaUrl("//evil.example/x.mp4")).toBeNull();
    expect(safeMediaUrl("javascript:alert(1)")).toBeNull();
    expect(safeMediaUrl("http://plain.example/x.mp4")).toBeNull();
    expect(safeMediaUrl("https://user:pw@cdn.example/x.mp4")).toBeNull();
  });
});

describe("the seal", () => {
  it("is drawn from the hash: the same hash, the same seal; another hash, another seal", () => {
    const a = sealGeometry(`0x${"12".repeat(32)}`);
    expect(sealGeometry(`0x${"12".repeat(32)}`)).toEqual(a);
    expect(sealGeometry(`0x${"13".repeat(32)}`).paths).not.toEqual(a.paths);
    expect(a.paths).toHaveLength(3);
  });
});
