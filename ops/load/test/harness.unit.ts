import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { burst, fetchOutcome, quantile } from "../src/harness.ts";
import { trickle } from "../src/sockets.ts";

describe("the load harness", () => {
  it("takes nearest-rank quantiles", () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(quantile(values, 0.5)).toBe(50);
    expect(quantile(values, 0.95)).toBe(95);
    expect(quantile(values, 0.99)).toBe(99);
    expect(quantile([], 0.5)).toBe(0);
  });

  it("runs N clients a fixed number of times and counts statuses and errors", async () => {
    let n = 0;
    const server = createServer((_req, res) => {
      n++;
      res.writeHead(n % 2 === 0 ? 200 : 429).end("ok");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const result = await burst({ clients: 5, requestsPerClient: 4, send: () => fetchOutcome(`http://127.0.0.1:${port}/`) });
    expect(result.requests).toBe(20);
    expect((result.statuses["200"] ?? 0) + (result.statuses["429"] ?? 0)).toBe(20);
    const failing = await burst({ clients: 2, requestsPerClient: 1, send: async () => { throw new Error("boom"); } });
    expect(failing.errors).toEqual({ "Error: boom": 2 });
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("refuses to trickle to anything but 127.0.0.1", async () => {
    await expect(trickle("http://example.com:80", { path: "/", declaredLength: 1, totalBytes: 1, chunkBytes: 1, everyMs: 10 })).rejects.toThrow(/127\.0\.0\.1/);
  });
});
