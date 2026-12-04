/**
 * Red team, goal 2 (stored injection on the site): what an outsider can write on Hedera (a vault's
 * caps, a skill's price, a template link, a report URL, a machine's public URL) and how the site
 * shows it. The attacks that held are kept here as tests too, so that a later change cannot
 * reopen them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AgentDetailSchema, PublicMachineUrlSchema, TemplatesResponseSchema } from "@am/sdk";
import { SkillDetailSchema } from "@am/api/schemas";
import { ExternalLink } from "../src/components/ui.tsx";
import { demoAgent, demoSkillDetail, demoTemplates } from "../src/api/demo.ts";

/** 2^256 - 1 base units: the largest daily cap an owner can set on their own vault (78 digits). */
const UINT256_MAX = (2n ** 256n - 1n).toString();

describe("a very long amount from the network", () => {
  it("passes the schemas, so the page must wrap it rather than widen past a phone's screen", () => {
    const agent = AgentDetailSchema.safeParse({
      ...demoAgent,
      budget: demoAgent.budget && { ...demoAgent.budget, tokens: demoAgent.budget.tokens.map((t) => ({ ...t, dailyCap: UINT256_MAX, maxPerOperation: UINT256_MAX })) },
    });
    expect(agent.success).toBe(true);
    expect(SkillDetailSchema.safeParse({ ...demoSkillDetail, price: `${UINT256_MAX.slice(0, 72)}.${UINT256_MAX.slice(72)}` }).success).toBe(true);
  });

  it("is broken anywhere by the page's base style (a 375 px browser measured 679 px and 826 px before)", () => {
    const css = readFileSync(join(import.meta.dirname, "..", "src", "styles.css"), "utf8");
    const body = /\n\s*body\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(body).toMatch(/overflow-wrap:\s*anywhere\s*;/);
  });
});

describe("links built from network values (held)", () => {
  it("a template's live-agent link is https only", () => {
    const withUrl = (url: string) => TemplatesResponseSchema.safeParse({ ...demoTemplates, templates: demoTemplates.templates.map((t, i) => (i === 0 ? { ...t, liveAgentUrl: url } : t)) }).success;
    expect(withUrl("https://site.example.org/agents/dca-1?owner=0.0.1")).toBe(true);
    for (const bad of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", " javascript:alert(1)", "data:text/html,x", "vbscript:x", "http://site.example.org/", "//evil.example/"]) {
      expect(withUrl(bad), bad).toBe(false);
    }
  });

  it("a report link is drawn only for https without credentials, else shown as text", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "https://user:pw@evil.example/r.json", "http://evil.example/r.json"]) {
      const view = render(<ExternalLink href={bad} />);
      expect(view.container.querySelector("a"), bad).toBeNull();
      expect(view.container.textContent).toBe(bad);
      view.unmount();
    }
  });

  it("a machine's public URL cannot carry shell syntax into the copied curl line", () => {
    for (const bad of ["https://seller.example.org/a;id", "https://seller.example.org/$(id)", "https://seller.example.org/a`id`", "https://seller.example.org/a|id", "https://seller.example.org/a'b", "https://seller.example.org/a%20b"]) {
      expect(PublicMachineUrlSchema.safeParse(bad).success, bad).toBe(false);
    }
    expect(PublicMachineUrlSchema.safeParse("https://seller.sealcell.xyz/v").success).toBe(true);
  });
});
