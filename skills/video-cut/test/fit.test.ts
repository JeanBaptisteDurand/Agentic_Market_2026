import { describe, expect, it } from "vitest";
import { apportion, fitPlan } from "../src/worker/fit.ts";

const durations = new Map([
  ["a.mp4", 12],
  ["b.mp4", 12],
  ["c.mkv", 10],
]);

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

describe("apportion", () => {
  it("splits whole units in proportion, largest remainder first", () => {
    expect(apportion(10, [1, 1, 1])).toEqual([4, 3, 3]);
    expect(apportion(7, [2, 1])).toEqual([5, 2]);
    expect(apportion(0, [1, 2])).toEqual([0, 0]);
    expect(sum(apportion(101, [3, 5, 7, 11]))).toBe(101);
  });
});

describe("fitPlan", () => {
  it("keeps a plan that already matches the target", () => {
    const fit = fitPlan(
      [
        { clip: "a.mp4", from: 0, to: 10 },
        { clip: "b.mp4", from: 1, to: 11 },
        { clip: "c.mkv", from: 0, to: 10 },
      ],
      durations,
      30,
      30,
    );
    expect(fit.fit).toBe("exact");
    expect(fit.segments.map((s) => s.contentFrames)).toEqual([300, 300, 300]);
    expect(fit.totalFrames).toBe(900);
    expect(fit.holdFrames).toBe(0);
  });

  it("shortens every segment in proportion when the plan is too long", () => {
    const fit = fitPlan(
      [
        { clip: "a.mp4", from: 0, to: 10 },
        { clip: "b.mp4", from: 0, to: 10 },
      ],
      durations,
      10,
      30,
    );
    expect(fit.fit).toBe("shortened");
    expect(fit.segments.map((s) => s.contentFrames)).toEqual([150, 150]);
    expect(sum(fit.segments.map((s) => s.outFrames))).toBe(300);
  });

  it("lengthens segments inside their clips when the plan is too short", () => {
    const fit = fitPlan(
      [
        { clip: "a.mp4", from: 0, to: 2 },
        { clip: "c.mkv", from: 8, to: 9 },
      ],
      durations,
      10,
      30,
    );
    expect(fit.fit).toBe("extended");
    // c.mkv can only grow to its end (9 s → 10 s); a.mp4 takes the rest.
    expect(fit.segments.map((s) => s.contentFrames)).toEqual([240, 60]);
    expect(fit.holdFrames).toBe(0);
    expect(sum(fit.segments.map((s) => s.outFrames))).toBe(300);
  });

  it("holds the last frame when the clips run out", () => {
    const fit = fitPlan([{ clip: "c.mkv", from: 4, to: 6 }], durations, 15, 30);
    expect(fit.segments[0]?.contentFrames).toBe(180);
    expect(fit.holdFrames).toBe(270);
    expect(fit.segments[0]?.outFrames).toBe(450);
  });

  it("always returns the target in whole frames, for any mix of segments", () => {
    for (const target of [5, 7.5, 13, 30, 60]) {
      const fit = fitPlan(
        [
          { clip: "a.mp4", from: 0.25, to: 1.1 },
          { clip: "b.mp4", from: 3, to: 11.9 },
          { clip: "c.mkv", from: 2, to: 2.6 },
          { clip: "a.mp4", from: 5, to: 9 },
        ],
        durations,
        target,
        30,
      );
      expect(sum(fit.segments.map((s) => s.outFrames))).toBe(Math.round(target * 30));
      for (const segment of fit.segments) expect(segment.contentFrames).toBeGreaterThan(0);
    }
  });
});
