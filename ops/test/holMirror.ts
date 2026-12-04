/**
 * A fake Hedera mirror node for the HOL tests: the account memos and the topics (memo, messages)
 * of a fake world, served as `GET /api/v1/accounts/<id>`, `/api/v1/topics/<id>` and
 * `/api/v1/topics/<id>/messages` answer them (message bodies in base64, oldest first).
 */
import type { FetchLike } from "@am/sdk";

export type MirrorWorld = {
  accounts: Map<string, { memo: string }>;
  topics: Map<string, { memo: string; messages: string[]; deleted?: boolean; chunked?: boolean }>;
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function fakeMirrorFetch(world: MirrorWorld, seen: string[] = []): FetchLike {
  return async (url) => {
    const u = new URL(url);
    seen.push(`${u.pathname}${u.search}`);
    let m = /^\/api\/v1\/accounts\/(0\.0\.\d+)$/.exec(u.pathname);
    if (m) {
      const a = world.accounts.get(m[1] as string);
      return a ? json({ account: m[1], memo: a.memo, balance: { balance: 300000000, timestamp: null, tokens: [] } }) : json({ _status: { messages: [{ message: "Not found" }] } }, 404);
    }
    m = /^\/api\/v1\/topics\/(0\.0\.\d+)\/messages$/.exec(u.pathname);
    if (m) {
      const t = world.topics.get(m[1] as string);
      if (!t) return json({ _status: { messages: [{ message: "Not found" }] } }, 404);
      const limit = Number(u.searchParams.get("limit") ?? "25");
      const page = t.messages.slice(0, limit).map((text, i) => ({
        consensus_timestamp: `1796380000.${String(i + 1).padStart(9, "0")}`,
        sequence_number: i + 1,
        message: Buffer.from(text, "utf8").toString("base64"),
        payer_account_id: "0.0.7019600",
        chunk_info: t.chunked ? { number: 1, total: 2, initial_transaction_id: { account_id: "0.0.7019600", transaction_valid_start: "1796380000.000000000" } } : null,
      }));
      const more = t.messages.length > limit;
      return json({ messages: page, links: { next: more ? `/api/v1/topics/${m[1]}/messages?limit=${limit}&timestamp=gt:1796380000.${String(limit).padStart(9, "0")}` : null } });
    }
    m = /^\/api\/v1\/topics\/(0\.0\.\d+)$/.exec(u.pathname);
    if (m) {
      const t = world.topics.get(m[1] as string);
      return t ? json({ topic_id: m[1], memo: t.memo, deleted: t.deleted ?? false }) : json({ _status: { messages: [{ message: "Not found" }] } }, 404);
    }
    return json({ _status: { messages: [{ message: "Not found" }] } }, 404);
  };
}
