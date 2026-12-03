import { describe, expect, it } from "vitest";
import { ApiErrorSchema } from "../src/schemas.ts";
import { start } from "./helpers.ts";

describe("query parameters are validated", () => {
  const cases: Array<[string, string]> = [
    ["/api/fleet", "owner is required"],
    ["/api/fleet?owner=7019100", "owner must be a Hedera account id"],
    ["/api/fleet?owner=0.0.7019100-abcde", "owner must be a Hedera account id"],
    ["/api/fleet?owner=0.0.1&owner=0.0.2", "given twice"],
    ["/api/fleet?owner=0.0.1&debug=1", "unknown query parameter"],
    ["/api/agents/dca-1?owner=x", "owner must be a Hedera account id"],
    ["/api/machines?all=1", "takes no query parameter"],
    ["/api/health?x=1", "takes no query parameter"],
    ["/api/ledger?limit=0", "limit must be"],
    ["/api/ledger?limit=501", "limit must be"],
    ["/api/ledger?limit=abc", "limit must be"],
    ["/api/ledger?kind=income", "kind must be"],
    ["/api/ledger?agent=%3Cscript%3E", "agent must be"],
    ["/api/skills/video-cut/manifest?version=1", "version must look like"],
    ["/api/skills/VIDEO", "the skill id must be"],
  ];
  for (const [path, message] of cases) {
    it(`refuses ${path}`, async () => {
      const s = await start();
      const r = await s.get(path);
      expect(r.status).toBe(400);
      const body = ApiErrorSchema.parse(r.json);
      expect(body.error).toBe("bad-request");
      expect(body.message).toContain(message);
    });
  }

  it("answers 404 for an unknown route and 405 for another method", async () => {
    const s = await start();
    expect((await s.get("/api/nothing")).status).toBe(404);
    const { createApp } = await import("../src/app.ts");
    const app = createApp(s.indexer);
    const post = await app.request("http://api.test/api/fleet?owner=0.0.1", { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET");
  });

  it("never echoes a long or odd parameter name in full", async () => {
    const s = await start();
    const r = await s.get(`/api/health?${"a".repeat(200)}=1`);
    expect(r.status).toBe(400);
    expect(r.text.length).toBeLessThan(200);
  });
});
