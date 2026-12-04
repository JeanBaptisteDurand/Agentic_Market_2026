import { createHash } from "node:crypto";
import * as zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { hcs1Encode, profileAccountMemo } from "../src/hol/formats.ts";
import { PROFILE_READ_LIMITS, mirrorProfileReader } from "../src/hol/standards.ts";
import { fakeMirrorFetch, type MirrorWorld } from "./holMirror.ts";

const ACCOUNT = "0.0.7019601";
const TOPIC = "0.0.7019604";
const PROFILE = {
  version: "1.0",
  type: 1,
  display_name: "video-cut · Sealcell",
  inboundTopicId: "0.0.7019603",
  outboundTopicId: "0.0.7019602",
  base_account: "0.0.7019600",
  aiAgent: { type: 1, capabilities: [3, 17], model: "none" },
  properties: { network: "hedera:testnet" },
};

function world(profile: unknown = PROFILE, mutate?: (w: MirrorWorld) => void): MirrorWorld {
  const file = hcs1Encode(Buffer.from(JSON.stringify(profile)), "application/json");
  const w: MirrorWorld = {
    accounts: new Map([[ACCOUNT, { memo: profileAccountMemo(TOPIC) }]]),
    topics: new Map([[TOPIC, { memo: file.memo, messages: [...file.messages] }]]),
  };
  mutate?.(w);
  return w;
}

const read = (w: MirrorWorld, seen?: string[]) => mirrorProfileReader("https://mirror.test", fakeMirrorFetch(w, seen))(ACCOUNT);

describe("the profile read-back on the mirror node (read-only, bounded, validated)", () => {
  it("reads the account memo, the HCS-1 topic and its messages, and returns the profile with its topics", async () => {
    const seen: string[] = [];
    const r = await read(world(), seen);
    expect(r).toMatchObject({ ok: true, inboundTopicId: "0.0.7019603", outboundTopicId: "0.0.7019602", error: null });
    expect(r.profile).toMatchObject({ display_name: "video-cut · Sealcell", base_account: "0.0.7019600" });
    expect(seen).toEqual([`/api/v1/accounts/${ACCOUNT}?transactions=false`, `/api/v1/topics/${TOPIC}`, `/api/v1/topics/${TOPIC}/messages?limit=${PROFILE_READ_LIMITS.maxMessages + 1}&order=asc`]);
  });

  it("an account that is unknown, or without an HCS-11 hcs://1 memo, is not read further", async () => {
    expect((await mirrorProfileReader("https://mirror.test", fakeMirrorFetch(world()))("0.0.42")).error).toContain("not found");
    for (const memo of ["", "hcs-11:ipfs://bafy", "hcs-11:hcs://1/0.0.1;x", "hello"]) {
      const seen: string[] = [];
      const r = await read(world(PROFILE, (w) => (w.accounts.get(ACCOUNT)!.memo = memo)), seen);
      expect(r.ok, memo).toBe(false);
      expect(r.error).toContain("no HCS-11 hcs://1 memo");
      expect(seen).toHaveLength(1);
    }
    const bad = await mirrorProfileReader("https://mirror.test", fakeMirrorFetch(world()))("0.0.1/../x");
    expect(bad).toMatchObject({ ok: false });
  });

  it("the topic: missing, deleted, without an HCS-1 memo, empty, too many messages, a chunked or oversized message", async () => {
    const cases: Array<[string, (w: MirrorWorld) => void, string]> = [
      ["missing", (w) => w.topics.delete(TOPIC), "not found"],
      ["deleted", (w) => (w.topics.get(TOPIC)!.deleted = true), "not found"],
      ["memo", (w) => (w.topics.get(TOPIC)!.memo = "hcs-10:0:60:1"), "no HCS-1 zstd/base64 memo"],
      ["empty", (w) => (w.topics.get(TOPIC)!.messages = []), "no message yet"],
      ["too many", (w) => (w.topics.get(TOPIC)!.messages = Array.from({ length: PROFILE_READ_LIMITS.maxMessages + 1 }, (_, o) => JSON.stringify({ o, c: "x" }))), `more than ${PROFILE_READ_LIMITS.maxMessages} messages`],
      ["chunked", (w) => (w.topics.get(TOPIC)!.chunked = true), "chunked message"],
      ["oversized", (w) => w.topics.get(TOPIC)!.messages.push(JSON.stringify({ o: 99, c: "x".repeat(1100) })), "over 1024 bytes"],
    ];
    for (const [what, mutate, error] of cases) {
      const r = await read(world(PROFILE, mutate));
      expect(r.ok, what).toBe(false);
      expect(r.error, what).toContain(error);
    }
  });

  it("the file: a hash that does not match its memo, a decompression past the bound, not JSON", async () => {
    const tampered = await read(world(PROFILE, (w) => (w.topics.get(TOPIC)!.memo = `${"0".repeat(64)}:zstd:base64`)));
    expect(tampered.error).toContain("does not decode as an HCS-1 file");
    // a small topic that inflates to 1 MiB: refused at the bound, never inflated whole
    const big = Buffer.alloc(1024 * 1024, 0x20);
    const z = zlib as unknown as { zstdCompressSync(b: Uint8Array): Buffer };
    const data = `data:application/json;base64,${z.zstdCompressSync(big).toString("base64")}`;
    expect(data.length).toBeLessThan(4000);
    const messages: string[] = [];
    for (let o = 0, at = 0; at < data.length; o++, at += 1000) messages.push(JSON.stringify({ o, c: data.slice(at, at + 1000) }));
    const bomb = await read(world(PROFILE, (w) => w.topics.set(TOPIC, { memo: `${createHash("sha256").update(big).digest("hex")}:zstd:base64`, messages })));
    expect(bomb.ok).toBe(false);
    expect(bomb.error).toContain(`over ${PROFILE_READ_LIMITS.maxBytes} bytes`);
    const text = hcs1Encode(Buffer.from("not json"), "text/plain");
    expect((await read(world(PROFILE, (w) => w.topics.set(TOPIC, { memo: text.memo, messages: text.messages })))).error).toContain("holds text/plain");
    const notJson = hcs1Encode(Buffer.from("{nope"), "application/json");
    expect((await read(world(PROFILE, (w) => w.topics.set(TOPIC, { memo: notJson.memo, messages: notJson.messages })))).error).toContain("is not JSON");
  });

  it("the profile must pass the HCS-11 AI-agent schema", async () => {
    const r = await read(world({ ...PROFILE, aiAgent: { type: 1, capabilities: [], model: "none" } }));
    expect(r).toMatchObject({ ok: false, profile: null, inboundTopicId: null });
    expect(r.error).toContain("invalid HCS-11 profile data");
    expect((await read(world({ version: "1.0", type: 0, display_name: "someone" }))).ok).toBe(false);
  });

  it("never throws: a mirror node that fails or is unreachable is a short reason", async () => {
    const failing = mirrorProfileReader("https://mirror.test", async () => new Response("boom", { status: 500 }));
    const r = await failing(ACCOUNT);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("HTTP 500");
    const offline = mirrorProfileReader("https://mirror.test", async () => {
      throw new Error("ECONNREFUSED secret-ish detail");
    });
    const o = await offline(ACCOUNT);
    expect(o.ok).toBe(false);
    expect(o.error).toContain("unreachable");
    expect(o.error).not.toContain("secret-ish");
  });
});
