// One rule for every date on the Proofs page (6/12: the same admission read "in 7 d" on one tab and "ends in 6 d" on
// another, one helper rounding and the other truncating). Whole units, always truncated: "in 6 d" until 7 full days
// remain, "59 min ago" until a full hour has passed. A time is never said to be further than it is.

/** "in 6 d", "3 min ago", "just now"; empty for a time that cannot be read. */
export function relativeTime(iso: string, nowMs: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const diff = Math.trunc((t - nowMs) / 1000);
  const abs = Math.abs(diff);
  if (abs < 2) return "just now";
  const [n, unit] = abs < 60 ? [abs, "s"] : abs < 3600 ? [Math.floor(abs / 60), "min"] : abs < 86_400 ? [Math.floor(abs / 3600), "h"] : [Math.floor(abs / 86_400), "d"];
  return diff > 0 ? `in ${n} ${unit}` : `${n} ${unit} ago`;
}

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false });

/** "6 Dec 2026, 01:40 UTC"; the text as given when it cannot be read. */
export function utcTime(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : `${DATE.format(new Date(t))} UTC`;
}
