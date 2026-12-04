/**
 * Reading a request body under a byte limit, as a stream: the read stops at the first chunk past
 * the limit, whether or not `content-length` was declared (a chunked body says nothing about its
 * size). Nothing larger than `max` plus one chunk is ever held in memory.
 */

/**
 * The least pace of a body being read: at any time since the read began, at least
 * `minBytesPerSecond` × (elapsed − `graceMs`) bytes have arrived. A sender who trickles a few bytes
 * now and then (to hold a slot of a bounded machine) is cut off; a whole body of `max` bytes may take
 * at most `graceMs + max / minBytesPerSecond`.
 */
export type BodyPace = { graceMs: number; minBytesPerSecond: number };

/** Thrown by `readBodyLimited` when the body arrives slower than its `BodyPace`. */
export class BodyTooSlowError extends Error {
  readonly received: number;
  constructor(received: number) {
    super("the request body arrives too slowly");
    this.name = "BodyTooSlowError";
    this.received = received;
  }
}

/**
 * The body of a request (or a response), or null when it is larger than `max` bytes (declared or
 * read). With a `pace`, a body that arrives slower throws `BodyTooSlowError` (the read is cancelled).
 */
export async function readBodyLimited(request: Request | Response, max: number, pace?: BodyPace): Promise<Uint8Array | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > max) return null;
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let tooSlow = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const started = Date.now();
  // the next time by which more bytes must have arrived; re-armed after each chunk
  const arm = () => {
    if (pace === undefined) return;
    clearTimeout(timer);
    const due = started + pace.graceMs + (size / pace.minBytesPerSecond) * 1000;
    timer = setTimeout(() => {
      tooSlow = true;
      reader.cancel().catch(() => undefined);
    }, Math.max(0, due - Date.now()));
  };
  try {
    arm();
    for (;;) {
      const { done, value } = await reader.read();
      if (tooSlow) throw new BodyTooSlowError(size);
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
      arm();
    }
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
