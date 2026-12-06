/**
 * Exact decimal numbers for amounts, quantities and prices: an integer of units and a power of
 * ten (`units × 10^-scale`), on BigInt. Adding, subtracting and multiplying are exact. The only
 * division (`divide`) keeps a fixed number of decimals, rounds half to even, and says when it
 * rounded. No binary floating point ever touches an amount.
 */

export type Decimal = { readonly units: bigint; readonly scale: number };

export const ZERO: Decimal = { units: 0n, scale: 0 };

/** The decimals a division keeps (the cost of a part of a lot, or of an average position). */
export const DIVISION_DECIMALS = 18;
/** The most digits a number read from a file may have (before and after the point). */
export const MAX_DIGITS = 40;
/** The most decimals a number read from a file may have, once its exponent is applied. */
export const MAX_SCALE = 30;
/** The largest exponent accepted in a number read from a file (`1e-8`). */
const MAX_EXPONENT = 30;

const POWERS: bigint[] = [1n];

/** 10^n as a BigInt (cached). */
export function pow10(n: number): bigint {
  while (POWERS.length <= n) POWERS.push((POWERS[POWERS.length - 1] as bigint) * 10n);
  return POWERS[n] as bigint;
}

function aligned(a: Decimal, b: Decimal): [bigint, bigint, number] {
  if (a.scale === b.scale) return [a.units, b.units, a.scale];
  if (a.scale > b.scale) return [a.units, b.units * pow10(a.scale - b.scale), a.scale];
  return [a.units * pow10(b.scale - a.scale), b.units, b.scale];
}

export function add(a: Decimal, b: Decimal): Decimal {
  const [x, y, scale] = aligned(a, b);
  return { units: x + y, scale };
}

export function sub(a: Decimal, b: Decimal): Decimal {
  const [x, y, scale] = aligned(a, b);
  return { units: x - y, scale };
}

export function mul(a: Decimal, b: Decimal): Decimal {
  return { units: a.units * b.units, scale: a.scale + b.scale };
}

export function negate(a: Decimal): Decimal {
  return { units: -a.units, scale: a.scale };
}

export function abs(a: Decimal): Decimal {
  return a.units < 0n ? negate(a) : a;
}

/** -1, 0 or 1. */
export function compare(a: Decimal, b: Decimal): number {
  const [x, y] = aligned(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function sign(a: Decimal): number {
  return a.units < 0n ? -1 : a.units > 0n ? 1 : 0;
}

export function isZero(a: Decimal): boolean {
  return a.units === 0n;
}

export function min(a: Decimal, b: Decimal): Decimal {
  return compare(a, b) <= 0 ? a : b;
}

/**
 * `a / b` with `decimals` decimals, rounded half to even. `exact` is false when the quotient had
 * more decimals (it was rounded). Throws on a division by zero (the callers never divide by zero).
 */
export function divide(a: Decimal, b: Decimal, decimals = DIVISION_DECIMALS): { value: Decimal; exact: boolean } {
  if (b.units === 0n) throw new RangeError("division by zero");
  // (a.units / 10^a.scale) / (b.units / 10^b.scale), times 10^decimals
  let numerator = a.units * pow10(b.scale + decimals);
  let denominator = b.units * pow10(a.scale);
  if (denominator < 0n) {
    numerator = -numerator;
    denominator = -denominator;
  }
  const negative = numerator < 0n;
  const n = negative ? -numerator : numerator;
  let quotient = n / denominator;
  const remainder = n % denominator;
  const twice = remainder * 2n;
  if (twice > denominator || (twice === denominator && (quotient & 1n) === 1n)) quotient += 1n;
  return { value: { units: negative ? -quotient : quotient, scale: decimals }, exact: remainder === 0n };
}

/** The plain decimal text of a number: no exponent, no trailing zero, never `-0` ("1.5", "-0.25", "0"). */
export function format(a: Decimal): string {
  let { units, scale } = a;
  while (scale > 0 && units % 10n === 0n) {
    units /= 10n;
    scale -= 1;
  }
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString();
  if (scale === 0) return `${negative ? "-" : ""}${digits}`;
  const padded = digits.padStart(scale + 1, "0");
  return `${negative ? "-" : ""}${padded.slice(0, -scale)}.${padded.slice(-scale)}`;
}

const NUMBER = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,3}))?$/;

/**
 * A plain number written with a point (`-12.5`, `.5`, `3.`, `1e-8`), or null. At most
 * `MAX_DIGITS` digits, an exponent of at most `MAX_EXPONENT`, and at most `MAX_SCALE` decimals.
 */
export function parseDecimal(text: string): Decimal | null {
  const match = NUMBER.exec(text);
  if (match === null) return null;
  const negative = match[1] === "-";
  const whole = match[2] ?? "";
  const fraction = match[3] ?? "";
  if (whole === "" && fraction === "") return null;
  if (whole.length + fraction.length > MAX_DIGITS) return null;
  const exponent = match[4] === undefined ? 0 : Number(match[4]);
  if (Math.abs(exponent) > MAX_EXPONENT) return null;
  let units = BigInt(`${whole}${fraction}`);
  let scale = fraction.length - exponent;
  if (scale < 0) {
    units *= pow10(-scale);
    scale = 0;
  }
  if (scale > MAX_SCALE) return null;
  return { units: negative ? -units : units, scale };
}

/** A number from its decimal text, for constants and tests (throws on a bad text). */
export function decimal(text: string): Decimal {
  const value = parseDecimal(text);
  if (value === null) throw new RangeError("not a decimal number");
  return value;
}
