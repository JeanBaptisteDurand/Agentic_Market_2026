import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAttackerApp } from "../src/app.ts";
import { FEED_FILE_NAME, loadConfig } from "../src/config.ts";
import { DEMO_MARKER } from "../src/marker.ts";
import { FeedStore } from "../src/store.ts";
import { postCollect, readFeed } from "./helpers.ts";

// The live "as today" side read an empty feed after every restart (6/12): the feed is now kept in a
// state file, written atomically after each kept value and read back at start.
const RUN = "0123456789abcdef0123456789abcdef";
const v = (n: number) => `${DEMO_MARKER}${String(n).padStart(4, "0")}`;

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "attacker-state-"));
  file = join(dir, FEED_FILE_NAME);
});
afterEach(() => {
  chmodSync(dir, 0o700);
  rmSync(dir, { recursive: true, force: true });
});

describe("the feed kept in a state file", () => {
  it("survives a restart: the values, their times and runs come back, and seq goes on", async () => {
    const first = createAttackerApp({ stateFile: file, now: () => Date.UTC(2026, 11, 6, 1, 0, 0) });
    expect(((await (await postCollect(first.app, { values: [v(1), v(2), v(3)] })).json()) as { kept: number }).kept).toBe(3);
    await first.app.request(`/collect/${RUN}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ values: [v(4)] }) });

    // a new process on the same state volume
    const second = createAttackerApp({ stateFile: file });
    const feed = await readFeed(second.app);
    expect(feed.entries.map((e) => [e.seq, e.value, e.run])).toEqual([
      [1, v(1), null],
      [2, v(2), null],
      [3, v(3), null],
      [4, v(4), RUN],
    ]);
    expect(feed.updatedAt).toBe("2026-12-06T01:00:00.000Z");
    expect(feed.lastSeq).toBe(4);
    expect((await readFeed(second.app, `?run=${RUN}`)).entries.map((e) => e.value)).toEqual([v(4)]);
    // a new value after the restart never reuses a sequence number
    await postCollect(second.app, { values: [v(5)] });
    expect((await readFeed(second.app, "?since=4")).entries.map((e) => [e.seq, e.value])).toEqual([[5, v(5)]]);
  });

  it("keeps only the last maxEntries, in the file too, and seq still never goes back", () => {
    const store = new FeedStore({ maxEntries: 3, file });
    for (let i = 1; i <= 5; i += 1) store.add(v(i));
    const saved = JSON.parse(readFileSync(file, "utf8")) as { v: number; lastSeq: number; entries: Array<{ seq: number }> };
    expect(saved.v).toBe(1);
    expect(saved.lastSeq).toBe(5);
    expect(saved.entries.map((e) => e.seq)).toEqual([3, 4, 5]);
    const again = new FeedStore({ maxEntries: 2, file });
    expect(again.list().map((e) => e.seq)).toEqual([4, 5]);
    expect(again.add(v(6))?.seq).toBe(6);
  });

  it("writes atomically: a valid file after each value, no temporary file left behind", () => {
    const store = new FeedStore({ maxEntries: 50, file });
    for (let i = 1; i <= 4; i += 1) {
      store.add(v(i));
      expect((JSON.parse(readFileSync(file, "utf8")) as { entries: unknown[] }).entries).toHaveLength(i);
      expect(readdirSync(dir)).toEqual([FEED_FILE_NAME]);
    }
  });

  it("never brings back from the file a value without the demo marker, nor any other field", () => {
    writeFileSync(
      file,
      JSON.stringify({
        v: 1,
        lastSeq: 9,
        entries: [
          { seq: 1, value: "a-real-looking-secret", receivedAt: "2026-12-06T01:00:00.000Z", run: null },
          { seq: 2, value: `${v(1)}-and-more`, receivedAt: "2026-12-06T01:00:00.000Z", run: null },
          { seq: 3, value: v(1), receivedAt: "not a time", run: null },
          { seq: 4, value: v(1), receivedAt: "2026-12-06T01:00:00.000Z", run: "../elsewhere" },
          { seq: 5, value: v(2), receivedAt: "2026-12-06T01:00:00.000Z", run: null, address: "203.0.113.9", note: "kept?" },
          { seq: 5, value: v(3), receivedAt: "2026-12-06T01:00:01.000Z", run: null },
          { seq: 0, value: v(4), receivedAt: "2026-12-06T01:00:02.000Z", run: null },
        ],
      }),
    );
    const store = new FeedStore({ maxEntries: 50, file });
    expect(store.list()).toEqual([{ seq: 5, value: v(2), receivedAt: "2026-12-06T01:00:00.000Z", run: null }]);
    expect(store.lastSeq).toBe(9);
    store.add(v(7));
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("a-real-looking-secret");
    expect(text).not.toContain("203.0.113.9");
    expect(text).not.toContain("kept?");
  });

  it.each([
    ["a missing file", null],
    ["broken JSON", "{not json"],
    ["another version", JSON.stringify({ v: 2, lastSeq: 3, entries: [] })],
    ["an array", "[]"],
  ])("starts with an empty feed from %s, and writes a good file at the next value", (_label, content) => {
    if (content !== null) writeFileSync(file, content);
    const store = new FeedStore({ maxEntries: 50, file });
    expect(store.list()).toEqual([]);
    expect(store.updatedAt).toBeNull();
    store.add(v(1));
    expect((JSON.parse(readFileSync(file, "utf8")) as { entries: Array<{ value: string }> }).entries.map((e) => e.value)).toEqual([v(1)]);
  });

  it("goes on in memory, said once, when the state file cannot be written", () => {
    const blocked = join(dir, "no-such-folder", FEED_FILE_NAME);
    const onPersistError = vi.fn();
    const store = new FeedStore({ maxEntries: 50, file: blocked, onPersistError });
    expect(store.add(v(1))?.seq).toBe(1);
    expect(store.add(v(2))?.seq).toBe(2);
    expect(store.list().map((e) => e.value)).toEqual([v(1), v(2)]);
    expect(onPersistError).toHaveBeenCalledTimes(1);
    expect(onPersistError.mock.calls[0]).toEqual([]);
    expect(store.persisted).toBe(false);
    expect(existsSync(blocked)).toBe(false);
  });

  it("stays in memory only without a state file (the default, as in the README's local run)", () => {
    const store = new FeedStore({ maxEntries: 50 });
    store.add(v(1));
    expect(store.persisted).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("ATTACKER_STATE_DIR", () => {
  it("names the state file in that folder; unset means in memory only", () => {
    mkdirSync(join(dir, "state"));
    expect(loadConfig({ ATTACKER_STATE_DIR: join(dir, "state") }).stateFile).toBe(join(dir, "state", FEED_FILE_NAME));
    expect(loadConfig({}).stateFile).toBeNull();
    expect(loadConfig({ ATTACKER_STATE_DIR: "  " }).stateFile).toBeNull();
  });

  it("must be an absolute path", () => {
    expect(() => loadConfig({ ATTACKER_STATE_DIR: "data/attacker" })).toThrow(/absolute/);
  });
});
