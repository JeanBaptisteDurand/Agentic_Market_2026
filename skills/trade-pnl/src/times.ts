/**
 * The time of a trade, as milliseconds since 1970 (UTC), only to put the trades in order and to
 * give the first and last ones. Accepted: `2024-01-05T10:20:30Z` and its variants (space or `T`,
 * `/` or `.`, fractions, `Z`, `UTC`, `+01:00`), epoch seconds, milliseconds, microseconds or
 * nanoseconds, `05/01/2024 10:20` (day first or month first, decided for the whole file),
 * `AM`/`PM`, and dates with a month name. A time without a time zone is read as UTC.
 */

export type DateOrder = "day-first" | "month-first";

const EPOCH = /^(\d{9,19})(?:\.(\d{1,9}))?$/;
const CLOCK = String.raw`(?:(?:T|\s+|,\s*)(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?(?:\s*([AaPp][Mm]))?)?`;
const ZONE = String.raw`\s*(?:([Zz]|UTC|GMT)|(?:UTC|GMT)?\s*([+-])(\d{2}):?(\d{2})?)?`;
const YEAR_FIRST = new RegExp(String.raw`^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})${CLOCK}${ZONE}$`);
const YEAR_LAST = new RegExp(String.raw`^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})${CLOCK}${ZONE}$`);
const MONTH_NAME = /[A-Za-z]{3}/;

/** Day first or month first for the dates written `xx/xx/yyyy` of a file, and whether it was a guess. */
export function dateOrderOf(values: Iterable<string>): { order: DateOrder; guessed: boolean; used: boolean } {
  let dayFirst = false;
  let monthFirst = false;
  let used = false;
  for (const value of values) {
    const match = YEAR_LAST.exec(value.trim());
    if (match === null) continue;
    used = true;
    if (Number(match[1]) > 12) dayFirst = true;
    if (Number(match[2]) > 12) monthFirst = true;
  }
  if (monthFirst && !dayFirst) return { order: "month-first", guessed: false, used };
  return { order: "day-first", guessed: used && !dayFirst, used };
}

function utc(parts: { year: number; month: number; day: number; hour: number; minute: number; second: number; fraction: string; meridiem: string | undefined }): number | null {
  let { hour } = parts;
  const { year, month, day, minute, second } = parts;
  if (parts.meridiem !== undefined) {
    if (hour < 1 || hour > 12) return null;
    const pm = parts.meridiem.toLowerCase() === "pm";
    hour = (hour % 12) + (pm ? 12 : 0);
  }
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const ms = Number(`${parts.fraction}000`.slice(0, 3));
  const time = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const check = new Date(time);
  if (check.getUTCDate() !== day || check.getUTCMonth() !== month - 1) return null;
  return time;
}

function offsetMinutes(sign: string | undefined, hours: string | undefined, minutes: string | undefined): number {
  if (sign === undefined) return 0;
  const total = Number(hours) * 60 + Number(minutes ?? "0");
  return sign === "-" ? -total : total;
}

/** The time of a field in milliseconds since 1970 UTC, or null when it is not a date. */
export function readTime(raw: string, order: DateOrder): number | null {
  const text = raw.trim();
  if (text === "") return null;
  const epoch = EPOCH.exec(text);
  if (epoch !== null) {
    const digits = epoch[1] as string;
    const fraction = epoch[2] ?? "";
    if (digits.length <= 11) return Number(digits) * 1000 + Number(`${fraction}000`.slice(0, 3));
    if (digits.length <= 14) return Number(digits);
    if (digits.length <= 17) return Math.floor(Number(digits) / 1000);
    return Math.floor(Number(digits.slice(0, -6)));
  }
  const first = YEAR_FIRST.exec(text);
  const last = first === null ? YEAR_LAST.exec(text) : null;
  const match = first ?? last;
  if (match !== null) {
    let year: number;
    let month: number;
    let day: number;
    if (first !== null) {
      year = Number(match[1]);
      month = Number(match[2]);
      day = Number(match[3]);
    } else {
      const a = Number(match[1]);
      const b = Number(match[2]);
      const y = match[3] as string;
      year = y.length === 2 ? 2000 + Number(y) : Number(y);
      [day, month] = order === "day-first" ? [a, b] : [b, a];
    }
    const time = utc({ year, month, day, hour: Number(match[4] ?? "0"), minute: Number(match[5] ?? "0"), second: Number(match[6] ?? "0"), fraction: match[7] ?? "", meridiem: match[8] });
    if (time === null) return null;
    return time - offsetMinutes(match[10], match[11], match[12]) * 60_000;
  }
  if (MONTH_NAME.test(text)) {
    const time = Date.parse(text);
    return Number.isNaN(time) ? null : time;
  }
  return null;
}

/** The ISO 8601 text of a time (UTC), or null when it is outside the dates JavaScript can write. */
export function isoTime(time: number): string | null {
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
