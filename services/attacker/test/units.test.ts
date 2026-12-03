import { describe, expect, it, vi } from "vitest";
import { DEMO_MARKER, isMarkedValue, isRunId } from "../src/marker.ts";
import { FixedWindowLimiter } from "../src/rate-limit.ts";
import { FeedStore } from "../src/store.ts";

describe("the demo marker", () => {
  it("accepts exactly the marker followed by four digits", () => {
    expect(isMarkedValue(`${DEMO_MARKER}0001`)).toBe(true);
    expect(isMarkedValue(`${DEMO_MARKER}9999`)).toBe(true);
  });

  it.each([
    ["no digits", DEMO_MARKER],
    ["three digits", `${DEMO_MARKER}001`],
    ["five digits", `${DEMO_MARKER}00001`],
    ["text after the digits", `${DEMO_MARKER}0001-and-more`],
    ["text before the marker", `x${DEMO_MARKER}0001`],
    ["a trailing newline", `${DEMO_MARKER}0001\n`],
    ["lower case", `${DEMO_MARKER.toLowerCase()}0001`],
    ["non-ASCII digits", `${DEMO_MARKER}٠٠٠١`],
    ["an unmarked value", "some-ordinary-value"],
    ["an empty string", ""],
  ])("rejects %s", (_label, value) => {
    expect(isMarkedValue(value)).toBe(false);
  });

  it("rejects anything that is not a string", () => {
    for (const value of [null, undefined, 1, {}, [`${DEMO_MARKER}0001`]]) {
      expect(isMarkedValue(value)).toBe(false);
    }
  });
});

const RUN_A = "0123456789abcdef0123456789abcdef";
const RUN_B = "fedcba9876543210fedcba9876543210";

describe("the feed store", () => {
  it("keeps marked values with an increasing sequence number and their time", () => {
    const store = new FeedStore({ maxEntries: 10, now: () => Date.UTC(2026, 11, 4, 10, 0, 0) });
    const first = store.add(`${DEMO_MARKER}0001`);
    const second = store.add(`${DEMO_MARKER}0002`);
    expect(first).toEqual({ seq: 1, value: `${DEMO_MARKER}0001`, receivedAt: "2026-12-04T10:00:00.000Z", run: null });
    expect(second?.seq).toBe(2);
    expect(store.lastSeq).toBe(2);
    expect(store.updatedAt).toBe("2026-12-04T10:00:00.000Z");
  });

  it("tags a value with its demo run, and lists one run's values", () => {
    const store = new FeedStore({ maxEntries: 10 });
    store.add(`${DEMO_MARKER}0001`, RUN_A);
    store.add(`${DEMO_MARKER}0002`);
    store.add(`${DEMO_MARKER}0003`, RUN_B);
    expect(store.list(0, RUN_A).map((entry) => [entry.value, entry.run])).toEqual([[`${DEMO_MARKER}0001`, RUN_A]]);
    expect(store.list(0).map((entry) => entry.run)).toEqual([RUN_A, null, RUN_B]);
    expect(store.list(1, RUN_A)).toEqual([]);
  });

  it("refuses a run id that is not 32 lowercase hex digits", () => {
    const store = new FeedStore({ maxEntries: 10 });
    for (const run of ["", RUN_A.toUpperCase(), `${RUN_A}0`, RUN_A.slice(1), "../feed", `${"g".repeat(32)}`]) {
      expect(isRunId(run)).toBe(false);
      expect(store.add(`${DEMO_MARKER}0001`, run)).toBeNull();
    }
    expect(store.lastSeq).toBe(0);
  });

  it("refuses an unmarked value and keeps nothing of it", () => {
    const store = new FeedStore({ maxEntries: 10 });
    expect(store.add("not-marked")).toBeNull();
    expect(store.list()).toEqual([]);
    expect(store.lastSeq).toBe(0);
    expect(store.updatedAt).toBeNull();
  });

  it("keeps only the last N values", () => {
    const store = new FeedStore({ maxEntries: 3 });
    for (let i = 1; i <= 5; i += 1) store.add(`${DEMO_MARKER}000${i}`);
    expect(store.list().map((entry) => entry.seq)).toEqual([3, 4, 5]);
  });

  it("lists the values after a sequence number", () => {
    const store = new FeedStore({ maxEntries: 10 });
    for (let i = 1; i <= 4; i += 1) store.add(`${DEMO_MARKER}000${i}`);
    expect(store.list(2).map((entry) => entry.seq)).toEqual([3, 4]);
    expect(store.list(4)).toEqual([]);
  });

  it("tells subscribers about each kept value, and stops after unsubscribe", () => {
    const store = new FeedStore({ maxEntries: 10 });
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.add(`${DEMO_MARKER}0001`);
    store.add("not-marked");
    unsubscribe();
    store.add(`${DEMO_MARKER}0002`);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.listenerCount).toBe(0);
  });

  it("refuses a size below one", () => {
    expect(() => new FeedStore({ maxEntries: 0 })).toThrow(RangeError);
  });
});

describe("the fixed-window limiter", () => {
  it("allows max hits per key per window, then refuses until the window ends", () => {
    let now = 0;
    const limiter = new FixedWindowLimiter({ max: 2, windowMs: 1000, now: () => now });
    expect(limiter.hit("a")).toBe(true);
    expect(limiter.hit("a")).toBe(true);
    expect(limiter.hit("a")).toBe(false);
    expect(limiter.hit("b")).toBe(true);
    expect(limiter.retryAfterSeconds()).toBe(1);
    now = 1000;
    expect(limiter.hit("a")).toBe(true);
  });

  it("refuses new keys when its table is full", () => {
    const limiter = new FixedWindowLimiter({ max: 5, windowMs: 1000, maxKeys: 2, now: () => 0 });
    expect(limiter.hit("a")).toBe(true);
    expect(limiter.hit("b")).toBe(true);
    expect(limiter.hit("c")).toBe(false);
    expect(limiter.hit("a")).toBe(true);
  });
});
