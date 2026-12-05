// Le nom et la commande d'installation honnête : Sealcell partout, jamais l'ancien nom de travail, et jamais une
// commande `npx` sans version exacte (le nom npm n'est pas à nous : red team, S8-1 et S8-2).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BRAND, CLI_PUBLISHED, REPO_URL, UNPUBLISHED_NOTE, cliCommand, cliRelease } from "@/lib/brand";
import { AI_PRICE_FROM } from "@/data/live";
import { UnpublishedNote } from "@/components/Unpublished";

const FRONT = join(import.meta.dirname, "..");

describe("the name", () => {
  it("is the sdk's BRAND", async () => {
    // import au moment du test : le contrôle de types du front ne lit pas les sources du sdk
    const sdkName = "@am/sdk";
    const sdk = (await import(/* @vite-ignore */ sdkName)) as { BRAND: { name: string; displayName: string }; AI_UNIT_PRICES: Record<string, bigint> };
    expect(BRAND).toEqual({ name: sdk.BRAND.name, displayName: sdk.BRAND.displayName });
    // le prix de l'IA affiché « from » est l'unité de DeepSeek V4.1 Flash du sdk
    expect(Number(AI_PRICE_FROM) * 1_000_000).toBe(Number(sdk.AI_UNIT_PRICES["deepseek/deepseek-v4.1-flash-1017"]));
    expect(Math.min(...Object.values(sdk.AI_UNIT_PRICES).map(Number))).toBe(Number(AI_PRICE_FROM) * 1_000_000);
  });

  it("no page, title, label or style of the front says the old working name", () => {
    const files: string[] = [];
    const walk = (dir: string) => { for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(tsx?|css|html|md|js)$/.test(f)) files.push(p); } };
    walk(join(FRONT, "src"));
    walk(join(FRONT, "public"));
    files.push(join(FRONT, "index.html"), join(FRONT, "README.md"));
    const hits = files.filter((p) => /claudus/i.test(readFileSync(p, "utf8")));
    expect(hits).toEqual([]);
  });
});

describe("the install command", () => {
  it("runs from a clone while the CLI is not published on npm", () => {
    expect(CLI_PUBLISHED).toBe(false);
    expect(cliCommand("init")).toBe("node packages/cli/src/cli.ts init");
  });

  it("names an exact version once published, never a bare npm name", () => {
    expect(cliCommand("init", "0.1.0")).toBe("npx sealcell@0.1.0 init");
    expect(cliRelease(true, "0.1.0")).toBe("0.1.0");
    expect(cliRelease(true, null)).toBeNull();
    expect(cliRelease(true, "latest")).toBeNull();
    expect(cliRelease(true, "^0.1.0")).toBeNull();
    expect(cliRelease(false, "0.1.0")).toBeNull();
  });

  it("says how to run it, with the repository's link, while unpublished", () => {
    const html = renderToStaticMarkup(createElement(UnpublishedNote, { className: "note" }));
    expect(html.replace(/<[^>]+>/g, "")).toBe(UNPUBLISHED_NOTE.replace("the repository", "the repository"));
    expect(html).toContain(`href="${REPO_URL}"`);
  });

  it("no code of the front runs or shows an unpinned npx of ours", () => {
    const files: string[] = [];
    const walk = (dir: string) => { for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) files.push(p); } };
    walk(join(FRONT, "src"));
    const NPX = /\bnpx(?:\s+--?[a-z-]+)*\s+(\$\{[^}]+\}(?:@\S*)?|@?[a-z0-9][\w./-]*(?:@[^\s"'`]*)?)/g;
    // la même règle que ops/test/supplyChain.test.ts : `name@x.y.z`, ou `name@${version}` dont le code vérifie la version
    const pinned = (name: string) => /@(?:\d+\.\d+\.\d+|\$\{[^}]*[vV]ersion[^}]*\})["'`]?$/.test(name);
    const code = (p: string) => readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");
    // la seule exception : la reconstitution de l'accueil montre l'installation « comme aujourd'hui » d'un outil tiers
    // (`npx skills add subtitles`), un texte affiché, jamais lancé
    const AS_TODAY = "npx skills add subtitles";
    const found = files.flatMap((p) => [...code(p).matchAll(NPX)].filter((m) => !pinned(m[1] as string) && m[0] !== AS_TODAY.slice(0, m[0].length)).map((m) => `${p}: ${m[0]}`));
    expect(found).toEqual([]);
  });
});
