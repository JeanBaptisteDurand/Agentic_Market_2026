/**
 * The explorer as part of the one site: its header leads to Florent's front (the wordmark to the
 * landing, "Chat" to the Chat, "Technology" to the Technology page) with plain links, never through the explorer's own router;
 * it has no "Home" of its own; the product name is BRAND everywhere; its build never writes under
 * the front's `/assets/`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@am/sdk";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App, FRONT_LINKS, liveDataHref } from "../src/App.tsx";
import { createDemoClient } from "../src/api/demo.ts";

const WEB = join(import.meta.dirname, "..");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe("the explorer's header on the one site", () => {
  it("shows the product's wordmark, linking to the front's landing, and the Chat, with no Home of its own", () => {
    history.replaceState(null, "", "/proofs");
    render(<App client={createDemoClient()} />);
    const header = screen.getAllByRole("banner")[0]!; // the site header comes first
    const mark = within(header).getByRole("link", { name: BRAND.displayName });
    expect(mark.getAttribute("href")).toBe("/");
    const nav = within(header).getByRole("navigation", { name: "Main" });
    const links = within(nav).getAllByRole("link");
    expect(links[0]!.textContent).toBe("Chat");
    expect(links[0]!.getAttribute("href")).toBe("/chat");
    expect(links.map((l) => l.textContent)).not.toContain("Market");
    expect(links[1]!.textContent).toBe("Technology");
    expect(links[1]!.getAttribute("href")).toBe("/technology");
    expect(links.map((l) => l.textContent)).not.toContain("Home");
    expect(within(nav).getByRole("link", { name: "Proofs" }).getAttribute("aria-current")).toBe("page");
  });

  it("leaves for the front with a real page load: the explorer's router does not take the click", () => {
    history.replaceState(null, "", "/skills");
    render(<App client={createDemoClient()} />);
    const header = screen.getAllByRole("banner")[0]!; // the site header comes first
    const chat = within(header).getByRole("link", { name: "Chat" });
    // a link of the router would prevent the default action and push the path itself
    expect(fireEvent.click(chat)).toBe(true);
    expect(fireEvent.click(within(header).getByRole("link", { name: BRAND.displayName }))).toBe(true);
    expect(fireEvent.click(within(header).getByRole("link", { name: "Technology" }))).toBe(true);
    expect(FRONT_LINKS).toEqual({ landing: "/", chat: "/chat", technology: "/technology" });
  });

  it("'Show live data' stays on the same page (/ is the front's landing now)", () => {
    expect(liveDataHref({ pathname: "/agents/dca-1", search: "?owner=0.0.7019100&demo=1" })).toBe("/agents/dca-1?owner=0.0.7019100&demo=0");
    expect(liveDataHref({ pathname: "/proofs", search: "" })).toBe("/proofs?demo=0");
  });
});

describe("one product name, one asset folder", () => {
  it("never names the old working name in the explorer's sources", () => {
    for (const file of [...files(join(WEB, "src")), join(WEB, "index.html")]) expect(readFileSync(file, "utf8"), file).not.toMatch(/claudus/i);
  });

  it("builds its files under /app-assets/, never the front's /assets/", () => {
    expect(readFileSync(join(WEB, "vite.config.ts"), "utf8")).toContain('assetsDir: "app-assets"');
    // the explorer's public files do not shadow any of the front's
    expect(readdirSync(join(WEB, "public"))).toEqual(["favicon.svg"]);
  });
});
