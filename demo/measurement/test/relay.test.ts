import { readFile, rm } from "node:fs/promises";
import { createServer, request } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkUpstream, recordedPath, startRelay, targetUrl, type Relay } from "../src/relay.ts";
import { allFilesText, fakeKey, fakeUpstream, tempDir } from "./helpers.ts";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function setup() {
  const upstream = await fakeUpstream();
  const outDir = await tempDir("relay");
  const relay = await startRelay({ upstream: upstream.url, outDir });
  cleanups.push(() => upstream.close(), () => relay.close());
  return { upstream, outDir, relay };
}

/** A raw HTTP request (to control the Host header and the request line). */
function raw(relay: Relay, lines: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(relay.port, "127.0.0.1", () => socket.end(lines));
    let data = "";
    socket.on("data", (c) => (data += c.toString()));
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });
}

describe("the recording relay", () => {
  it("binds 127.0.0.1 only and refuses any other address", async () => {
    const outDir = await tempDir("bind");
    for (const host of ["0.0.0.0", "::", "192.168.1.10", "localhost"]) {
      await expect(startRelay({ upstream: "https://api.anthropic.com", outDir, host })).rejects.toThrow(/binds 127\.0\.0\.1 only/);
    }
    const { relay } = await setup();
    expect(relay.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it("forwards only to a provider host or to loopback", () => {
    expect(checkUpstream("https://api.anthropic.com").host).toBe("api.anthropic.com");
    expect(checkUpstream("https://api.openai.com/v1").pathname).toBe("/v1");
    expect(checkUpstream("http://127.0.0.1:8402").port).toBe("8402");
    expect(() => checkUpstream("https://evil.example")).toThrow(/not a provider host/);
    expect(checkUpstream("https://openrouter.ai/api", ["openrouter.ai"]).host).toBe("openrouter.ai");
    expect(() => checkUpstream("http://api.anthropic.com")).toThrow(/loopback/);
    expect(() => checkUpstream("https://user:pw@api.anthropic.com")).toThrow(/credentials/);
    expect(() => checkUpstream("https://api.anthropic.com/?key=x")).toThrow(/query/);
    expect(() => checkUpstream("ftp://api.anthropic.com")).toThrow(/protocol/);
  });

  it("a request line can never change the destination", () => {
    const up = new URL("https://api.anthropic.com");
    expect(targetUrl(up, "/v1/messages?beta=true")?.href).toBe("https://api.anthropic.com/v1/messages?beta=true");
    expect(targetUrl(up, "//evil.example/v1")).toBeNull();
    expect(targetUrl(up, "http://evil.example/v1")).toBeNull();
    expect(targetUrl(up, "/\\evil.example")).toBeNull();
    expect(targetUrl(new URL("https://api.openai.com/v1"), "/chat/completions")?.href).toBe("https://api.openai.com/v1/chat/completions");
    expect(recordedPath("/v1/messages?key=abc#x")).toBe("/v1/messages");
  });

  it("forwards the request and records the body only: no header, no query string, ever", async () => {
    const { upstream, outDir, relay } = await setup();
    const apiKey = fakeKey("HEADER");
    const bearer = fakeKey("BEARER");
    const queryKey = "QUERYSECRET0123456789";
    const body = JSON.stringify({ model: "m", messages: [{ role: "user", content: "line one\nline \"two\"" }] });
    const response = await fetch(`${relay.url}/v1/messages?key=${queryKey}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, authorization: `Bearer ${bearer}`, "anthropic-version": "2023-06-01" },
      body,
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { id: string }).id).toBe("msg_1");
    await relay.close();

    // the provider got everything, key included (the agent's own call)
    expect(upstream.received).toHaveLength(1);
    expect(upstream.received[0]?.headers["x-api-key"]).toBe(apiKey);
    expect(upstream.received[0]?.headers.host).toBe(new URL(upstream.url).host);
    expect(upstream.received[0]?.body).toBe(body);

    // the recording has the body, its size, the path; never a header nor the query
    const index = (await readFile(join(outDir, "requests.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(index).toEqual([expect.objectContaining({ v: 1, seq: 1, method: "POST", path: "/v1/messages", bytes: Buffer.byteLength(body), file: "bodies/000001.body", status: 200 })]);
    expect(await readFile(join(outDir, "bodies/000001.body"), "utf8")).toBe(body);
    const everything = await allFilesText(outDir);
    for (const secret of [apiKey, bearer, queryKey, "Bearer", "anthropic-version", "x-api-key"]) expect(everything).not.toContain(secret);
  });

  it("forwards to the provider's base URL, and with allowPaths only those API paths (others refused unrecorded)", async () => {
    expect(checkUpstream("https://api.redpill.ai/v1").href).toBe("https://api.redpill.ai/v1");
    expect(targetUrl(new URL("https://api.redpill.ai/v1"), "/chat/completions")?.href).toBe("https://api.redpill.ai/v1/chat/completions");
    const upstream = await fakeUpstream();
    const outDir = await tempDir("paths");
    const relay = await startRelay({ upstream: `${upstream.url}/v1`, outDir, allowPaths: ["/chat/completions", "/models"] });
    cleanups.push(() => upstream.close(), () => relay.close());
    const ok = await fetch(`${relay.url}/chat/completions?x=1`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(ok.status).toBe(200);
    const models = await fetch(`${relay.url}/models`);
    expect(models.status).toBe(200);
    for (const path of ["/v1/chat/completions", "/completions", "/chat/completions/../../admin", "/models/x"]) {
      const refused = await fetch(`${relay.url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      expect(refused.status, path).toBe(404);
    }
    await relay.close();
    expect(upstream.received.map((r) => r.url)).toEqual(["/v1/chat/completions?x=1", "/v1/models"]);
    const index = (await readFile(join(outDir, "requests.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { path: string });
    expect(index.map((r) => r.path)).toEqual(["/chat/completions", "/models"]);
  });

  it("streams the provider's answer back (SSE)", async () => {
    const { relay } = await setup();
    const response = await fetch(`${relay.url}/v1/messages/stream`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(await response.text()).toBe('event: a\ndata: {"n":1}\n\nevent: b\ndata: {"n":2}\n\n');
  });

  it("refuses a foreign Host header and an absolute request line, and records nothing", async () => {
    const { upstream, outDir, relay } = await setup();
    const foreign = await raw(relay, `POST /v1/messages HTTP/1.1\r\nHost: evil.example\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`);
    expect(foreign).toMatch(/^HTTP\/1\.1 403/);
    const absolute = await raw(relay, `POST http://evil.example/v1 HTTP/1.1\r\nHost: 127.0.0.1:${relay.port}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`);
    expect(absolute).toMatch(/^HTTP\/1\.1 400/);
    expect(upstream.received).toHaveLength(0);
    await relay.close();
    expect(await allFilesText(outDir)).not.toContain("requests.jsonl");
  });

  it("refuses a request from a web page (Origin, sec-fetch-site) and records nothing", async () => {
    const { upstream, outDir, relay } = await setup();
    for (const header of [`Origin: https://evil.example`, `Origin: http://127.0.0.1:${relay.port}`, "Sec-Fetch-Site: cross-site", "Sec-Fetch-Site: same-site"]) {
      const answer = await raw(relay, `POST /v1/messages HTTP/1.1\r\nHost: 127.0.0.1:${relay.port}\r\n${header}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`);
      expect(answer).toMatch(/^HTTP\/1\.1 403/);
    }
    // what a command-line agent sends passes
    const ok = await fetch(`${relay.url}/v1/messages`, { method: "POST", headers: { "sec-fetch-site": "none" }, body: "{}" });
    expect(ok.status).toBe(200);
    await relay.close();
    expect(upstream.received).toHaveLength(1);
    expect((await readFile(join(outDir, "requests.jsonl"), "utf8")).trim().split("\n")).toHaveLength(1);
  });

  it("a request still waiting for its answer at close is in the index when close() resolves (status 0)", async () => {
    const slow = createServer((req, res) => {
      req.resume();
      setTimeout(() => res.end("{}"), 1500).unref();
    });
    await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => slow.close(() => resolve())));
    const outDir = await tempDir("inflight");
    const relay = await startRelay({ upstream: `http://127.0.0.1:${(slow.address() as AddressInfo).port}`, outDir });
    const pending = fetch(`${relay.url}/v1/messages`, { method: "POST", body: '{"n":1}' }).catch(() => null);
    while (relay.count() === 0) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 50)); // forwarded, not answered
    await relay.close();
    const index = (await readFile(join(outDir, "requests.jsonl"), "utf8")).trim().split("\n");
    expect(index.map((l) => JSON.parse(l))).toEqual([expect.objectContaining({ seq: 1, status: 0, bytes: 7 })]);
    await pending;
  });

  it("a failed body write is reported by close(), never an unhandled rejection", async () => {
    const upstream = await fakeUpstream();
    cleanups.push(() => upstream.close());
    const outDir = await tempDir("write-error");
    const relay = await startRelay({ upstream: upstream.url, outDir });
    await rm(join(outDir, "bodies"), { recursive: true });
    const response = await fetch(`${relay.url}/v1/messages`, { method: "POST", body: "{}" });
    expect(response.status).toBe(200);
    await expect(relay.close()).rejects.toThrow(/recording is incomplete/);
  });

  it("refuses a body over the limit and a folder that already holds a recording", async () => {
    const upstream = await fakeUpstream();
    cleanups.push(() => upstream.close());
    const outDir = await tempDir("limit");
    const relay = await startRelay({ upstream: upstream.url, outDir, maxBodyBytes: 10 });
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(`${relay.url}/v1/messages`, { method: "POST" }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end("x".repeat(100));
    });
    expect(status).toBe(413);
    await fetch(`${relay.url}/v1/messages`, { method: "POST", body: "{}" });
    await relay.close();
    await expect(startRelay({ upstream: upstream.url, outDir })).rejects.toThrow(/already holds a recording/);
  });

  it("answers 502 when the provider cannot be reached, and still records the body", async () => {
    const outDir = await tempDir("down");
    const relay = await startRelay({ upstream: "http://127.0.0.1:1", outDir });
    const response = await fetch(`${relay.url}/v1/messages`, { method: "POST", body: "{}" });
    expect(response.status).toBe(502);
    await relay.close();
    const index = (await readFile(join(outDir, "requests.jsonl"), "utf8")).trim();
    expect(JSON.parse(index)).toMatchObject({ status: 502, bytes: 2 });
  });
});
