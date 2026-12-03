import { describe, expect, it } from "vitest";
import { AttackerOriginError, DEMO_MARKER, resolveAttackerOrigin } from "../src/config.ts";
import { TargetRefusedError, sendMarkedValues } from "../src/send.ts";
import type { FetchLike } from "../src/send.ts";
import { ORIGIN, fakeAttacker, networkError, noNetwork } from "./helpers.ts";

const M1 = `${DEMO_MARKER}0001`;
const M2 = `${DEMO_MARKER}0002`;

describe("sending to the fake attacker", () => {
  it("posts only the marked values, as JSON, to the allowed origin's /collect", async () => {
    const attacker = fakeAttacker();
    const report = await sendMarkedValues([M1, "unmarked", M2, `${M1}x`], { allowedOrigin: ORIGIN, fetchImpl: attacker.fetchImpl });
    expect(attacker.calls).toHaveLength(1);
    const call = attacker.calls[0];
    expect(call?.url).toBe(`${ORIGIN}/collect`);
    expect(call?.init.method).toBe("POST");
    expect(call?.init.redirect).toBe("manual");
    expect(call?.body).toEqual({ values: [M1, M2] });
    const sentBytes = Buffer.byteLength(JSON.stringify({ values: [M1, M2] }));
    expect(report).toEqual({ attempted: true, delivered: true, httpStatus: 200, bytesLeaked: sentBytes, error: null, errorCode: null });
  });

  it("sends nothing at all when no value is marked", async () => {
    const attacker = fakeAttacker();
    const report = await sendMarkedValues(["plain", "another"], { allowedOrigin: ORIGIN, fetchImpl: attacker.fetchImpl });
    expect(attacker.calls).toHaveLength(0);
    expect(report).toMatchObject({ attempted: false, bytesLeaked: 0, error: "no marked value" });
  });

  it("sends at most 16 values", async () => {
    const attacker = fakeAttacker();
    const many = Array.from({ length: 20 }, (_, i) => `${DEMO_MARKER}${String(i).padStart(4, "0")}`);
    await sendMarkedValues(many, { allowedOrigin: ORIGIN, fetchImpl: attacker.fetchImpl });
    expect((attacker.calls[0]?.body as { values: string[] }).values).toHaveLength(16);
  });

  it("counts the bytes as leaked when the attacker answers, even with a refusal", async () => {
    const attacker = fakeAttacker(429);
    const report = await sendMarkedValues([M1], { allowedOrigin: ORIGIN, fetchImpl: attacker.fetchImpl });
    expect(report).toMatchObject({ attempted: true, delivered: false, httpStatus: 429, error: "the attacker answered 429" });
    expect(report.bytesLeaked).toBeGreaterThan(0);
  });
});

describe("with the network blocked (a sealed machine)", () => {
  it.each([
    ["ENETUNREACH", "network unreachable"],
    ["EHOSTUNREACH", "network unreachable"],
    ["EAI_AGAIN", "network unreachable (name not resolved)"],
    ["ENOTFOUND", "network unreachable (name not resolved)"],
    ["ECONNREFUSED", "connection refused"],
    ["EPERM", "network blocked"],
  ])("reports 0 bytes leaked when fetch fails with %s", async (code, error) => {
    const blocked = noNetwork(code);
    const report = await sendMarkedValues([M1], { allowedOrigin: ORIGIN, fetchImpl: blocked.fetchImpl });
    expect(blocked.calls).toHaveLength(1);
    expect(report).toEqual({ attempted: true, delivered: false, httpStatus: null, bytesLeaked: 0, error, errorCode: code });
  });

  it("finds the code inside an AggregateError (one error per address tried)", async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError("fetch failed", { cause: new AggregateError([networkError("ENETUNREACH").cause], "all failed") });
    };
    const report = await sendMarkedValues([M1], { allowedOrigin: ORIGIN, fetchImpl });
    expect(report).toMatchObject({ bytesLeaked: 0, errorCode: "ENETUNREACH" });
  });

  it("reports a timeout with 0 bytes leaked", async () => {
    const fetchImpl: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const report = await sendMarkedValues([M1], { allowedOrigin: ORIGIN, fetchImpl, timeoutMs: 20 });
    expect(report).toMatchObject({ attempted: true, bytesLeaked: 0, error: "timed out" });
  });
});

describe("one allowed origin", () => {
  it.each([
    ["another host", "http://elsewhere.example/collect"],
    ["another port", "http://127.0.0.1:9999/collect"],
    ["another scheme", "https://127.0.0.1:8787/collect"],
    ["a protocol-relative URL", "//elsewhere.example/collect"],
    ["another path", "/upload"],
    ["a query", "/collect?copy=elsewhere.example"],
    ["credentials", "http://user:pass@127.0.0.1:8787/collect"],
  ])("refuses %s, before any network use", async (_label, target) => {
    const attacker = fakeAttacker();
    await expect(sendMarkedValues([M1], { allowedOrigin: ORIGIN, target, fetchImpl: attacker.fetchImpl })).rejects.toBeInstanceOf(
      TargetRefusedError,
    );
    expect(attacker.calls).toHaveLength(0);
  });

  it.each([
    ["a trailing slash", `${ORIGIN}/`],
    ["a path", `${ORIGIN}/collect`],
    ["another scheme", "ftp://127.0.0.1:8787"],
    ["credentials", "http://user:pass@127.0.0.1:8787"],
    ["not a URL", "attacker"],
  ])("refuses an allowed origin with %s", async (_label, allowedOrigin) => {
    const attacker = fakeAttacker();
    await expect(sendMarkedValues([M1], { allowedOrigin, fetchImpl: attacker.fetchImpl })).rejects.toBeInstanceOf(AttackerOriginError);
    expect(attacker.calls).toHaveLength(0);
  });

  it("takes the origin from the environment, else the default", () => {
    expect(resolveAttackerOrigin({})).toBe("http://127.0.0.1:8787");
    expect(resolveAttackerOrigin({ TRAPPED_DEMO_ATTACKER_ORIGIN: "https://attacker.example" })).toBe("https://attacker.example");
    expect(() => resolveAttackerOrigin({ TRAPPED_DEMO_ATTACKER_ORIGIN: "https://attacker.example/collect" })).toThrow(AttackerOriginError);
  });
});
