/**
 * The patterns (src/detect.ts) and their checksums (src/validate.ts), on realistic writings:
 * what is found, what is left alone, and the canonical value that makes two writings of the same
 * number share a label. Every identifier here is a published test value or computed for the
 * test; none belongs to anyone.
 */
import { describe, expect, it } from "vitest";
import { findCards, findEmails, findIbans, findIpv4s, findNirs, findPhones, type Span } from "../src/detect.ts";
import { cardSchemeLength, cardValid, ibanValid, luhnValid, nirValid } from "../src/validate.ts";

/** The text of each span. */
const texts = (text: string, spans: Span[]) => spans.map((s) => text.slice(s.start, s.end));
/** The canonical value of each span. */
const values = (spans: Span[]) => spans.map((s) => s.value);

/** A prefix completed with its Luhn check digit (for numbers that pass Luhn but are not cards). */
function withLuhn(prefix: string): string {
  for (let d = 0; d <= 9; d++) if (luhnValid(`${prefix}${d}`)) return `${prefix}${d}`;
  throw new Error("unreachable");
}

describe("the checksums", () => {
  it("Luhn: the published test cards pass, a changed digit fails", () => {
    for (const card of ["4111111111111111", "5555555555554444", "378282246310005", "4222222222222", "2223003122003222", "6011111111111117", "3530111333300000", "30569309025904"]) {
      expect(luhnValid(card)).toBe(true);
      expect(cardValid(card)).toBe(true);
    }
    expect(luhnValid("4111111111111112")).toBe(false);
    expect(luhnValid("")).toBe(false);
    expect(luhnValid("41a1")).toBe(false);
  });

  it("a card needs a card scheme's first digits and length, not only Luhn", () => {
    const siret = withLuhn("7328293200007"); // 14 digits, Luhn by design, starts with 7
    const imei = withLuhn("35209900176148"); // 15 digits, Luhn by design, starts with 35
    expect(luhnValid(siret) && luhnValid(imei)).toBe(true);
    expect(cardValid(siret)).toBe(false);
    expect(cardValid(imei)).toBe(false);
    expect(cardSchemeLength(withLuhn("41111111111111"))).toBe(false); // Visa never has 15 digits
    expect(luhnValid("0000000000000000")).toBe(true);
    expect(cardValid("0000000000000000")).toBe(false); // a placeholder, not a card
  });

  it("IBAN: the registry's examples pass; a changed digit, a wrong length or an unknown country fail", () => {
    for (const iban of ["FR7630006000011234567890189", "DE89370400440532013000", "GB29NWBK60161331926819", "BE68539007547034", "NL91ABNA0417164300", "CH9300762011623852957", "ES9121000418450200051332", "IT60X0542811101000000123456"]) {
      expect(ibanValid(iban)).toBe(true);
    }
    expect(ibanValid("FR7630006000011234567890188")).toBe(false);
    expect(ibanValid("FR763000600001123456789018")).toBe(false);
    expect(ibanValid("ZZ7630006000011234567890189")).toBe(false);
    expect(ibanValid("fr7630006000011234567890189")).toBe(false); // upper case only here: the detector upper-cases first
  });

  it("French social security number: the key is 97 less the first 13 digits mod 97, Corsica read as 19 and 18", () => {
    // keys computed with an independent BigInt formula
    for (const nir of ["185057800608491", "269057512345631", "185052A12345633", "185052B12345660", "185059912345607"]) expect(nirValid(nir)).toBe(true);
    expect(nirValid("185057800608436")).toBe(false); // wrong key
    expect(nirValid("585057800608491")).toBe(false); // no such first digit
    expect(nirValid("185137800608491")).toBe(false); // month 13
    expect(nirValid("1850578006084")).toBe(false); // no key
  });
});

describe("e-mail addresses", () => {
  it("finds plain, sub-addressed, international and upper-case addresses, without the punctuation around them", () => {
    const text = "Écrire à martin.dupont@example.fr. Copie : jean+contrats@sub.example.co.uk, (contact@acme.io), mailto:a.b@c.de, 用户@例子.广告 et MARTIN.DUPONT@EXAMPLE.FR";
    const spans = findEmails(text);
    expect(texts(text, spans)).toEqual(["martin.dupont@example.fr", "jean+contrats@sub.example.co.uk", "contact@acme.io", "a.b@c.de", "用户@例子.广告", "MARTIN.DUPONT@EXAMPLE.FR"]);
    expect(spans[0]?.value).toBe(spans[5]?.value);
  });

  it("leaves alone what is not an address", () => {
    const text = "@martin, not@domain, foo@bar, user@ (empty) and 2 @ 3.";
    expect(findEmails(text)).toEqual([]);
  });
});

describe("IBANs", () => {
  it("finds them in groups, compact, in lower case, and stops at the country's length", () => {
    const text = "IBAN : FR76 3000 6000 0112 3456 7890 189 EUR; FR7630006000011234567890189; fr76 3000 6000 0112 3456 7890 189\nDE89 3704 0044 0532 0130 00, GB29 NWBK 6016 1331 9268 19 et BE68 5390 0754 7034.";
    const spans = findIbans(text);
    expect(texts(text, spans)).toEqual(["FR76 3000 6000 0112 3456 7890 189", "FR7630006000011234567890189", "fr76 3000 6000 0112 3456 7890 189", "DE89 3704 0044 0532 0130 00", "GB29 NWBK 6016 1331 9268 19", "BE68 5390 0754 7034"]);
    expect(new Set(values(spans).slice(0, 3))).toEqual(new Set(["FR7630006000011234567890189"]));
  });

  it("leaves alone a wrong checksum, a number glued to a word, and look-alike references", () => {
    const text = "FR76 3000 6000 0112 3456 7890 188, FR7630006000011234567890189X, AB12 3456 7890, XX76300060000112345678901";
    expect(findIbans(text)).toEqual([]);
  });
});

describe("French social security numbers", () => {
  it("finds them with spaces, dots, compact, with a dash before the key, and for Corsica", () => {
    const text = "NIR 1 85 05 78 006 084 91; 185057800608491; 1.85.05.78.006.084.91; 1 85 05 78 006 084 - 91; 1 85 05 2A 123 456 33; 185052B12345660";
    const spans = findNirs(text);
    expect(texts(text, spans)).toEqual(["1 85 05 78 006 084 91", "185057800608491", "1.85.05.78.006.084.91", "1 85 05 78 006 084 - 91", "1 85 05 2A 123 456 33", "185052B12345660"]);
    expect(new Set(values(spans).slice(0, 4))).toEqual(new Set(["185057800608491"]));
  });

  it("leaves alone a wrong key, a number without its key, and a longer number", () => {
    expect(findNirs("1 85 05 78 006 084 36, 1850578006084, 91185057800608491")).toEqual([]);
  });
});

describe("payment cards", () => {
  it("finds them with spaces, hyphens or compact, and cuts them out of a longer run", () => {
    const text = "Visa 4111 1111 1111 1111, 4111-1111-1111-1111, MC 5555555555554444, Amex 3782 822463 10005, réf. 12 4111 1111 1111 1111, 4111 1111 1111 1111 123, exp 12/27";
    const spans = findCards(text);
    expect(texts(text, spans)).toEqual(["4111 1111 1111 1111", "4111-1111-1111-1111", "5555555555554444", "3782 822463 10005", "4111 1111 1111 1111", "4111 1111 1111 1111"]);
    expect(values(spans)[1]).toBe("4111111111111111");
  });

  it("leaves alone a wrong Luhn sum, a SIRET, an IMEI, zeros and prices", () => {
    const text = `4111 1111 1111 1112, SIRET ${withLuhn("7328293200007")}, IMEI ${withLuhn("35209900176148")}, 0000 0000 0000 0000, 1 234 567,89 €`;
    expect(findCards(text)).toEqual([]);
  });
});

describe("phone numbers", () => {
  it("finds French numbers written every usual way, with one canonical value", () => {
    const text = "06 12 34 56 78 / 06.12.34.56.78 / 06-12-34-56-78 / 0612345678 / +33 6 12 34 56 78 / +33 (0)6 12 34 56 78 / +33612345678 / 0033 6 12 34 56 78 / +33 06 12 34 56 78";
    const spans = findPhones(text);
    expect(spans).toHaveLength(9);
    expect(new Set(values(spans))).toEqual(new Set(["+33612345678"]));
    expect(new Set(texts(text, spans))).toEqual(new Set(text.split(" / ")));
  });

  it("finds international and North American numbers", () => {
    const text = "London +44 20 7946 0958, Berlin +49 (0)30 123456, SF +1 (415) 555-2671, (415) 555-2671, 415.555.2671 and 415-555-2671.";
    const spans = findPhones(text).sort((a, b) => a.start - b.start);
    expect(texts(text, spans)).toEqual(["+44 20 7946 0958", "+49 (0)30 123456", "+1 (415) 555-2671", "(415) 555-2671", "415.555.2671", "415-555-2671"]);
    expect(values(spans)).toEqual(["+442079460958", "+4930123456", "+14155552671", "+14155552671", "+14155552671", "+14155552671"]);
  });

  it("cuts a number that runs into another one at a group, and leaves alone dates, short numbers, SIREN and the digits of an IBAN", () => {
    const text = "+44 20 7946 0958 2024";
    expect(texts(text, findPhones(text))).toEqual(["+44 20 7946 0958"]);
    expect(findPhones("le 2024-12-06 à 10.30, 06 12 34, SIREN 732 829 320, FR76 3000 6000 0612 3456 7890 189, 12 06 12 34 56 78")).toEqual([]);
  });
});

describe("IPv4 addresses", () => {
  it("finds addresses, without their port or prefix length", () => {
    const text = "Serveur 192.168.1.20:8080, réseau 10.0.0.1/24, DNS 8.8.8.8. Local 127.0.0.1";
    expect(texts(text, findIpv4s(text))).toEqual(["192.168.1.20", "10.0.0.1", "8.8.8.8", "127.0.0.1"]);
  });

  it("leaves alone octets above 255, longer dotted numbers and versions glued to a letter", () => {
    expect(findIpv4s("256.1.1.1, 1.2.3.4.5, v1.2.3.4, 192.168.001.001, 1.2.3")).toEqual([]);
  });
});

describe("long inputs", () => {
  it("scans long runs of letters, digits and separators in linear time", () => {
    const runs = ["a".repeat(500_000), "1".repeat(500_000), "1 ".repeat(250_000), "a.".repeat(250_000), "a@".repeat(250_000), "+1".repeat(250_000)].join("\n");
    const started = performance.now();
    for (const find of [findEmails, findIbans, findNirs, findCards, findPhones, findIpv4s]) find(runs);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
