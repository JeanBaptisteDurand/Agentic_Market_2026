/**
 * The trade history as text, then as CSV records: the encoding (UTF-8, UTF-16 with its byte order
 * mark, else Windows-1252), the delimiter (comma, semicolon, tab or bar, whichever the first lines
 * use most outside quotes) and the records (RFC 4180 quotes, `""` inside a quoted field, line
 * breaks inside quotes, CRLF, LF or CR), each with the line it starts on; blank lines are skipped.
 */

export type Encoding = "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";

/** A file that is not text (a spreadsheet, an archive): refused before anything is computed. */
export class NotText extends Error {
  override name = "NotText";
}

/**
 * Windows-1252's characters for the bytes 0x80 to 0x9F (the other bytes are Latin-1's). Node's own
 * `TextDecoder("windows-1252")` reads these bytes as Latin-1 control characters, so the table is ours.
 */
const WINDOWS_1252_HIGH: readonly number[] = [
  0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178,
];

function windows1252(bytes: Uint8Array): string {
  const latin1 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  return latin1.replace(/[\u0080-\u009f]/g, (c) => String.fromCharCode(WINDOWS_1252_HIGH[c.charCodeAt(0) - 0x80] as number));
}

/** The text of the file. A NUL character means it is not a text file. */
export function decodeText(bytes: Uint8Array): { text: string; encoding: Encoding } {
  let text: string;
  let encoding: Encoding;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = "utf-16le";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = "utf-16be";
  else encoding = "utf-8";
  try {
    // the byte order mark, when there is one, is removed by the decoder
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    if (encoding !== "utf-8") throw new NotText("the trade history is not readable text");
    encoding = "windows-1252";
    text = windows1252(bytes);
  }
  if (text.includes("\u0000")) throw new NotText("the trade history is not a text file");
  return { text, encoding };
}

export const DELIMITERS = [",", ";", "\t", "|"] as const;
export type Delimiter = (typeof DELIMITERS)[number];

/** How many of the first non-empty lines decide the delimiter. */
const DELIMITER_LINES = 20;

/** The delimiter the first lines use most, outside quotes (a comma when none is used). */
export function detectDelimiter(text: string): Delimiter {
  const counts = new Map<Delimiter, number>(DELIMITERS.map((d) => [d, 0]));
  let lines = 0;
  let quoted = false;
  let seen = false;
  for (let i = 0; i < text.length && lines < DELIMITER_LINES; i++) {
    const c = text[i] as string;
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "\n" || c === "\r")) {
      if (seen) lines += 1;
      seen = false;
    } else if (!quoted) {
      if (c !== " ") seen = true;
      const count = counts.get(c as Delimiter);
      if (count !== undefined) counts.set(c as Delimiter, count + 1);
    }
  }
  let best: Delimiter = ",";
  for (const d of DELIMITERS) if ((counts.get(d) ?? 0) > (counts.get(best) ?? 0)) best = d;
  return best;
}

export type CsvRecord = { line: number; fields: string[] };

const QUOTE = 34;
const LF = 10;
const CR = 13;

/**
 * The records of a CSV text, in order. A quoted field may hold delimiters, line breaks and `""`;
 * characters after its closing quote are kept; an unclosed quote runs to the end of the text.
 * A blank line gives no record.
 */
export function* csvRecords(text: string, delimiter: Delimiter): Generator<CsvRecord> {
  const d = delimiter.charCodeAt(0);
  const n = text.length;
  let i = 0;
  let line = 1;
  while (i < n) {
    // a blank line is no record
    const first = text.charCodeAt(i);
    if (first === LF || first === CR) {
      i += first === CR && text.charCodeAt(i + 1) === LF ? 2 : 1;
      line += 1;
      continue;
    }
    const start = line;
    const fields: string[] = [];
    for (;;) {
      let value = "";
      if (text.charCodeAt(i) === QUOTE) {
        i += 1;
        let from = i;
        for (;;) {
          if (i >= n) {
            value += text.slice(from, i);
            break;
          }
          const c = text.charCodeAt(i);
          if (c === QUOTE) {
            if (text.charCodeAt(i + 1) === QUOTE) {
              value += text.slice(from, i + 1);
              i += 2;
              from = i;
              continue;
            }
            value += text.slice(from, i);
            i += 1;
            break;
          }
          if (c === LF || (c === CR && text.charCodeAt(i + 1) !== LF)) line += 1;
          i += 1;
        }
        const rest = i;
        while (i < n) {
          const c = text.charCodeAt(i);
          if (c === d || c === LF || c === CR) break;
          i += 1;
        }
        value += text.slice(rest, i);
      } else {
        const from = i;
        while (i < n) {
          const c = text.charCodeAt(i);
          if (c === d || c === LF || c === CR) break;
          i += 1;
        }
        value = text.slice(from, i);
      }
      fields.push(value);
      if (i >= n) break;
      if (text.charCodeAt(i) === d) {
        i += 1;
        if (i >= n) {
          fields.push("");
          break;
        }
        continue;
      }
      // the end of the record: CRLF, LF or CR
      i += text.charCodeAt(i) === CR && text.charCodeAt(i + 1) === LF ? 2 : 1;
      line += 1;
      break;
    }
    yield { line: start, fields };
  }
}

/** True for a record with nothing but blanks (a blank line, or `,,,`). */
export function isBlank(record: CsvRecord): boolean {
  return record.fields.every((f) => f.trim() === "");
}
