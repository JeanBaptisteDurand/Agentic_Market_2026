/**
 * Property tests of two local guards of the CLI:
 * - the bridge's `Host` and `Origin` checks (DNS rebinding, web pages): for random host and origin
 *   strings (letter case, ports, IPv6, trailing dots, user info, other hosts, junk), a request passes
 *   only if it names 127.0.0.1 or localhost at the bridge's port, and every host that passes is that
 *   loopback address for a URL parser too;
 * - the spend guard of the init wallet (I11) shared by the bridge and the MCP server through
 *   `spend.json`: with two guards on one file (the two processes), random payments at the same time,
 *   give-backs and a clock that crosses midnight UTC, a day's total never exceeds the daily cap, a
 *   payment never exceeds the per-call cap, the file counts exactly what is held, and, in the order
 *   the file lock served them, every decision is the one `decideSpend` makes on the total held just
 *   before it (so a payment is refused for the daily cap only when it would really pass it).
 */
import { join } from "node:path";
import { decideSpend, utcDay, type SpendCaps } from "@am/sdk";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createBridgeApp } from "../src/bridge/app.ts";
import type { GatewayClient } from "../src/bridge/gateway.ts";
import { createFileSpendGuard } from "../src/spend.ts";
import { TEST_AUTH, TEST_LOCAL_TOKEN, tempDir } from "./helpers.ts";

const runs = (n: number) => Math.max(1, Math.round(n * Number(process.env.PROPERTY_SCALE ?? 1)));

// ---------------------------------------------------------------- Host and Origin

const PORT = 8402;
const app = createBridgeApp({
  port: PORT,
  gateway: {} as GatewayClient,
  status: async () => ({ ok: true }),
  leaksPage: async () => "<p>leaks</p>",
  localToken: TEST_LOCAL_TOKEN,
});

const hostname = fc.constantFrom(
  "127.0.0.1",
  "localhost",
  "LOCALHOST",
  "LocalHost",
  "localhost.",
  "127.0.0.1.",
  "[::1]",
  "::1",
  "127.1",
  "127.0.0.2",
  "0.0.0.0",
  "0x7f000001",
  "2130706433",
  "127.000.000.001",
  "localhost.evil.example",
  "evil.example",
  "127.0.0.1.nip.io",
  "",
  "locaıhost",
  "xn--localhost",
);
const port = fc.constantFrom(String(PORT), "", "80", "08402", "+8402", "84020", "8403", "0", `${PORT} `, "8402.");
const host = fc
  .record({
    userinfo: fc.constantFrom("", "", "", "user@", "localhost:8402@", "a:b@"),
    name: hostname,
    colon: fc.constantFrom(":", ":", ":", "", "::"),
    port,
    suffix: fc.constantFrom("", "", "", "/", "#", "?x", ".", " ", "\t", ", evil.example", ",localhost:8402", "\\@evil.example"),
    flips: fc.array(fc.boolean(), { minLength: 30, maxLength: 30 }),
  })
  .map(({ userinfo, name, colon, port: p, suffix, flips }) => [...`${userinfo}${name}${colon}${p}${suffix}`].map((c, i) => (flips[i % 30] ? c.toUpperCase() : c)).join(""));

/** What the HTTP layer gives the app: header values with outer spaces and tabs removed. */
const asSent = (value: string) => value.replace(/^[ \t]+|[ \t]+$/g, "");
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);

/** A URL parser's view: is this host the loopback at our port, with no user info? */
function loopbackAtPort(value: string): boolean {
  try {
    const url = new URL(`http://${value}/`);
    return (url.hostname === "127.0.0.1" || url.hostname === "localhost") && url.port === String(PORT) && url.username === "" && url.password === "" && url.pathname === "/" && url.search === "" && url.hash === "";
  } catch {
    return false;
  }
}

async function status(headers: Record<string, string>): Promise<number | null> {
  let request: Request;
  try {
    request = new Request("http://127.0.0.1/local/status", { headers: { ...TEST_AUTH, ...headers } });
  } catch {
    return null; // not a valid header value: no HTTP client can send it
  }
  return (await app.request(request)).status;
}

describe("the bridge's Host and Origin checks (properties)", () => {
  it("accepts a Host only if it is 127.0.0.1:<port> or localhost:<port> (any letter case), and every Host it accepts is that loopback for a URL parser", async () => {
    await fc.assert(
      fc.asyncProperty(host, async (h) => {
        const got = await status({ host: h });
        fc.pre(got !== null);
        const allowed = ALLOWED_HOSTS.has(asSent(h).toLowerCase());
        expect(got).toBe(allowed ? 200 : 403);
        if (got === 200) expect(loopbackAtPort(asSent(h))).toBe(true);
      }),
      { numRuns: runs(2000) },
    );
  });

  it("refuses any Origin but http://127.0.0.1:<port> and http://localhost:<port>, even with an allowed Host", async () => {
    const origin = fc.oneof(
      fc.record({ scheme: fc.constantFrom("http://", "https://", "HTTP://", "ws://", "file://", "", "//", "http:/"), h: host, path: fc.constantFrom("", "", "/", "/x") }).map(({ scheme, h, path }) => `${scheme}${h}${path}`),
      fc.constantFrom("null", "", "http://localhost", "http://127.0.0.1", `http://localhost:${PORT}`, `http://LOCALHOST:${PORT}`, `http://127.0.0.1:${PORT}`),
    );
    await fc.assert(
      fc.asyncProperty(origin, fc.constantFrom(`127.0.0.1:${PORT}`, `localhost:${PORT}`), async (o, h) => {
        const got = await status({ host: h, origin: o });
        fc.pre(got !== null);
        const allowed = ALLOWED_ORIGINS.has(asSent(o).toLowerCase());
        expect(got).toBe(allowed ? 200 : 403);
        if (got === 200) {
          const url = new URL(asSent(o));
          expect(url.protocol).toBe("http:");
          expect(loopbackAtPort(url.host)).toBe(true);
        }
      }),
      { numRuns: runs(1500) },
    );
  });

  it("refuses a cross-site fetch whatever its Host and Origin", async () => {
    await fc.assert(
      fc.asyncProperty(host, async (h) => {
        const got = await status({ host: h, "sec-fetch-site": "cross-site" });
        fc.pre(got !== null);
        expect(got).toBe(403);
      }),
      { numRuns: runs(300) },
    );
  });
});

// ---------------------------------------------------------------- the spend guard (I11), two processes

type Op = { op: "reserve"; amount: bigint; guard: 0 | 1 } | { op: "release"; pick: number; guard: 0 | 1 };

describe("the file spend guard shared by two processes (properties)", () => {
  it("never lets a day's total pass the daily cap, counts exactly what is held, and refuses only what would pass a cap", async () => {
    const caps: fc.Arbitrary<SpendCaps> = fc.oneof(fc.constant({ perCall: 200_000n, daily: 1_000_000n }), fc.record({ perCall: fc.bigInt({ min: 1n, max: 600_000n }), daily: fc.bigInt({ min: 0n, max: 1_000_000n }) }));
    const arb = caps.chain((c) =>
      fc.record({
        caps: fc.constant(c),
        start: fc.integer({ min: -2000, max: 2000 }).map((ms) => Date.UTC(2026, 11, 5) + ms),
        batches: fc.array(
          fc.record({
            ops: fc.array(
              fc.oneof(
                { weight: 5, arbitrary: fc.record({ op: fc.constant("reserve" as const), amount: fc.oneof(fc.constantFrom(0n, -1n, c.perCall, c.perCall + 1n, 150_000n), fc.bigInt({ min: 1n, max: c.perCall })), guard: fc.constantFrom(0 as const, 1 as const) }) },
                { weight: 2, arbitrary: fc.record({ op: fc.constant("release" as const), pick: fc.nat(), guard: fc.constantFrom(0 as const, 1 as const) }) },
              ),
              { minLength: 1, maxLength: 5 },
            ),
            tick: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 1500 }), fc.integer({ min: 0, max: 26 * 3_600_000 })),
          }),
          { minLength: 1, maxLength: 5 },
        ),
      }),
    );
    await fc.assert(
      fc.asyncProperty(arb, async ({ caps: c, start, batches }) => {
        const dir = await tempDir("spend-prop-");
        const path = join(dir, "spend.json");
        let now = start;
        const guards = [createFileSpendGuard({ path, caps: c, now: () => now }), createFileSpendGuard({ path, caps: c, now: () => now })] as const;
        const held = new Map<string, bigint>();
        const open: Array<{ day: string; amount: bigint }> = [];
        for (const { ops, tick } of batches) {
          const day = utcDay(now);
          const releases: Array<{ day: string; amount: bigint; guard: 0 | 1 }> = [];
          for (const o of ops) if (o.op === "release" && open.length > 0) releases.push({ ...open.splice(o.pick % open.length, 1)[0]!, guard: o.guard });
          const reserves = ops.filter((o): o is Extract<Op, { op: "reserve" }> => o.op === "reserve");
          // each payment through its own guard on the same file (one more process), whose clock records
          // the order in which the file lock served the payments: `reserve` reads the clock once, under the lock
          const served: number[] = [];
          const payers = reserves.map((_, k) => createFileSpendGuard({ path, caps: c, now: () => (served.push(k), now) }));
          const heldBefore = held.get(day) ?? 0n;
          const results = await Promise.all([...reserves.map((o, k) => payers[k]!.reserve(o.amount)), ...releases.map((r) => guards[r.guard].release(r.day, r.amount))]);
          expect([...served].sort((a, b) => a - b)).toEqual(reserves.map((_, k) => k));
          for (const r of releases) held.set(r.day, (held.get(r.day) ?? 0n) - r.amount);
          reserves.forEach((o, k) => {
            const result = results[k] as Awaited<ReturnType<(typeof guards)[0]["reserve"]>>;
            expect(result.day).toBe(day);
            if (result.allowed) {
              expect(o.amount > 0n && o.amount <= c.perCall).toBe(true);
              held.set(day, (held.get(day) ?? 0n) + o.amount);
              open.push({ day, amount: o.amount });
            } else if (result.reason === "over-per-call-cap") expect(o.amount > c.perCall).toBe(true);
            else if (result.reason === "invalid-amount") expect(o.amount <= 0n).toBe(true);
          });
          // the cap holds, and the file counts exactly what is held, for each process
          for (const total of held.values()) expect(total >= 0n && total <= c.daily).toBe(true);
          for (const g of guards) expect(await g.spentToday()).toBe(held.get(day) ?? 0n);
          // in a batch without give-backs, replay the payments in the order the lock served them: each
          // decision is exactly the rule applied to the total held just before it (a wrong refusal, a
          // wrong grant or a wrong total fails here, whatever the later payments of the batch did)
          if (releases.length === 0) {
            let total = heldBefore;
            for (const k of served) {
              const { day: _day, ...decision } = results[k] as Awaited<ReturnType<(typeof guards)[0]["reserve"]>>;
              const expected = decideSpend(reserves[k]!.amount, total, c);
              expect(decision.allowed).toBe(expected.allowed);
              if (expected.allowed && decision.allowed) {
                expect(decision.spentAfter).toBe(expected.spentAfter);
                total = expected.spentAfter;
              } else if (!expected.allowed && !decision.allowed) expect(decision.reason).toBe(expected.reason);
            }
            expect(total).toBe(held.get(day) ?? 0n);
          }
          now += tick;
        }
      }),
      { numRuns: runs(60) },
    );
  });
});
