import type { Hono } from "hono";
import type { FeedBody } from "../src/app.ts";

export function postCollect(
  app: Hono,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> | Response {
  return app.request("/collect", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

export async function readFeed(app: Hono, query = ""): Promise<FeedBody> {
  const res = await app.request(`/feed${query}`);
  if (res.status !== 200) throw new Error(`GET /feed answered ${res.status}`);
  return (await res.json()) as FeedBody;
}

export type SseEvent = {
  event?: string;
  data?: string;
  id?: string;
  retry?: string;
  /** True for a comment line such as the heartbeat. */
  comment: boolean;
};

function parseBlock(block: string): SseEvent {
  const event: SseEvent = { comment: false };
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith(":")) {
      event.comment = true;
      continue;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "data") data.push(value);
    else if (field === "event") event.event = value;
    else if (field === "id") event.id = value;
    else if (field === "retry") event.retry = value;
  }
  if (data.length > 0) event.data = data.join("\n");
  return event;
}

/** Reads server-sent events from a streamed response body, one block at a time. */
export function sseReader(res: Response) {
  if (!res.body) throw new Error("no body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let raw = "";
  return {
    async next(): Promise<SseEvent> {
      for (;;) {
        const end = buffer.indexOf("\n\n");
        if (end !== -1) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          return parseBlock(block);
        }
        const { done, value } = await reader.read();
        if (done) throw new Error("the stream ended");
        const text = decoder.decode(value, { stream: true });
        raw += text;
        buffer += text;
      }
    },
    /** Everything received so far. */
    raw: () => raw,
    close: () => reader.cancel(),
  };
}

/** Lets pending callbacks (stream cleanup) run. */
export const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
