/** Times are shown in UTC (judges are in several time zones), with a relative hint. */
const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false });

export function utc(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : `${DATE.format(new Date(t))} UTC`;
}

/** "8 s ago", "in 6 d", "just now". */
export function relative(iso: string, nowMs: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const diff = Math.round((t - nowMs) / 1000);
  const abs = Math.abs(diff);
  if (abs < 2) return "just now";
  const [n, unit] =
    abs < 60 ? [abs, "s"] : abs < 3600 ? [Math.round(abs / 60), "min"] : abs < 86_400 ? [Math.round(abs / 3600), "h"] : [Math.round(abs / 86_400), "d"];
  return diff < 0 ? `${n} ${unit} ago` : `in ${n} ${unit}`;
}

/** `0x84db…809c`. */
export function shortHash(value: string, keep = 4): string {
  if (!/^0x[0-9a-fA-F]+$/.test(value) || value.length <= 2 + keep * 2 + 1) return value;
  return `${value.slice(0, 2 + keep)}…${value.slice(-keep)}`;
}

/** `0x84dbe720…` → ["0x84db", "e720", …]: groups of 4 to compare two hashes by eye. */
export function hashGroups(value: string): string[] {
  if (!/^0x[0-9a-fA-F]+$/.test(value)) return [value];
  const body = value.slice(2);
  const groups: string[] = [];
  for (let i = 0; i < body.length; i += 4) groups.push(body.slice(i, i + 4));
  groups[0] = `0x${groups[0] ?? ""}`;
  return groups;
}

/** "0.50 / 2.00", and the ratio for a meter (0 to 1). */
export function ratio(spent: string, cap: string): number {
  const s = Number(spent);
  const c = Number(cap);
  if (!Number.isFinite(s) || !Number.isFinite(c) || c <= 0) return 0;
  return Math.max(0, Math.min(1, s / c));
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
