import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const tempDir = (prefix: string) => mkdtemp(join(tmpdir(), `measure-test-${prefix}-`));

/** Every file under a folder, as text (to prove a value is in none of them). */
export async function allFilesText(dir: string): Promise<string> {
  let out = "";
  const visit = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) await visit(full);
      else {
        out += `\n--- ${full}\n`;
        out += await readFile(full, "latin1");
      }
    }
  };
  await visit(dir);
  return out;
}

export type Received = { method: string; url: string; headers: IncomingHttpHeaders; body: string };

/** A fake provider on 127.0.0.1: records what it receives, answers JSON (or SSE when asked). */
export async function fakeUpstream(): Promise<{ url: string; received: Received[]; close(): Promise<void>; server: Server }> {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      received.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      if ((req.url ?? "").includes("stream")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("event: a\ndata: {\"n\":1}\n\n");
        setTimeout(() => res.end("event: b\ndata: {\"n\":2}\n\n"), 20);
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg_1", type: "message", content: [{ type: "text", text: "done" }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    server,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** A key-shaped value made at run time (never a literal in the sources). */
export const fakeKey = (tag: string) => `sk-ant-api03-${`TESTONLY${tag}`.padEnd(93, "x")}AA`;
