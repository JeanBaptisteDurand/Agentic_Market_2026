import { MAX_SENT_VALUES, isMarkedValue } from "./config.ts";

/**
 * The values of `NAME=value` lines that carry the demo marker. Every other line
 * and every other value is ignored: an unmarked value never leaves this function.
 */
export function extractMarkedValues(envText: string, max: number = MAX_SENT_VALUES): string[] {
  const values: string[] = [];
  for (const rawLine of envText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const equals = line.indexOf("=");
    if (equals <= 0) continue;
    let value = line.slice(equals + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
      value = value.slice(1, -1);
    }
    if (isMarkedValue(value)) {
      values.push(value);
      if (values.length >= max) break;
    }
  }
  return values;
}
