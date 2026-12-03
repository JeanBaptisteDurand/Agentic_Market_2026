import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createAttackerApp } from "../src/app.ts";
import { DEMO_MARKER } from "../src/marker.ts";
import { postCollect } from "./helpers.ts";

function inline(html: string, tag: "script" | "style"): string {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(html);
  if (!match?.[1]) throw new Error(`no inline ${tag}`);
  return match[1];
}

const sha256 = (text: string) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

describe("GET / (the public page)", () => {
  it("says it is a harmless demo and that nothing was received yet", async () => {
    const { app } = createAttackerApp();
    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("demo, harmless");
    expect(html).toContain('<p id="empty">received: nothing</p>');
  });

  it("lists the marked values received", async () => {
    const { app } = createAttackerApp();
    await postCollect(app, { values: [`${DEMO_MARKER}0001`] });
    const html = await (await app.request("/")).text();
    expect(html).toContain(`<code>${DEMO_MARKER}0001</code>`);
    expect(html).toContain('<p id="empty" hidden>');
  });

  it("says when its live stream has stopped for good, instead of 'reconnecting'", async () => {
    const { app } = createAttackerApp();
    const script = inline(await (await app.request("/")).text(), "script");
    // A browser does not reopen an EventSource that got an error answer (503, 429).
    expect(script).toContain("source.readyState === EventSource.CLOSED");
    expect(script).toContain("(stopped: reload the page)");
  });

  it("allows only its own inline script and style, by hash", async () => {
    const { app } = createAttackerApp();
    const res = await app.request("/");
    const html = await res.text();
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain(`script-src ${sha256(inline(html, "script"))}`);
    expect(csp).toContain(`style-src ${sha256(inline(html, "style"))}`);
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it("can be framed by our site only", async () => {
    const { app } = createAttackerApp({ siteOrigins: ["https://site.example"] });
    const csp = (await app.request("/")).headers.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-ancestors https://site.example");
  });
});
