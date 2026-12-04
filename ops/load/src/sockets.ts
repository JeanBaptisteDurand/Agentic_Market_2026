/**
 * Raw HTTP/1.1 clients for the abuse cases `fetch` cannot make: headers or a body trickled byte by
 * byte (slowloris), a body that never comes after its headers, a client that goes away mid-answer.
 * Only 127.0.0.1: a load test never reaches a remote host.
 */
import { connect, type Socket } from "node:net";

function local(origin: string): { host: string; port: number } {
  const url = new URL(origin);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") throw new Error("load tests only reach 127.0.0.1");
  return { host: "127.0.0.1", port: Number(url.port) };
}

export type RawAnswer = {
  /** The status line's code, or null when the server closed without answering. */
  status: number | null;
  /** Milliseconds from the connection to the first byte of the answer (or to the close). */
  ms: number;
  /** Everything the server sent (head and body). */
  text: string;
  /** Bytes of the request body the client managed to write before the answer or the close. */
  bodyBytesWritten: number;
};

function openSocket(origin: string): Promise<Socket> {
  const { host, port } = local(origin);
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port }, () => resolve(socket));
    socket.once("error", reject);
  });
}

/**
 * Sends the head of a request, then its body in `chunkBytes` pieces every `everyMs` (a trickle),
 * stopping as soon as the server answers or closes. `declaredLength` goes in `content-length`
 * (null: chunked transfer encoding).
 */
export async function trickle(
  origin: string,
  options: { path: string; method?: string; headers?: Record<string, string>; declaredLength: number | null; totalBytes: number; chunkBytes: number; everyMs: number; timeoutMs?: number },
): Promise<RawAnswer> {
  const socket = await openSocket(origin);
  const started = performance.now();
  const { host, port } = local(origin);
  const headers: Record<string, string> = { host: `${host}:${port}`, "content-type": "application/octet-stream", connection: "close", ...options.headers };
  if (options.declaredLength === null) headers["transfer-encoding"] = "chunked";
  else headers["content-length"] = String(options.declaredLength);
  const head = `${options.method ?? "POST"} ${options.path} HTTP/1.1\r\n${Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\r\n")}\r\n\r\n`;
  let text = "";
  let firstByte: number | null = null;
  let written = 0;
  let done = false;
  return new Promise<RawAnswer>((resolve) => {
    const finish = () => {
      if (done) return;
      done = true;
      clearInterval(timer);
      clearTimeout(guard);
      socket.destroy();
      const match = /^HTTP\/1\.1 (\d{3})/.exec(text);
      resolve({ status: match ? Number(match[1]) : null, ms: Math.round((firstByte ?? performance.now()) - started), text, bodyBytesWritten: written });
    };
    socket.on("data", (chunk: Buffer) => {
      firstByte ??= performance.now();
      text += chunk.toString("latin1");
      // the head and a short body are enough to know the answer
      if (/\r\n\r\n/.test(text) && text.length > 12) setTimeout(finish, 20);
    });
    socket.on("close", finish);
    socket.on("error", finish);
    socket.write(head);
    const piece = Buffer.alloc(options.chunkBytes, 0x61);
    const timer = setInterval(() => {
      if (done || socket.destroyed) return;
      if (written >= options.totalBytes) return;
      const n = Math.min(options.chunkBytes, options.totalBytes - written);
      const data = n === piece.length ? piece : piece.subarray(0, n);
      socket.write(options.declaredLength === null ? Buffer.concat([Buffer.from(`${n.toString(16)}\r\n`), data, Buffer.from("\r\n")]) : data);
      written += n;
      if (written >= options.totalBytes && options.declaredLength === null) socket.write("0\r\n\r\n");
    }, options.everyMs);
    const guard = setTimeout(finish, options.timeoutMs ?? 120_000);
  });
}

/**
 * Opens `count` connections that send an incomplete request head, one more header byte every
 * `everyMs` (the classic slowloris). Returns a handle that tells how many the server has closed.
 */
export async function slowloris(origin: string, options: { count: number; everyMs: number; path?: string }): Promise<{ open(): number; closed(): number; closedAtMs(): number[]; stop(): void }> {
  const { host, port } = local(origin);
  const sockets: Socket[] = [];
  const closedAt: number[] = [];
  const started = performance.now();
  for (let i = 0; i < options.count; i++) {
    const socket = await openSocket(origin);
    socket.on("error", () => undefined);
    socket.on("close", () => closedAt.push(Math.round(performance.now() - started)));
    socket.write(`GET ${options.path ?? "/health"} HTTP/1.1\r\nhost: ${host}:${port}\r\nx-slow: `);
    sockets.push(socket);
  }
  const timer = setInterval(() => {
    for (const s of sockets) if (!s.destroyed) s.write("a");
  }, options.everyMs);
  return {
    open: () => sockets.filter((s) => !s.destroyed && !s.readableEnded).length,
    closed: () => closedAt.length,
    closedAtMs: () => [...closedAt],
    stop() {
      clearInterval(timer);
      for (const s of sockets) s.destroy();
    },
  };
}

/**
 * Sends a whole request, then closes the connection `afterMs` later whether or not the answer has
 * come (a client that gives up mid-answer). Resolves with the status if one came first.
 */
export async function hangUpAfter(origin: string, options: { path: string; method?: string; headers?: Record<string, string>; body: Uint8Array; afterMs: number }): Promise<{ status: number | null }> {
  const socket = await openSocket(origin);
  const { host, port } = local(origin);
  const headers = { host: `${host}:${port}`, "content-length": String(options.body.length), ...options.headers };
  socket.write(`${options.method ?? "POST"} ${options.path} HTTP/1.1\r\n${Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\r\n")}\r\n\r\n`);
  socket.write(options.body);
  let text = "";
  socket.on("data", (chunk: Buffer) => {
    text += chunk.toString("latin1");
  });
  socket.on("error", () => undefined);
  await new Promise((resolve) => setTimeout(resolve, options.afterMs));
  socket.destroy();
  const match = /^HTTP\/1\.1 (\d{3})/.exec(text);
  return { status: match ? Number(match[1]) : null };
}
