import { describe, expect, it } from "vitest";
import { parseUsdc } from "../src/amounts.ts";
import { createMemoryDayCounter, createSpendGuard, decideSpend, utcDay, type DayCounter } from "../src/caps.ts";

describe("decideSpend (I11)", () => {
  it("refuses a price of 2 USDC with a per-call cap of 0.20, and signs a pack at 0.15", () => {
    expect(decideSpend(parseUsdc("2"), 0n)).toMatchObject({ allowed: false, reason: "over-per-call-cap" });
    expect(decideSpend(parseUsdc("0.15"), 0n)).toEqual({ allowed: true, spentAfter: 150_000n });
  });

  it("allows exactly the caps, and not one unit more", () => {
    expect(decideSpend(parseUsdc("0.20"), 0n).allowed).toBe(true);
    expect(decideSpend(parseUsdc("0.200001"), 0n).allowed).toBe(false);
    expect(decideSpend(parseUsdc("0.20"), parseUsdc("0.80")).allowed).toBe(true);
    expect(decideSpend(1n, parseUsdc("1"))).toMatchObject({ allowed: false, reason: "over-daily-cap" });
  });

  it("refuses zero and negative amounts", () => {
    expect(decideSpend(0n, 0n)).toMatchObject({ allowed: false, reason: "invalid-amount" });
    expect(decideSpend(-1n, 0n)).toMatchObject({ allowed: false, reason: "invalid-amount" });
  });

  it("lets the person raise the per-call cap for GLM-5.3 (0.50 per pack)", () => {
    expect(decideSpend(parseUsdc("0.50"), 0n).allowed).toBe(false);
    expect(decideSpend(parseUsdc("0.50"), 0n, { perCall: parseUsdc("0.50"), daily: parseUsdc("1") }).allowed).toBe(true);
  });

  it("explains a refusal in USDC", () => {
    const refused = decideSpend(parseUsdc("0.15"), parseUsdc("0.90"));
    expect(refused.allowed ? "" : refused.message).toBe(
      "0.15 USDC would bring today's spending to 1.05 USDC, above the daily cap of 1 USDC",
    );
  });
});

describe("spend guard", () => {
  it("counts per UTC day", async () => {
    let now = Date.parse("2026-12-05T23:59:59Z");
    const guard = createSpendGuard({ counter: createMemoryDayCounter(), now: () => now });
    for (let i = 0; i < 6; i++) expect((await guard.reserve(parseUsdc("0.15"))).allowed).toBe(true);
    expect(await guard.reserve(parseUsdc("0.15"))).toMatchObject({ allowed: false, reason: "over-daily-cap", day: "2026-12-05" });
    now = Date.parse("2026-12-06T00:00:00Z");
    expect(await guard.reserve(parseUsdc("0.15"))).toMatchObject({ allowed: true, day: "2026-12-06" });
    expect(utcDay(Date.parse("2026-12-06T00:30:00+01:00"))).toBe("2026-12-05");
  });

  it("does not let two payments at the same time pass the daily cap together", async () => {
    // A slow counter, as a file would be: without serialization both reads would see 0.90.
    const memory = createMemoryDayCounter({ "2026-12-05": parseUsdc("0.90") });
    const slow: DayCounter = {
      get: async (day) => {
        await new Promise((r) => setTimeout(r, 5));
        return memory.get(day);
      },
      add: (day, amount) => memory.add(day, amount),
    };
    const guard = createSpendGuard({ counter: slow, now: () => Date.parse("2026-12-05T10:00:00Z") });
    const results = await Promise.all([guard.reserve(parseUsdc("0.10")), guard.reserve(parseUsdc("0.10"))]);
    expect(results.map((r) => r.allowed)).toEqual([true, false]);
    expect(await guard.spentToday()).toBe(parseUsdc("1"));
  });

  it("gives back a reservation whose payment failed", async () => {
    const guard = createSpendGuard({ counter: createMemoryDayCounter(), now: () => Date.parse("2026-12-05T10:00:00Z") });
    const reservation = await guard.reserve(parseUsdc("0.15"));
    await guard.release(reservation.day, parseUsdc("0.15"));
    expect(await guard.spentToday()).toBe(0n);
    await guard.release(reservation.day, parseUsdc("5"));
    expect(await guard.spentToday()).toBe(0n);
  });
});
