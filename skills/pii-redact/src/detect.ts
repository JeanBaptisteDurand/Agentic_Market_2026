/**
 * The patterns of personal data, found in a text and checked: e-mail addresses, IBANs (mod-97),
 * French social security numbers (their key), payment card numbers (Luhn and a card scheme),
 * phone numbers (French, North American and any international number written with +), IPv4
 * addresses. Each detector returns spans of the original text with a canonical value (the same
 * number written two ways gets the same label); the value never leaves the worker.
 *
 * Every pattern starts where the character before it cannot extend it (a lookbehind on its own
 * characters) and has bounded repetitions, so each scan is linear in the text, even on a long run
 * of letters or digits.
 */
import { cardValid, IBAN_LENGTHS, ibanValid, nirValid } from "./validate.ts";

export const KINDS = ["email", "phone", "iban", "card", "ip", "ssn", "name"] as const;
export type Kind = (typeof KINDS)[number];

/** The word of each kind in its labels: `[EMAIL 1]`, `[SSN 2]`… */
export const LABELS: Readonly<Record<Kind, string>> = { email: "EMAIL", phone: "PHONE", iban: "IBAN", card: "CARD", ip: "IP", ssn: "SSN", name: "NAME" };

/** A span `[start, end)` of the original text, its kind and its canonical value (for the label only). */
export type Span = { start: number; end: number; kind: Kind; value: string };

/** One separator inside a number: space, no-break space, narrow no-break space, dot or hyphen. */
const SEP = "[ .\\u00a0\\u202f-]";
/** The same without the dot (inside an IBAN or a card number, where a dot never separates groups). */
const GAP = "[ \\u00a0\\u202f-]";

function digitsOf(text: string): string {
  return text.replace(/\D/g, "");
}

// ---------------------------------------------------------------- e-mail addresses

const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,24}(?![\p{L}\p{N}-])/gu;

export function findEmails(text: string): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(EMAIL)) {
    // Punctuation before the first letter or digit is not part of the address ("…:.martin@…", "--martin@…").
    const lead = /^[._%+-]*/.exec(m[0])?.[0].length ?? 0;
    if (m[0][lead] === "@") continue;
    const address = m[0].slice(lead);
    spans.push({ start: m.index + lead, end: m.index + m[0].length, kind: "email", value: address.toLowerCase() });
  }
  return spans;
}

// ---------------------------------------------------------------- IBANs

/** Where an IBAN may start: two letters and two digits, not inside a word. */
const IBAN_START = /(?<![\p{L}\p{N}])[A-Za-z]{2}\d{2}/gu;
const ALNUM = /[A-Za-z0-9]/;
const IBAN_GAP = new RegExp(`^${GAP}$`, "u");

/**
 * IBANs written compact or in groups (single spaces or hyphens between characters): from each
 * start, exactly the country's length in letters and digits, then the mod-97 check. The next
 * character must not continue the word ("FR76… 189 EUR" stops before "EUR").
 */
export function findIbans(text: string): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(IBAN_START)) {
    const country = m[0].slice(0, 2).toUpperCase();
    const length = IBAN_LENGTHS[country];
    if (length === undefined) continue;
    let compact = "";
    let i = m.index;
    let end = i;
    while (i < text.length && compact.length < length) {
      const c = text[i] as string;
      if (ALNUM.test(c)) {
        compact += c;
        i += 1;
        end = i;
      } else if (IBAN_GAP.test(c) && compact.length >= 4 && i + 1 < text.length && ALNUM.test(text[i + 1] as string)) {
        i += 1;
      } else break;
    }
    if (compact.length !== length) continue;
    if (end < text.length && /[\p{L}\p{N}]/u.test(text[end] as string)) continue;
    const iban = compact.toUpperCase();
    if (ibanValid(iban)) spans.push({ start: m.index, end, kind: "iban", value: iban });
  }
  return spans;
}

// ---------------------------------------------------------------- French social security numbers

/** 13 characters (the department may be 2A or 2B), then the key, single separators anywhere, up to 3 before the key ("… 084 - 36"). */
const NIR = new RegExp(`(?<![\\p{L}\\p{N}])[1-478](?:${SEP}?\\d){5}${SEP}?[\\dABab](?:${SEP}?\\d){6}${SEP}{0,3}\\d${SEP}?\\d(?![\\p{L}\\p{N}])`, "gu");

export function findNirs(text: string): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(NIR)) {
    const compact = m[0].replace(/[^0-9A-Za-z]/g, "").toUpperCase();
    if (nirValid(compact)) spans.push({ start: m.index, end: m.index + m[0].length, kind: "ssn", value: compact });
  }
  return spans;
}

// ---------------------------------------------------------------- payment cards

/** A run of 13 to 23 digits with single separators, not inside a longer number or word. */
const CARD_RUN = new RegExp(`(?<![\\p{L}\\p{N}])[1-9](?:${GAP}?\\d){12,22}(?![\\p{L}\\p{N}])`, "gu");

/**
 * The longest part of a run, cut where its groups are cut (at separators), that passes `valid`:
 * a card followed by " 123", or preceded by a short reference, is still found. Null when none.
 */
function bestGroupSlice(run: string, valid: (digits: string) => boolean, minDigits: number, maxDigits: number): { from: number; to: number; digits: string } | null {
  // before[i]: the digits of run[0, i); a slice [from, to) holds before[to] - before[from] digits
  const before: number[] = [0];
  const cuts: number[] = [0];
  const ends: number[] = [];
  for (let i = 0; i < run.length; i++) {
    const digit = /\d/.test(run[i] as string);
    before.push((before[i] as number) + (digit ? 1 : 0));
    if (!digit) cuts.push(i + 1);
    else if (i + 1 === run.length || !/\d/.test(run[i + 1] as string)) ends.push(i + 1);
  }
  let best: { from: number; to: number; digits: string } | null = null;
  for (const from of cuts) {
    for (const to of ends) {
      const count = (before[to] as number) - (before[from] as number);
      if (to <= from || count < minDigits || count > maxDigits || (best !== null && count <= best.digits.length)) continue;
      const digits = digitsOf(run.slice(from, to));
      if (valid(digits)) best = { from, to, digits };
    }
  }
  return best;
}

export function findCards(text: string): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(CARD_RUN)) {
    const whole = digitsOf(m[0]);
    if (cardValid(whole)) {
      spans.push({ start: m.index, end: m.index + m[0].length, kind: "card", value: whole });
      continue;
    }
    const part = bestGroupSlice(m[0], cardValid, 13, 19);
    if (part !== null) spans.push({ start: m.index + part.from, end: m.index + part.to, kind: "card", value: part.digits });
  }
  return spans;
}

// ---------------------------------------------------------------- phone numbers

/** Not glued to a letter, a digit or a +, nor to the end of another number ("12 06 12…"). */
const PHONE_BEFORE = `(?<![\\p{L}\\p{N}+]|\\d${SEP})`;
/** Not followed by a digit, nor by a separator and a digit. */
const PHONE_AFTER = `(?![\\p{N}]|${SEP}\\d)`;

/** +33 or 0033, an optional trunk 0 or "(0)", then the 9 digits of a French number in pairs. */
const PHONE_FR_INTL = new RegExp(`(?<![\\p{L}\\p{N}+])(?:\\+|00)33${SEP}?(?:\\(0\\)${SEP}?|0)?[1-9](?:${SEP}?\\d{2}){4}${PHONE_AFTER}`, "gu");
/** A French national number: 0, then 9 digits in pairs ("06 12 34 56 78", "01.23.45.67.89", "0612345678"). */
const PHONE_FR = new RegExp(`${PHONE_BEFORE}0[1-9](?:${SEP}?\\d{2}){4}${PHONE_AFTER}`, "gu");
/** A North American number: "(415) 555-2671", "415-555-2671", "415.555.2671". */
const PHONE_NANP = new RegExp(`${PHONE_BEFORE}(?:\\([2-9]\\d{2}\\)${SEP}?|[2-9]\\d{2}${SEP})[2-9]\\d{2}${SEP}\\d{4}${PHONE_AFTER}`, "gu");
/** Any other number written with + and a country code ("+44 20 7946 0958", "+1 (415) 555-2671", "+49 (0)30 123456"). */
const PHONE_INTL = new RegExp(`(?<![\\p{L}\\p{N}+])\\+(?!33)[1-9](?:${SEP}?(?:\\(\\d{1,4}\\)|\\d)){6,16}(?![\\p{N}])`, "gu");

/** The digits of an international number, without a "(0)" trunk prefix. */
function intlDigits(text: string): string {
  return digitsOf(text.replace(/\(0\)/g, ""));
}

export function findPhones(text: string): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(PHONE_FR_INTL)) {
    const national = digitsOf(m[0].replace(/^(?:\+|00)33/, "").replace(/\(0\)/, "")).replace(/^0/, "");
    spans.push({ start: m.index, end: m.index + m[0].length, kind: "phone", value: `+33${national}` });
  }
  for (const m of text.matchAll(PHONE_FR)) {
    spans.push({ start: m.index, end: m.index + m[0].length, kind: "phone", value: `+33${digitsOf(m[0]).slice(1)}` });
  }
  for (const m of text.matchAll(PHONE_NANP)) {
    spans.push({ start: m.index, end: m.index + m[0].length, kind: "phone", value: `+1${digitsOf(m[0])}` });
  }
  for (const m of text.matchAll(PHONE_INTL)) {
    // E.164: 15 digits at most, the country code included; 8 at least here (shorter is rarely a phone).
    const fits = (digits: string) => digits.length >= 8 && digits.length <= 15;
    const whole = intlDigits(m[0]);
    if (fits(whole)) {
      spans.push({ start: m.index, end: m.index + m[0].length, kind: "phone", value: `+${whole}` });
      continue;
    }
    // Too long: the longest start of it, cut at a separator, that fits ("+44 20 7946 0958 2024").
    let end = -1;
    for (let i = m[0].length - 1; i > 1; i--) {
      if (/[ .  -]/u.test(m[0][i] as string) && fits(intlDigits(m[0].slice(0, i)))) {
        end = i;
        break;
      }
    }
    if (end > 0) spans.push({ start: m.index, end: m.index + end, kind: "phone", value: `+${intlDigits(m[0].slice(0, end))}` });
  }
  return spans;
}

// ---------------------------------------------------------------- IPv4 addresses

const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
/** Four octets of 0-255, not part of a longer dotted number ("1.2.3.4.5") or of a word ("v1.2.3.4"). */
const IPV4 = new RegExp(`(?<![\\p{L}\\p{N}.])${OCTET}(?:\\.${OCTET}){3}(?![\\p{N}]|\\.\\d)`, "gu");

export function findIpv4s(text: string): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(IPV4)) spans.push({ start: m.index, end: m.index + m[0].length, kind: "ip", value: m[0] });
  return spans;
}

/**
 * Every pattern, in the order of precedence used when two spans overlap: the checked identifiers
 * first (e-mail, IBAN, social security number, card), then phones and IPv4 addresses.
 */
export const PATTERN_DETECTORS: ReadonlyArray<(text: string) => Span[]> = [findEmails, findIbans, findNirs, findCards, findPhones, findIpv4s];
