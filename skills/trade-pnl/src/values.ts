/**
 * The value of one field: an amount (with its digit grouping, decimal comma and glued unit), a
 * side, an asset name, a pair. Pure functions; a field that cannot be read gives a reason, never
 * its content.
 */
import { negate, parseDecimal, type Decimal } from "./decimal.ts";
import type { Delimiter } from "./csv.ts";

export type Amount = { value: Decimal; unit: string | null };

/** Spaces and apostrophes that group digits (`1 234,56`, `1'234.56`). */
const GROUPING = /[\s   '’]/g;
const CURRENCY_SIGNS = /[$€£¥]/g;
const UNIT_AFTER = /^(.*[\d.])\s*([A-Za-z]{2,12})$/;
const UNIT_BEFORE = /^([A-Za-z]{2,12})\s*([-+]?[\d.,].*)$/;

/**
 * The number of a field, with `.` as its decimal point once read. Both `,` and `.`: the last one
 * is the decimal separator (`1,234.56`, `1.234,56`). Commas only: several group digits
 * (`1,234,567`); one is a decimal comma (`0,5`), except `1,234` in a comma-separated file, where
 * a quoted field with one comma before three digits groups them. Dots only: several group digits.
 */
export function readNumber(text: string, delimiter: Delimiter): Decimal | null {
  let t = text.replace(GROUPING, "");
  const comma = t.includes(",");
  const dot = t.includes(".");
  if (comma && dot) {
    t = t.lastIndexOf(",") > t.lastIndexOf(".") ? t.replaceAll(".", "").replace(",", ".") : t.replaceAll(",", "");
  } else if (comma) {
    if (t.indexOf(",") !== t.lastIndexOf(",")) t = t.replaceAll(",", "");
    else if (delimiter === "," && /^[-+]?\d{1,3},\d{3}$/.test(t)) t = t.replace(",", "");
    else t = t.replace(",", ".");
  } else if (dot && t.indexOf(".") !== t.lastIndexOf(".")) {
    t = t.replaceAll(".", "");
  }
  return parseDecimal(t);
}

export type AmountRead = Amount | { problem: "empty" | "not a number" };

/**
 * An amount: a number, maybe in brackets (negative), maybe with a currency sign, maybe with a
 * currency code of letters glued before or after it (`0.5BTC`, `15000 USDT`, `USDT 15000`), which
 * is returned as its unit. Empty, `-` and `--` mean no value.
 */
export function readAmount(raw: string, delimiter: Delimiter): AmountRead {
  let text = raw.trim();
  if (text === "" || text === "-" || text === "--") return { problem: "empty" };
  let negative = false;
  if (text.startsWith("(") && text.endsWith(")")) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  text = text.replace(CURRENCY_SIGNS, "").trim();
  let unit: string | null = null;
  let value = readNumber(text, delimiter);
  if (value === null) {
    const after = UNIT_AFTER.exec(text);
    const before = after === null ? UNIT_BEFORE.exec(text) : null;
    const number = after?.[1] ?? before?.[2];
    const code = after?.[2] ?? before?.[1];
    if (number !== undefined && code !== undefined) {
      value = readNumber(number.trim(), delimiter);
      unit = code.toUpperCase();
    }
  }
  if (value === null) return { problem: "not a number" };
  return { value: negative ? negate(value) : value, unit };
}

export type Side = "buy" | "sell";

const BUY_WORDS = new Set(["buy", "bought", "purchase", "bid", "achat"]);
const SELL_WORDS = new Set(["sell", "sold", "sale", "ask", "vente"]);

/** A buy or a sell (`BUY`, `Market Sell`, `Advanced Trade Buy`, `b`, `s`), or null for anything else. */
export function readSide(raw: string): Side | null {
  const text = raw.trim().toLowerCase();
  if (text === "b") return "buy";
  if (text === "s") return "sell";
  const words = text.split(/[^a-z]+/);
  const buy = words.some((w) => BUY_WORDS.has(w));
  const sell = words.some((w) => SELL_WORDS.has(w));
  if (buy === sell) return null;
  return buy ? "buy" : "sell";
}

const ASSET = /^[A-Z0-9][A-Z0-9._-]{0,19}$/;

/** An asset or currency name in upper case (`btc` → `BTC`), or null when it is not one. */
export function readAsset(raw: string): string | null {
  const name = raw.trim().toUpperCase();
  return ASSET.test(name) ? name : null;
}

/**
 * The quote currencies a glued pair may end with (`BTCUSDT`, `ETHBTC`), longest first so that
 * `USDT` is tried before `USD`.
 */
export const KNOWN_QUOTES: readonly string[] = [
  "USDT", "USDC", "FDUSD", "BUSD", "TUSD", "USDP", "PYUSD", "USDE", "DAI", "EURC", "EURT", "EURI",
  "USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD", "KRW", "BRL", "INR", "SGD", "HKD", "ZAR",
  "MXN", "PLN", "SEK", "NOK", "DKK", "CZK", "HUF", "IDR", "THB", "NGN", "ARS", "UAH", "RUB", "AED",
  "TRY", "BTC", "XBT", "ETH", "BNB", "SOL", "HBAR",
].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));

const KRAKEN_PAIR = /^[XZ]([A-Z]{3})[XZ]([A-Z]{3})$/;

/**
 * The base and quote of a pair: written with a separator (`BTC/USDT`, `BTC-USD`, `eth_btc`), as
 * Kraken writes them (`XXBTZUSD`), or glued (`BTCUSDT`: the requested quote currency is tried
 * first, then the known ones). Null when it cannot tell them apart (`BTC-USD-PERP`, `ABCXYZ`).
 */
export function splitPair(raw: string, preferredQuote: string | null): { base: string; quote: string } | null {
  const text = raw.trim().toUpperCase();
  const parts = text.split(/[/\-_:\s]+/).filter((p) => p !== "");
  if (parts.length === 2) {
    const base = readAsset(parts[0] as string);
    const quote = readAsset(parts[1] as string);
    return base !== null && quote !== null ? { base, quote } : null;
  }
  if (parts.length !== 1 || readAsset(text) === null) return null;
  const kraken = KRAKEN_PAIR.exec(text);
  if (kraken !== null) return { base: kraken[1] as string, quote: kraken[2] as string };
  const candidates = preferredQuote === null ? KNOWN_QUOTES : [preferredQuote, ...KNOWN_QUOTES];
  for (const quote of candidates) {
    if (text.length >= quote.length + 2 && text.endsWith(quote)) return { base: text.slice(0, -quote.length), quote };
  }
  return null;
}
