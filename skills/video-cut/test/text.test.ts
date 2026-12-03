import { describe, expect, it } from "vitest";
import { FONT, GLYPH_ROWS, GLYPH_WIDTH } from "../src/worker/font.ts";
import { maxCharsPerLine, renderTextBox, toDisplayText, wrapText } from "../src/worker/text.ts";

describe("font", () => {
  it("draws every printable ASCII character", () => {
    for (let code = 0x20; code <= 0x7e; code++) {
      expect(FONT[String.fromCharCode(code)], `glyph ${code}`).toBeDefined();
    }
  });

  it("has 5 columns and 7 rows, or 9 with descenders", () => {
    for (const [ch, spec] of Object.entries(FONT)) {
      const rows = spec.split(" ");
      expect([7, GLYPH_ROWS], `rows of "${ch}"`).toContain(rows.length);
      for (const row of rows) expect(row, `row of "${ch}"`).toMatch(new RegExp(`^[.#]{${GLYPH_WIDTH}}$`));
    }
  });
});

describe("toDisplayText", () => {
  it("drops accents and simplifies typographic signs", () => {
    expect(toDisplayText("Café « déjà » – l’été…")).toBe('Cafe " deja " - l\'ete...');
  });

  it("marks letters it cannot draw and removes symbols and controls", () => {
    expect(toDisplayText("Привет 🎉 ok\u0007\u{200B}")).toBe("?????? ok");
  });

  it("keeps line breaks and trims blank lines", () => {
    expect(toDisplayText("  one  \n\n two\t three ")).toBe("one\ntwo three");
  });
});

describe("wrapText", () => {
  it("wraps on spaces and cuts words longer than a line", () => {
    expect(wrapText("the quick brown fox", 10, 5)).toEqual(["the quick", "brown fox"]);
    expect(wrapText("abcdefghijkl", 5, 5)).toEqual(["abcde", "fghij", "kl"]);
  });

  it("keeps the given number of lines and marks the cut", () => {
    expect(wrapText("one two three four five six", 9, 2)).toEqual(["one two", "three..."]);
  });
});

describe("renderTextBox", () => {
  it("returns an even-sized RGBA box with white ink over a translucent background", () => {
    const image = renderTextBox(["Hi!"], 3);
    expect(image.width % 2).toBe(0);
    expect(image.height % 2).toBe(0);
    expect(image.rgba.length).toBe(image.width * image.height * 4);
    let ink = 0;
    let background = 0;
    for (let p = 0; p < image.width * image.height; p++) {
      const alpha = image.rgba[p * 4 + 3];
      if (alpha === 255 && image.rgba[p * 4] === 255) ink++;
      else if (alpha === 160) background++;
    }
    expect(ink).toBeGreaterThan(0);
    expect(background).toBeGreaterThan(ink);
  });

  it("is deterministic", () => {
    expect(renderTextBox(["Same text", "twice"], 4).rgba).toEqual(renderTextBox(["Same text", "twice"], 4).rgba);
  });

  it("fits the widest line allowed by maxCharsPerLine inside the frame", () => {
    for (const [width, scale] of [
      [1280, 4],
      [854, 3],
    ] as const) {
      const chars = maxCharsPerLine(width, scale, Math.round(width * 0.05));
      const image = renderTextBox(["M".repeat(chars)], scale);
      expect(image.width).toBeLessThanOrEqual(width);
    }
  });
});
