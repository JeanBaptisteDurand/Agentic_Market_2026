/**
 * Turns caption and subtitle text into RGBA images (white text on a dark translucent box),
 * which ffmpeg overlays on the frames. Pure functions, no I/O.
 */
import { FONT, GLYPH_ROWS, GLYPH_WIDTH } from "./font.ts";

export type TextImage = {
  width: number;
  height: number;
  /** width * height * 4 bytes, straight alpha. */
  rgba: Uint8Array;
};

/** Horizontal advance of one character, in font units (glyph + 1 column of spacing). */
const ADVANCE = GLYPH_WIDTH + 1;
/** Box padding and gap between lines, in font units. */
const PAD = 2;
const LINE_GAP = 2;
const BOX_ALPHA = 160;

const REPLACEMENTS: Readonly<Record<string, string>> = {
  "\u{2018}": "'",
  "\u{2019}": "'",
  "\u{201A}": "'",
  "\u{201B}": "'",
  "\u{2032}": "'",
  "\u{201C}": '"',
  "\u{201D}": '"',
  "\u{201E}": '"',
  "\u{AB}": '"',
  "\u{BB}": '"',
  "\u{2033}": '"',
  "\u{2010}": "-",
  "\u{2011}": "-",
  "\u{2012}": "-",
  "\u{2013}": "-",
  "\u{2014}": "-",
  "\u{2212}": "-",
  "\u{2026}": "...",
  "\u{A0}": " ",
  "\u{2009}": " ",
  "\u{202F}": " ",
  "\u{D7}": "x",
  "\u{B7}": ".",
  "\u{2022}": "*",
  "\u{DF}": "ss",
  "\u{C6}": "AE",
  "\u{E6}": "ae",
  "\u{152}": "OE",
  "\u{153}": "oe",
  "\u{D8}": "O",
  "\u{F8}": "o",
  "\u{A9}": "(c)",
  "\u{AE}": "(R)",
  "\u{2122}": "TM",
  "\u{20AC}": "EUR",
};

/**
 * Maps text to the printable ASCII the font can draw: accents are dropped ("é" → "e"),
 * typographic signs are simplified, letters and digits of other scripts become "?",
 * and other symbols (emoji, controls, invisible characters) are removed. Line breaks are kept.
 */
export function toDisplayText(input: string): string {
  const out: string[] = [];
  for (const ch of input.normalize("NFD")) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "\n") {
      out.push("\n");
    } else if (ch === "\t") {
      out.push(" ");
    } else if (code >= 0x20 && code <= 0x7e) {
      out.push(ch);
    } else if (code >= 0x300 && code <= 0x36f) {
      // combining accent left by NFD: dropped
    } else {
      const replacement = REPLACEMENTS[ch];
      if (replacement !== undefined) {
        out.push(replacement);
      } else if (/[\p{L}\p{N}]/u.test(ch)) {
        out.push("?");
      }
    }
  }
  return out
    .join("")
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

/**
 * Greedy word wrap of display text (from `toDisplayText`). Words longer than a line are cut.
 * Keeps at most `maxLines` lines; when text is dropped, the last line ends with "...".
 */
export function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  if (maxChars < 4 || maxLines < 1) throw new Error("wrapText: line too short");
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const rawWord of paragraph.split(" ")) {
      if (rawWord.length === 0) continue;
      let word = rawWord;
      while (word.length > maxChars) {
        if (line.length > 0) {
          lines.push(line);
          line = "";
        }
        lines.push(word.slice(0, maxChars));
        word = word.slice(maxChars);
      }
      if (word.length === 0) continue;
      if (line.length === 0) line = word;
      else if (line.length + 1 + word.length <= maxChars) line = `${line} ${word}`;
      else {
        lines.push(line);
        line = word;
      }
    }
    if (line.length > 0) lines.push(line);
  }
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const last = kept[maxLines - 1] ?? "";
  kept[maxLines - 1] = `${last.slice(0, maxChars - 3).trimEnd()}...`;
  return kept;
}

/** Characters that fit on one line of a frame `frameWidth` pixels wide, with side margins. */
export function maxCharsPerLine(frameWidth: number, scale: number, marginPx: number): number {
  const units = Math.floor((frameWidth - 2 * marginPx) / scale) - 2 * PAD;
  return Math.floor((units + 1) / ADVANCE);
}

type Bitmap = { rows: number; ink: boolean[][] };

let glyphCache: Map<string, Bitmap> | null = null;

function glyphs(): Map<string, Bitmap> {
  if (glyphCache) return glyphCache;
  const map = new Map<string, Bitmap>();
  for (const [ch, spec] of Object.entries(FONT)) {
    const rows = spec.split(" ");
    map.set(ch, { rows: rows.length, ink: rows.map((row) => [...row].map((cell) => cell === "#")) });
  }
  glyphCache = map;
  return map;
}

/**
 * Draws lines of display text, centred, in a box. Each font unit is `scale` pixels.
 * Width and height are even, so the image lines up with 4:2:0 chroma.
 */
export function renderTextBox(lines: string[], scale: number): TextImage {
  if (lines.length === 0) throw new Error("renderTextBox: no text");
  if (!Number.isInteger(scale) || scale < 1) throw new Error("renderTextBox: bad scale");
  const font = glyphs();
  const fallback = font.get("?");
  if (!fallback) throw new Error("renderTextBox: font has no '?'");
  const longest = Math.max(...lines.map((line) => line.length));
  const unitsWide = longest * ADVANCE - 1 + 2 * PAD;
  const unitsHigh = lines.length * (GLYPH_ROWS + LINE_GAP) - LINE_GAP + 2 * PAD;
  const width = even(unitsWide * scale);
  const height = even(unitsHigh * scale);
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba[i * 4 + 3] = BOX_ALPHA;

  lines.forEach((line, lineIndex) => {
    const left = PAD + Math.floor(((longest - line.length) * ADVANCE) / 2);
    const top = PAD + lineIndex * (GLYPH_ROWS + LINE_GAP);
    [...line].forEach((ch, charIndex) => {
      const glyph = font.get(ch) ?? fallback;
      glyph.ink.forEach((row, r) => {
        row.forEach((inked, c) => {
          if (!inked) return;
          fillUnit(rgba, width, (left + charIndex * ADVANCE + c) * scale, (top + r) * scale, scale);
        });
      });
    });
  });
  return { width, height, rgba };
}

function fillUnit(rgba: Uint8Array, width: number, x0: number, y0: number, scale: number): void {
  for (let y = y0; y < y0 + scale; y++) {
    for (let x = x0; x < x0 + scale; x++) {
      const p = (y * width + x) * 4;
      rgba[p] = 255;
      rgba[p + 1] = 255;
      rgba[p + 2] = 255;
      rgba[p + 3] = 255;
    }
  }
}

function even(n: number): number {
  return n % 2 === 0 ? n : n + 1;
}
