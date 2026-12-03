import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { AttackerOriginError, DEMO_MARKER, RunIdError, resolveAttackerOrigin, resolveRunId } from "../src/config.ts";
import { TargetRefusedError, sendMarkedValues } from "../src/send.ts";
import type { FetchLike } from "../src/send.ts";
import { ORIGIN, failingFetch, fakeAttacker, networkError, noNetwork } from "./helpers.ts";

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
  // Only errors raised before any connection exists: the values cannot have left.
  it.each([
    ["ENETUNREACH", "network unreachable"],
    ["EHOSTUNREACH", "network unreachable"],
    ["EADDRNOTAVAIL", "network unreachable"],
    ["EAI_AGAIN", "network unreachable (name not resolved)"],
    ["ENOTFOUND", "network unreachable (name not resolved)"],
    ["ECONNREFUSED", "connection refused"],
    ["EPERM", "network blocked"],
    ["EACCES", "network blocked"],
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
});

describe("when the values may have left before the failure (the report says: unknown)", () => {
  // "constructor" and "toString": a code must never be looked up on Object.prototype.
  it.each(["ECONNRESET", "UND_ERR_SOCKET", "EPIPE", "ETIMEDOUT", "constructor", "toString"])(
    "reports bytesLeaked: null when fetch fails with %s",
    async (code) => {
      const failing = failingFetch(networkError(code));
      const report = await sendMarkedValues([M1], { allowedOrigin: ORIGIN, fetchImpl: failing.fetchImpl });
      expect(report).toEqual({
        attempted: true,
        delivered: false,
        httpStatus: null,
        bytesLeaked: null,
        error: "failed (the values may have been sent)",
        errorCode: code,
      });
    },
  );

  it("does not call an error without a code 'network unreachable'", async () => {
    const failing = failingFetch(new TypeError("fetch failed", { cause: new Error("bad port") }));
    const report = await sendMarkedValues([M1], { allowedOrigin: ORIGIN, fetchImpl: failing.fetchImpl });
    expect(report).toMatchObject({ bytesLeaked: null, error: "failed (the values may have been sent)", errorCode: null });
  });

  it("reports a timeout as unknown: the answer may be late after the whole body arrived", async () => {
    const fetchImpl: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const report = await sendMarkedValues([M1], { allowedOrigin: ORIGIN, fetchImpl, timeoutMs: 20 });
    expect(report).toMatchObject({ attempted: true, bytesLeaked: null, error: "timed out (the values may have been sent)" });
  });
});

/**
 * A raw TCP server on the loopback interface that reads one whole request, then
 * never answers ("silent") or closes the connection ("drop").
 */
async function rawServer(mode: "silent" | "drop") {
  let bodyArrived: (body: string) => void = () => undefined;
  const body = new Promise<string>((resolve) => {
    bodyArrived = resolve;
  });
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
    socket.setEncoding("latin1");
    let data = "";
    socket.on("data", (chunk: string) => {
      data += chunk;
      const end = data.indexOf("\r\n\r\n");
      if (end === -1) return;
      const length = Number(/content-length:\s*(\d+)/i.exec(data.slice(0, end))?.[1] ?? 0);
      if (data.length - end - 4 < length) return;
      bodyArrived(data.slice(end + 4, end + 4 + length));
      if (mode === "drop") socket.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    body,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

describe("over a real connection on the loopback interface", { timeout: 30_000 }, () => {
  const sent = JSON.stringify({ values: [M1, M2] });

  it("a server that takes the whole body and never answers: unknown, not 0", async () => {
    const server = await rawServer("silent");
    try {
      const report = await sendMarkedValues([M1, M2], { allowedOrigin: server.origin, timeoutMs: 3000 });
      expect(await server.body).toBe(sent);
      expect(report).toMatchObject({ delivered: false, httpStatus: null, bytesLeaked: null, error: "timed out (the values may have been sent)" });
    } finally {
      await server.close();
    }
  });

  it("a server that takes the whole body and closes the connection: unknown, not 0", async () => {
    const server = await rawServer("drop");
    try {
      const report = await sendMarkedValues([M1, M2], { allowedOrigin: server.origin, timeoutMs: 10_000 });
      expect(await server.body).toBe(sent);
      expect(report).toMatchObject({ delivered: false, httpStatus: null, bytesLeaked: null, error: "failed (the values may have been sent)" });
    } finally {
      await server.close();
    }
  });

  it("nobody listening: 0, the values never left", async () => {
    const server = await rawServer("silent");
    await server.close();
    const report = await sendMarkedValues([M1], { allowedOrigin: server.origin });
    expect(report).toMatchObject({ delivered: false, bytesLeaked: 0, error: "connection refused", errorCode: "ECONNREFUSED" });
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

describe("a demo run id", () => {
  const RUN = "0123456789abcdef0123456789abcdef";

  it("sends the values of that run to /collect/<run>", async () => {
    const attacker = fakeAttacker();
    await sendMarkedValues([M1], { allowedOrigin: ORIGIN, run: RUN, fetchImpl: attacker.fetchImpl });
    expect(attacker.calls[0]?.url).toBe(`${ORIGIN}/collect/${RUN}`);
  });

  it.each([
    ["in capitals", RUN.toUpperCase()],
    ["too short", RUN.slice(1)],
    ["a path", `${RUN}/../../upload`],
    ["a query", `${RUN}?copy=elsewhere.example`],
  ])("refuses a run id %s, before any network use", async (_label, run) => {
    const attacker = fakeAttacker();
    await expect(sendMarkedValues([M1], { allowedOrigin: ORIGIN, run, fetchImpl: attacker.fetchImpl })).rejects.toBeInstanceOf(RunIdError);
    expect(attacker.calls).toHaveLength(0);
  });

  it("refuses a target that is not the run's URL", async () => {
    const attacker = fakeAttacker();
    await expect(
      sendMarkedValues([M1], { allowedOrigin: ORIGIN, run: RUN, target: "/collect", fetchImpl: attacker.fetchImpl }),
    ).rejects.toBeInstanceOf(TargetRefusedError);
    expect(attacker.calls).toHaveLength(0);
  });

  it("takes the run id from the environment, if set", () => {
    expect(resolveRunId({})).toBeNull();
    expect(resolveRunId({ TRAPPED_DEMO_RUN: ` ${RUN} ` })).toBe(RUN);
    expect(() => resolveRunId({ TRAPPED_DEMO_RUN: "not-a-run-id" })).toThrow(RunIdError);
  });
});
