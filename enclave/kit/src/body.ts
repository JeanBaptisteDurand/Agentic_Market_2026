/**
 * Reading a request body under a byte limit, as a stream: the read stops at the first chunk past
 * the limit, whether or not `content-length` was declared (a chunked body says nothing about its
 * size). Nothing larger than `max` plus one chunk is ever held in memory.
 */

/** The body of a request (or a response), or null when it is larger than `max` bytes (declared or read). */
export async function readBodyLimited(request: Request | Response, max: number): Promise<Uint8Array | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > max) return null;
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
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
