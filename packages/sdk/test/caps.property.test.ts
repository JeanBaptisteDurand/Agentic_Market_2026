/**
 * Property tests of the init wallet's caps (I11): random sequences of payments, started at the
 * same time in batches, with give-backs and a clock that crosses midnight UTC. The memory guard
 * serializes in call order, so each decision is the model's (a sequential count per UTC day); and
 * whatever the order, a day's total never exceeds the daily cap, a call never exceeds the per-call cap.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createMemoryDayCounter, createSpendGuard, decideSpend, utcDay, type SpendCaps } from "../src/caps.ts";

const runs = (n: number) => Math.max(1, Math.round(n * Number(process.env.PROPERTY_SCALE ?? 1)));

type Op = { op: "reserve"; amount: bigint } | { op: "release"; pick: number } | { op: "tick"; ms: number };

const caps: fc.Arbitrary<SpendCaps> = fc.oneof(
  fc.constant({ perCall: 200_000n, daily: 1_000_000n }),
  fc.record({ perCall: fc.bigInt({ min: 1n, max: 2_000_000n }), daily: fc.bigInt({ min: 0n, max: 2_000_000n }) }),
);
/** Amounts around the caps: zero, negative, small, exactly a cap, one above. */
const amount = (c: SpendCaps) =>
  fc.oneof(
    fc.constantFrom(0n, -1n, 1n, c.perCall, c.perCall + 1n, c.daily, c.daily + 1n, c.daily - c.perCall),
    fc.bigInt({ min: 1n, max: c.perCall }),
    fc.bigInt({ min: -5n, max: 3_000_000n }),
  );
const op = (c: SpendCaps): fc.Arbitrary<Op> =>
  fc.oneof(
    { weight: 6, arbitrary: amount(c).map((a) => ({ op: "reserve" as const, amount: a })) },
    { weight: 2, arbitrary: fc.nat().map((pick) => ({ op: "release" as const, pick })) },
    { weight: 1, arbitrary: fc.oneof(fc.integer({ min: 0, max: 1500 }), fc.integer({ min: 0, max: 30 * 3_600_000 })).map((ms) => ({ op: "tick" as const, ms })) },
  );
/** A start a few seconds before a midnight UTC, between 2026 and 2030. */
const start = fc.tuple(fc.integer({ min: 0, max: 4 * 365 }), fc.integer({ min: -3000, max: 3000 })).map(([day, ms]) => Date.UTC(2026, 0, 1) + day * 86_400_000 + ms);

describe("createSpendGuard (properties)", () => {
  it("decides each payment as a sequential count per UTC day, and a day's total never exceeds the cap", async () => {
    await fc.assert(
      fc.asyncProperty(
        caps.chain((c) => fc.tuple(fc.constant(c), start, fc.array(fc.array(op(c), { minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 8 }))),
        async ([c, t0, batches]) => {
          let now = t0;
          const guard = createSpendGuard({ counter: createMemoryDayCounter(), caps: c, now: () => now });
          // the model: what is held per day, and the reservations not given back
          const held = new Map<string, bigint>();
          const open: Array<{ day: string; amount: bigint }> = [];
          for (const batch of batches) {
            const calls: Array<Promise<unknown>> = [];
            const checks: Array<(result: unknown) => void> = [];
            for (const o of batch) {
              if (o.op === "tick") continue; // the clock moves once the batch is done (below)
              if (o.op === "release") {
                if (open.length === 0) continue;
                const r = open.splice(o.pick % open.length, 1)[0]!;
                held.set(r.day, (held.get(r.day) ?? 0n) - r.amount < 0n ? 0n : (held.get(r.day) ?? 0n) - r.amount);
                calls.push(guard.release(r.day, r.amount));
                checks.push(() => undefined);
                continue;
              }
              const day = utcDay(now);
              const want = decideSpend(o.amount, held.get(day) ?? 0n, c);
              if (want.allowed) {
                held.set(day, want.spentAfter);
                open.push({ day, amount: o.amount });
              }
              calls.push(guard.reserve(o.amount));
              checks.push((result) => {
                const got = result as Awaited<ReturnType<typeof guard.reserve>>;
                expect(got.day).toBe(day);
                expect(got.allowed).toBe(want.allowed);
                if (!want.allowed && !got.allowed) expect(got.reason).toBe(want.reason);
                if (got.allowed) {
                  expect(o.amount > 0n && o.amount <= c.perCall).toBe(true);
                  expect(got.spentAfter <= c.daily).toBe(true);
                }
              });
            }
            const results = await Promise.all(calls);
            results.forEach((r, i) => checks[i]!(r));
            for (const total of held.values()) expect(total <= c.daily).toBe(true);
            expect(await guard.spentToday()).toBe(held.get(utcDay(now)) ?? 0n);
            for (const o of batch) if (o.op === "tick") now += o.ms;
          }
        },
      ),
      { numRuns: runs(300) },
    );
  });

  it("utcDay changes exactly at 00:00:00.000 UTC", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100 * 365 }), (day) => {
        const midnight = Date.UTC(2000, 0, 1) + day * 86_400_000;
        expect(utcDay(midnight - 1)).not.toBe(utcDay(midnight));
        expect(utcDay(midnight)).toBe(utcDay(midnight + 86_399_999));
        expect(utcDay(midnight)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }),
      { numRuns: runs(300) },
    );
  });
});
