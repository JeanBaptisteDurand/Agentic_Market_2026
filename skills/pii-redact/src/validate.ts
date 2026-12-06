/**
 * The checksums that tell a real identifier from a number that only looks like one: the Luhn sum
 * and the card schemes' lengths (payment cards), the IBAN's mod-97 and its length per country, and
 * the key of a French social security number (NIR). Pure functions on compact strings (no
 * separator): `src/detect.ts` finds the candidates and calls them.
 */

/** True when every character is a digit 0-9. */
function allDigits(text: string): boolean {
  return /^\d+$/.test(text);
}

/** The Luhn check (ISO/IEC 7812-1) on a string of digits. */
export function luhnValid(digits: string): boolean {
  if (!allDigits(digits) || digits.length < 2) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Mastercard's 2-series: 2221 to 2720. */
function mastercard2(digits: string): boolean {
  const four = Number(digits.slice(0, 4));
  return four >= 2221 && four <= 2720;
}

/**
 * True when the digits have the length and the first digits of a card scheme: Visa (4: 13, 16 or
 * 19 digits), Mastercard (51-55 and 2221-2720: 16), American Express (34, 37: 15), Diners Club
 * (300-305, 36, 38, 39: 14 to 19), JCB (35: 16 to 19), Discover, UnionPay and Maestro (other 5 and
 * 6: 16 to 19). A French SIRET (14 digits, Luhn by design) or an IMEI (15 digits) is not a card
 * unless it also starts like one.
 */
export function cardSchemeLength(digits: string): boolean {
  const n = digits.length;
  if (n < 13 || n > 19) return false;
  if (digits.startsWith("4")) return n === 13 || n === 16 || n === 19;
  if (/^3[47]/.test(digits)) return n === 15;
  if (/^3(?:0[0-5]|[689])/.test(digits)) return n >= 14;
  if (digits.startsWith("35")) return n >= 16;
  if (/^5[1-5]/.test(digits) || mastercard2(digits)) return n === 16;
  if (/^[56]/.test(digits)) return n >= 16;
  return false;
}

/** A payment card number: a card scheme's length and first digits, the Luhn sum, not one repeated digit. */
export function cardValid(digits: string): boolean {
  return allDigits(digits) && cardSchemeLength(digits) && !/^(\d)\1+$/.test(digits) && luhnValid(digits);
}

/** The length of an IBAN per country (the IBAN registry, ISO 13616). */
export const IBAN_LENGTHS: Readonly<Record<string, number>> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27, BR: 29, BY: 28,
  CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18,
  FK: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HN: 28, HR: 21, HU: 28,
  IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20,
  LU: 20, LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MN: 20, MR: 27, MT: 31, MU: 30, NI: 28,
  NL: 18, NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, RU: 33, SA: 24,
  SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26,
  UA: 29, VA: 22, VG: 24, XK: 20, YE: 30,
};

/** The remainder mod 97 of a long number written in decimal digits. */
function mod97(digits: string): number {
  let rest = 0;
  for (let i = 0; i < digits.length; i++) rest = (rest * 10 + (digits.charCodeAt(i) - 48)) % 97;
  return rest;
}

/**
 * An IBAN (upper case, no separator): a known country, that country's length, letters and digits
 * only, and the mod-97 check (ISO 7064): the first four characters moved to the end, each letter
 * read as two digits (A = 10 … Z = 35), the remainder mod 97 is 1.
 */
export function ibanValid(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(iban)) return false;
  if (IBAN_LENGTHS[iban.slice(0, 2)] !== iban.length) return false;
  const moved = iban.slice(4) + iban.slice(0, 4);
  let digits = "";
  for (const c of moved) digits += c >= "A" && c <= "Z" ? String(c.charCodeAt(0) - 55) : c;
  return mod97(digits) === 1;
}

/**
 * A French social security number (NIR), 15 characters without separator: the sex (1 or 2; 3, 4,
 * 7 and 8 for the special and temporary numbers), the year (2 digits), the month (01-12, or 20 and
 * above when it is unknown), the department (2 digits, or 2A and 2B for Corsica), the town (3
 * digits), the order (3 digits), then the key: 97 less the first 13 characters mod 97 (2A read as
 * 19, 2B as 18).
 */
export function nirValid(nir: string): boolean {
  const m = /^([1-478])(\d{2})(\d{2})(\d{2}|2[AB])(\d{3})(\d{3})(\d{2})$/.exec(nir);
  if (m === null) return false;
  const [, , , month, department, , , key] = m as unknown as [string, string, string, string, string, string, string, string];
  const mm = Number(month);
  if (!((mm >= 1 && mm <= 12) || mm >= 20)) return false;
  if (department === "00") return false;
  const body = nir.slice(0, 13).replace("2A", "19").replace("2B", "18");
  return 97 - mod97(body) === Number(key);
}
