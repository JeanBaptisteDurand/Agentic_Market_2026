// The final re-test of 6/12 (lane lastfix): the rings over the phone's slash menu (site-1), the Hedera schema's "Live"
// line on one line (site-2), its dotted line clear of the fleet host's labels (site-3), one order for the skills
// (site-4), the footer's one-line installer (site-5). Pure rules, renders and sources, offline.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { bySkillOrder, sortSkills } from "@/lib/skillOrder";
import { parseSkillsList } from "@/pages/proofs/skillsData";
import { parseSkills } from "@/data/indexer";
import { toServices } from "@/data/live";
import { INSTALLER_URL, oneShotCommand } from "@/lib/brand";
import { skills } from "./fixtures";

const FRONT = join(import.meta.dirname, "..");
const read = (f: string) => readFileSync(join(FRONT, f), "utf8");
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

describe("site-1: the phone's slash menu is not drawn over", () => {
  it("Sealy's dotted rings (.mk-rings, z 15) fade with its head while the menu is open, on a phone", () => {
    const css = read("src/ai/terminal.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const phone = css.slice(css.indexOf("@media (max-width: 760px)"));
    const rule = /([^{}]*)\{\s*opacity: 0; pointer-events: none;[^}]*\}/.exec(phone.slice(0, phone.indexOf("\n}\n") + 3));
    expect(rule).not.toBeNull();
    const selectors = rule![1].split(",").map((s) => s.trim());
    expect(selectors).toEqual(expect.arrayContaining(["html[data-slash-menu] .mk-rings", "html[data-slash-menu] .seal-canvas"]));
    expect(read("src/ai/Terminal.tsx")).toContain('document.documentElement.setAttribute("data-slash-menu", "")');
  });
});

describe("site-2: the Live line under the Hedera schema", () => {
  const proofs = {
    demo: false,
    factory: { label: "AgentVaultFactory", id: "0.0.11735612", href: "https://hashscan.io/testnet/contract/0.0.11735612" },
    agent: {
      name: "dca-5",
      page: "/agents/dca-5?owner=0.0.11735548",
      vault: { label: "AgentVault", id: "0.0.11738299", href: "https://hashscan.io/testnet/contract/0.0.11738299" },
      journal: { label: "HCS journal", id: "0.0.11738304", href: "https://hashscan.io/testnet/topic/0.0.11738304" },
      hostAdmission: "https://hashscan.io/testnet/transaction/0x0327f4e4840ae4d2b6f461e07b0a2b4d24cf6636bef934cff72456e3323fc152",
    },
  };

  it("keeps every id and fits one line at 1440 px (979 px at 14 px mono, about 116 characters)", async () => {
    const { Proofs } = await import("@/components/HederaProofs");
    const line = text(renderToStaticMarkup(createElement(Proofs, { p: proofs, panel: 0 })));
    expect(line).toBe("Live: dca-5 · AgentVault 0.0.11738299 · journal 0.0.11738304 · host admission · factory 0.0.11735612 · every agent");
    expect(line.length).toBeLessThanOrEqual(116);
    for (const id of ["0.0.11738299", "0.0.11738304", "0.0.11735612"]) expect(line).toContain(id);
    const html = renderToStaticMarkup(createElement(Proofs, { p: proofs, panel: 0 }));
    for (const href of [proofs.agent.page, proofs.agent.vault.href, proofs.agent.journal.href, proofs.agent.hostAdmission, proofs.factory.href, "/agents"]) expect(html).toContain(`href="${href}"`);
  });

  it("without an agent: no Live, the factory and every agent; the demo says example", async () => {
    const { Proofs } = await import("@/components/HederaProofs");
    expect(text(renderToStaticMarkup(createElement(Proofs, { p: { ...proofs, agent: null }, panel: 0 })))).toBe("factory 0.0.11735612 · every agent");
    expect(text(renderToStaticMarkup(createElement(Proofs, { p: { ...proofs, demo: true }, panel: 0 })))).toContain("AgentVault 0.0.11738299 (example)");
    expect(read("src/styles/scene.css")).toContain(".hb-proofs { position: absolute; left: var(--margin); bottom: 2.5vh;");
  });
});

describe("site-3: the dotted line from the fleet host to AgentVault", () => {
  it("starts below the fleet host's labels, on the desktop and the phone schemas", () => {
    const src = read("src/components/HederaScene.tsx");
    // desktop: "Fleet host" at y 300, "Intel TDX machine" at y 322 (tiny, about 12 units high), AgentVault at y 376
    expect(src).toContain('y="322" className="tiny">Intel TDX machine</text>');
    const desk = /<path d="M576 (\d+) V376" className="ln-code" \/>/.exec(src);
    expect(desk).not.toBeNull();
    expect(Number(desk![1])).toBeGreaterThanOrEqual(322 + 12);
    // phone: "Fleet host" at y 204, AgentVault at y 300
    expect(src).toContain('<text x="296" y="204" className="node-s">Fleet host</text>');
    const phone = /<path d="M296 (\d+) V300" className="ln-code" \/>/.exec(src);
    expect(phone).not.toBeNull();
    expect(Number(phone![1])).toBeGreaterThanOrEqual(204 + 10);
  });
});

describe("site-4: one order for the skills, whatever /api/skills sends", () => {
  const ids = ["trade-pnl", "trapped-demo", "leak-scan", "video-cut", "solidity-check", "pii-redact"];
  const expected = ["video-cut", "leak-scan", "pii-redact", "solidity-check", "trade-pnl", "trapped-demo"];

  it("video-cut first, then by name, trapped-demo last, from any order", () => {
    expect(sortSkills(ids.map((id) => ({ id }))).map((s) => s.id)).toEqual(expected);
    expect(sortSkills([...ids].reverse().map((id) => ({ id }))).map((s) => s.id)).toEqual(expected);
    expect(bySkillOrder({ id: "video-cut" }, { id: "aaa" })).toBeLessThan(0);
    expect(bySkillOrder({ id: "zzz" }, { id: "trapped-demo" })).toBeLessThan(0);
  });

  it("in Proofs (the skills tab's list) and in the Chat (the services behind its switches)", () => {
    const base = skills.skills[0]!;
    const shuffled = { ...skills, skills: ids.map((id) => ({ ...base, id, status: id === "trapped-demo" ? "flagged" : "verified" })) };
    expect(parseSkillsList(shuffled).skills.map((s) => s.id)).toEqual(expected);
    const services = toServices(parseSkills(shuffled), null, null).filter((s) => s.kind === "skill").map((s) => s.id);
    expect(services).toEqual(expected);
  });
});

describe("site-5: the landing footer's install line", () => {
  it("is the one-line installer, as everywhere else, never the CLI from a clone", () => {
    const src = read("src/sections/Sections.tsx");
    expect(src).toContain('Install: <code>{oneShotCommand("opencode")}</code>');
    expect(src).not.toContain('cliCommand("init")');
    expect(oneShotCommand("opencode", null)).toBe(`curl -fsSL ${INSTALLER_URL} | sh`);
  });
});
