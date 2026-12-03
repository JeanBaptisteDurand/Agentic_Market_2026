/**
 * Token amounts as bigint base units. No floating point anywhere.
 *
 * - Circle USDC (`0.0.429274`) and SaucerSwap test USDC (`0.0.5449`): 6 decimals.
 * - HBAR: 8 decimals (1 HBAR = 100 000 000 tinybars).
 *
 * In JSON, an amount is a string of base units without leading zeros (`"150000"` is
 * 0.15 USDC); see `BaseUnitsSchema`.
 */

export class AmountError extends Error {
  override name = "AmountError";
}

export const USDC_DECIMALS = 6;
export const HBAR_DECIMALS = 8;

const BASE_UNITS_RE = /^(0|[1-9]\d*)$/;

function checkDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new AmountError(`bad decimals: ${decimals}`);
}

/**
 * Parses a decimal string (`"0.15"`, `"2"`, `"14.000001"`) into base units.
 * Refuses signs, exponents, spaces, separators, an empty integer or fraction part,
 * and more fraction digits than `decimals` (no silent rounding).
 */
export function parseUnits(value: string, decimals: number): bigint {
  checkDecimals(decimals);
  const m = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!m) throw new AmountError(`not a plain decimal amount: ${JSON.stringify(value)}`);
  const whole = m[1]!;
  const fraction = m[2] ?? "";
  if (fraction.length > decimals) {
    throw new AmountError(`too many decimals in ${JSON.stringify(value)} (at most ${decimals})`);
  }
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
}

/**
 * Formats base units as a decimal string. Trailing zeros are dropped, but at least
 * `minFractionDigits` digits are kept (`formatUnits(500000n, 6, { minFractionDigits: 2 })` → `"0.50"`).
 */
export function formatUnits(value: bigint, decimals: number, options: { minFractionDigits?: number } = {}): string {
  checkDecimals(decimals);
  const minFractionDigits = Math.min(options.minFractionDigits ?? 0, decimals);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = (abs / base).toString();
  let fraction = decimals === 0 ? "" : (abs % base).toString().padStart(decimals, "0");
  while (fraction.length > minFractionDigits && fraction.endsWith("0")) fraction = fraction.slice(0, -1);
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/** `"0.15"` → `150000n`. */
export function parseUsdc(value: string): bigint {
  return parseUnits(value, USDC_DECIMALS);
}

/** `150000n` → `"0.15"` (or `"0.15"` with `{ minFractionDigits: 2 }`, `"2.00"` for `2000000n`). */
export function formatUsdc(value: bigint, options?: { minFractionDigits?: number }): string {
  return formatUnits(value, USDC_DECIMALS, options);
}

/** `"25"` HBAR → `2500000000n` tinybars. */
export function parseHbar(value: string): bigint {
  return parseUnits(value, HBAR_DECIMALS);
}

/** Tinybars → HBAR as a decimal string. */
export function formatHbar(tinybars: bigint, options?: { minFractionDigits?: number }): string {
  return formatUnits(tinybars, HBAR_DECIMALS, options);
}

/** Reads a JSON base-units string (`"150000"`). Refuses leading zeros, signs and decimals. */
export function baseUnitsToBigInt(value: string): bigint {
  if (!BASE_UNITS_RE.test(value)) throw new AmountError(`not a base-units integer string: ${JSON.stringify(value)}`);
  return BigInt(value);
}

/** Writes a non-negative bigint as a JSON base-units string. */
export function toBaseUnits(value: bigint): string {
  if (value < 0n) throw new AmountError(`negative amount: ${value}`);
  return value.toString();
}

/** `parseUnits` that returns null instead of throwing (for zod refinements, which must not throw). */
export function tryParseUnits(value: string, decimals: number): bigint | null {
  try {
    return parseUnits(value, decimals);
  } catch {
    return null;
  }
}

/** `baseUnitsToBigInt` that returns null instead of throwing. */
export function tryBaseUnits(value: unknown): bigint | null {
  return isBaseUnits(value) ? BigInt(value) : null;
}

export function isBaseUnits(value: unknown): value is string {
  return typeof value === "string" && BASE_UNITS_RE.test(value) && value.length <= 78;
}
