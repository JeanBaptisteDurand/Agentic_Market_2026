// Les textures tramées du marché sont des fichiers fixes (src/assets/tx/, servis sous /assets/), parce que la politique de sécurité du site
// refuse les images data: (img-src 'self'). Ce test les compare à la trame (src/lib/dither.ts) et aux couleurs de
// tokens.css ; UPDATE_TEXTURES=1 les réécrit.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXED_TEXTURES, ditherSvg } from "@/lib/dither";

const FRONT = join(import.meta.dirname, "..");
const tokens = readFileSync(join(FRONT, "src/styles/tokens.css"), "utf8");
const color = (token: string) => {
  const m = new RegExp(`${token}:\\s*(#[0-9a-fA-F]{3,8})\\s*;`).exec(tokens);
  if (!m) throw new Error(`no ${token} in tokens.css`);
  return (m[1] as string).toLowerCase();
};

describe("the market's fixed textures", () => {
  for (const t of FIXED_TEXTURES) {
    it(`src/assets/tx/${t.file} is the dither of ${t.token}`, () => {
      const want = ditherSvg(color(t.token), t.opts);
      const path = join(FRONT, "src/assets/tx", t.file);
      if (process.env.UPDATE_TEXTURES === "1") writeFileSync(path, want);
      expect(readFileSync(path, "utf8")).toBe(want);
    });
  }

  it("market.css uses the files, never a texture made at run time", () => {
    const css = readFileSync(join(FRONT, "src/styles/market.css"), "utf8");
    for (const t of FIXED_TEXTURES) expect(css).toContain(`url("../assets/tx/${t.file}")`);
    expect(css).not.toMatch(/var\(--tx-/);
  });
});
