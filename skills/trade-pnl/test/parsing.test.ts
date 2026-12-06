/**
 * The readers under the books: exact decimals, the text and its CSV records, the columns, one
 * field's value, the times, and the request text.
 */
import { describe, expect, it } from "vitest";
import { columnsOf, isTradeHeader } from "../src/columns.ts";
import { csvRecords, decodeText, detectDelimiter, NotText } from "../src/csv.ts";
import { add, decimal, divide, format, mul, parseDecimal, sub } from "../src/decimal.ts";
import { parseRequest } from "../src/request.ts";
import { dateOrderOf, readTime } from "../src/times.ts";
import { readAmount, readSide, splitPair } from "../src/values.ts";

const f = (text: string) => format(decimal(text));

describe("exact decimals", () => {
  it("reads and writes plain decimals, without exponent, trailing zero or -0", () => {
    expect(f("12.500")).toBe("12.5");
    expect(f("-0.25")).toBe("-0.25");
    expect(f("-0")).toBe("0");
    expect(f(".5")).toBe("0.5");
    expect(f("3.")).toBe("3");
    expect(f("1e-8")).toBe("0.00000001");
    expect(f("2.5E3")).toBe("2500");
    expect(f("+7")).toBe("7");
  });

  it("refuses what is not a plain number, too many digits or decimals", () => {
    for (const bad of ["", ".", "-", "1,5", "1.2.3", "abc", "1e", "1e400", `1${"0".repeat(40)}`, "1e-31", "0x10", "Infinity", "NaN"]) expect(parseDecimal(bad)).toBeNull();
    expect(parseDecimal("9".repeat(40))).not.toBeNull();
  });

  it("adds, subtracts and multiplies exactly (no binary rounding)", () => {
    expect(format(add(decimal("0.1"), decimal("0.2")))).toBe("0.3");
    expect(format(sub(decimal("1"), decimal("0.9")))).toBe("0.1");
    expect(format(mul(decimal("0.00000001"), decimal("123456789.12345678")))).toBe("1.2345678912345678");
    expect(format(mul(decimal("-1.5"), decimal("2")))).toBe("-3");
  });

  it("divides half to even at a fixed number of decimals, and says when it rounded", () => {
    const d = (a: string, b: string, places: number) => divide(decimal(a), decimal(b), places);
    expect(d("1", "3", 2)).toEqual({ value: decimal("0.33"), exact: false });
    expect(format(d("2", "3", 2).value)).toBe("0.67");
    expect(format(d("0.125", "1", 2).value)).toBe("0.12");
    expect(format(d("0.135", "1", 2).value)).toBe("0.14");
    expect(format(d("-2", "3", 2).value)).toBe("-0.67");
    expect(format(d("2", "-3", 2).value)).toBe("-0.67");
    expect(d("1", "4", 2)).toEqual({ value: { units: 25n, scale: 2 }, exact: true });
    expect(format(divide(decimal("20000"), decimal("0.4995")).value)).toBe("40040.04004004004004004");
    expect(() => divide(decimal("1"), decimal("0"))).toThrow();
  });
});

describe("the text and its CSV records", () => {
  it("reads UTF-8 (with or without a byte order mark), UTF-16 with one, and Windows-1252 otherwise", () => {
    expect(decodeText(new TextEncoder().encode("a,b"))).toEqual({ text: "a,b", encoding: "utf-8" });
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toEqual({ text: "a", encoding: "utf-8" });
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0x2c, 0x00, 0x62, 0x00]))).toEqual({ text: "a,b", encoding: "utf-16le" });
    expect(decodeText(new Uint8Array([0xfe, 0xff, 0x00, 0x61]))).toEqual({ text: "a", encoding: "utf-16be" });
    expect(decodeText(new Uint8Array([0x50, 0x72, 0x69, 0x78, 0x20, 0x80]))).toEqual({ text: "Prix €", encoding: "windows-1252" });
    expect(decodeText(new Uint8Array([0x51, 0x75, 0x61, 0x6e, 0x74, 0x69, 0x74, 0xe9, 0x3b, 0x93, 0x81, 0x94, 0x9f]))).toEqual({ text: "Quantité;“\u0081”Ÿ", encoding: "windows-1252" });
  });

  it("refuses a file with NUL bytes (not text)", () => {
    expect(() => decodeText(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]))).toThrow(NotText);
  });

  it("finds the delimiter the first lines use most, outside quotes", () => {
    expect(detectDelimiter("a,b,c\n1,2,3\n")).toBe(",");
    expect(detectDelimiter("a;b;c\n\"1,5\";\"2,5\";3\n")).toBe(";");
    expect(detectDelimiter("a\tb\tc\n1\t2\t3\n")).toBe("\t");
    expect(detectDelimiter("a|b|c\n")).toBe("|");
    expect(detectDelimiter("one column\n")).toBe(",");
  });

  it("splits records with quotes, escaped quotes, delimiters and line breaks inside quotes, CRLF, and gives each one's first line", () => {
    const text = 'a,"b, c","say ""hi"""\r\n\r\n1,"two\nlines",3\n4,,\n"open';
    expect([...csvRecords(text, ",")]).toEqual([
      { line: 1, fields: ["a", "b, c", 'say "hi"'] },
      { line: 3, fields: ["1", "two\nlines", "3"] },
      { line: 5, fields: ["4", "", ""] },
      { line: 6, fields: ["open"] },
    ]);
    expect([...csvRecords("x;y\r1;2\r", ";")]).toEqual([
      { line: 1, fields: ["x", "y"] },
      { line: 2, fields: ["1", "2"] },
    ]);
  });
});

describe("the columns", () => {
  it("knows the common export headers and their aliases", () => {
    const binance = columnsOf(["Date(UTC)", "Pair", "Side", "Price", "Executed", "Amount", "Fee"]);
    expect(Object.fromEntries(Object.entries(binance).map(([k, v]) => [k, v.header]))).toEqual({ time: "Date(UTC)", pair: "Pair", side: "Side", price: "Price", quantity: "Executed", fee: "Fee" });
    const coinbase = columnsOf(["Timestamp", "Transaction Type", "Asset", "Quantity Transacted", "Spot Price Currency", "Spot Price at Transaction", "Subtotal", "Total (inclusive of fees and/or spread)", "Fees and/or Spread", "Notes"]);
    expect(Object.fromEntries(Object.entries(coinbase).map(([k, v]) => [k, v.header]))).toEqual({ time: "Timestamp", side: "Transaction Type", base: "Asset", quantity: "Quantity Transacted", quote: "Spot Price Currency", price: "Spot Price at Transaction", fee: "Fees and/or Spread" });
    const french = columnsOf(["Date", "Heure", "Paire", "Sens", "Quantité", "Prix", "Frais", "Devise frais"]);
    expect(Object.fromEntries(Object.entries(french).map(([k, v]) => [k, v.header]))).toEqual({ time: "Date", clock: "Heure", pair: "Paire", side: "Sens", quantity: "Quantité", price: "Prix", fee: "Frais", feeAsset: "Devise frais" });
    expect(isTradeHeader(binance) && isTradeHeader(coinbase) && isTradeHeader(french)).toBe(true);
  });

  it("prefers the specific name (Executed over Amount, Side over Type) and keeps a bracketed unit as a hint", () => {
    const columns = columnsOf(["Type", "Side", "Amount", "Executed", "Price (USD)", "Fee (BNB)", "Symbol"]);
    expect(columns.side?.header).toBe("Side");
    expect(columns.quantity?.header).toBe("Executed");
    expect(columns.price).toMatchObject({ header: "Price (USD)", unit: "USD" });
    expect(columns.fee).toMatchObject({ header: "Fee (BNB)", unit: "BNB" });
  });

  it("is not a trade header without a quantity, a price, and a pair or base", () => {
    expect(isTradeHeader(columnsOf(["# Test input"]))).toBe(false);
    expect(isTradeHeader(columnsOf(["Date", "Pair", "Side", "Price"]))).toBe(false);
    expect(isTradeHeader(columnsOf(["Date", "Side", "Quantity", "Price"]))).toBe(false);
  });
});

describe("one field's value", () => {
  const amount = (raw: string, delimiter: "," | ";" = ",") => {
    const read = readAmount(raw, delimiter);
    return "problem" in read ? read.problem : `${format(read.value)}${read.unit === null ? "" : ` ${read.unit}`}`;
  };

  it("reads digit grouping and decimal commas", () => {
    expect(amount("1,234.56")).toBe("1234.56");
    expect(amount("1.234,56")).toBe("1234.56");
    expect(amount("1,234,567")).toBe("1234567");
    expect(amount("1.234.567")).toBe("1234567");
    expect(amount("0,5")).toBe("0.5");
    expect(amount("1,234")).toBe("1234");
    expect(amount("1,234", ";")).toBe("1.234");
    expect(amount("60 000,00", ";")).toBe("60000");
    expect(amount("1'234.5")).toBe("1234.5");
  });

  it("reads signs, brackets, currency signs and glued units", () => {
    expect(amount("$1,000.50")).toBe("1000.5");
    expect(amount("-€12")).toBe("-12");
    expect(amount("(12.5)")).toBe("-12.5");
    expect(amount("0.50000000BTC")).toBe("0.5 BTC");
    expect(amount("15000.00 USDT")).toBe("15000 USDT");
    expect(amount("USDT 15000")).toBe("15000 USDT");
    expect(amount("1e-8")).toBe("0.00000001");
  });

  it("says empty or not a number", () => {
    expect(amount("")).toBe("empty");
    expect(amount(" - ")).toBe("empty");
    expect(amount("abc")).toBe("not a number");
    expect(amount("12abc34")).toBe("not a number");
    expect(amount("0.5 BTC2")).toBe("not a number");
  });

  it("reads buy and sell sides, and nothing else", () => {
    for (const buy of ["BUY", "buy", "Market Buy", "Advanced Trade Buy", "b", "Achat", "bought"]) expect(readSide(buy)).toBe("buy");
    for (const sell of ["SELL", "Limit Sell", "s", "Vente", "sold"]) expect(readSide(sell)).toBe("sell");
    for (const other of ["Send", "Receive", "Convert", "Rewards Income", "", "buy/sell", "limit"]) expect(readSide(other)).toBeNull();
  });

  it("splits pairs: separators, Kraken's names, glued with a known or requested quote", () => {
    expect(splitPair("BTC/USDT", null)).toEqual({ base: "BTC", quote: "USDT" });
    expect(splitPair("btc-usd", null)).toEqual({ base: "BTC", quote: "USD" });
    expect(splitPair("eth_btc", null)).toEqual({ base: "ETH", quote: "BTC" });
    expect(splitPair("XXBTZUSD", null)).toEqual({ base: "XBT", quote: "USD" });
    expect(splitPair("BTCUSDT", null)).toEqual({ base: "BTC", quote: "USDT" });
    expect(splitPair("HBARUSDC", null)).toEqual({ base: "HBAR", quote: "USDC" });
    expect(splitPair("ETHBTC", null)).toEqual({ base: "ETH", quote: "BTC" });
    expect(splitPair("ABCXYZ", null)).toBeNull();
    expect(splitPair("ABCXYZ", "XYZ")).toEqual({ base: "ABC", quote: "XYZ" });
    expect(splitPair("BTC-USD-PERP", null)).toBeNull();
    expect(splitPair("USDT", null)).toBeNull();
  });
});

describe("the times", () => {
  const at = (text: string, order: "day-first" | "month-first" = "day-first") => {
    const time = readTime(text, order);
    return time === null ? null : new Date(time).toISOString();
  };

  it("reads ISO-like dates, with or without a time zone (UTC by default)", () => {
    expect(at("2024-01-05T10:20:30Z")).toBe("2024-01-05T10:20:30.000Z");
    expect(at("2024-01-05 10:20:30")).toBe("2024-01-05T10:20:30.000Z");
    expect(at("2024-01-05 10:20:30.1234")).toBe("2024-01-05T10:20:30.123Z");
    expect(at("2024/01/05 10:20")).toBe("2024-01-05T10:20:00.000Z");
    expect(at("2024-01-05 10:20:30 UTC")).toBe("2024-01-05T10:20:30.000Z");
    expect(at("2024-01-05T10:20:30+01:00")).toBe("2024-01-05T09:20:30.000Z");
    expect(at("2024-01-05T10:20:30-0530")).toBe("2024-01-05T15:50:30.000Z");
    expect(at("2024-01-05")).toBe("2024-01-05T00:00:00.000Z");
  });

  it("reads epoch seconds, milliseconds, microseconds and nanoseconds", () => {
    expect(at("1704450030")).toBe("2024-01-05T10:20:30.000Z");
    expect(at("1704450030.5")).toBe("2024-01-05T10:20:30.500Z");
    expect(at("1704450030123")).toBe("2024-01-05T10:20:30.123Z");
    expect(at("1704450030123456")).toBe("2024-01-05T10:20:30.123Z");
    expect(at("1704450030123456789")).toBe("2024-01-05T10:20:30.123Z");
  });

  it("reads xx/xx/yyyy day first or month first, with AM and PM", () => {
    expect(at("05/01/2024 10:20")).toBe("2024-01-05T10:20:00.000Z");
    expect(at("01/05/2024 3:20:30 PM", "month-first")).toBe("2024-01-05T15:20:30.000Z");
    expect(at("01/05/2024 12:00 AM", "month-first")).toBe("2024-01-05T00:00:00.000Z");
    expect(at("05.01.24")).toBe("2024-01-05T00:00:00.000Z");
    expect(dateOrderOf(["13/01/2024", "01/02/2024"])).toEqual({ order: "day-first", guessed: false, used: true });
    expect(dateOrderOf(["01/13/2024", "01/02/2024"])).toEqual({ order: "month-first", guessed: false, used: true });
    expect(dateOrderOf(["01/02/2024"])).toEqual({ order: "day-first", guessed: true, used: true });
    expect(dateOrderOf(["2024-01-02"])).toEqual({ order: "day-first", guessed: false, used: false });
  });

  it("reads month names and refuses what is not a date", () => {
    expect(at("Jan 5, 2024 10:20:30 UTC")).toBe("2024-01-05T10:20:30.000Z");
    for (const bad of ["", "yesterday", "2024-02-30", "2024-13-01", "25:00", "2024-01-05 24:00", "Test input."]) expect(at(bad)).toBeNull();
  });
});

describe("the request text (the agent's words land here)", () => {
  it("is valid for any short text: FIFO and no quote currency by default", () => {
    for (const text of [undefined, "", "Test input.", "please", "Calcule mes gains"]) expect(parseRequest(text)).toMatchObject({ method: "fifo", methodNamed: false, quote: null });
  });

  it("reads the method, in words or as an acronym, the first one named winning", () => {
    expect(parseRequest("compute my realized PnL from trades.txt using LIFO, report in EUR")).toMatchObject({ method: "lifo", quote: "EUR" });
    expect(parseRequest("use the weighted average cost method")).toMatchObject({ method: "average", methodNamed: true });
    expect(parseRequest("last in, first out please")).toMatchObject({ method: "lifo" });
    expect(parseRequest("First-in first-out")).toMatchObject({ method: "fifo", methodNamed: true });
    expect(parseRequest("fifo, not lifo")).toMatchObject({ method: "fifo", methodsConflict: true });
    expect(parseRequest("avg")).toMatchObject({ method: "average" });
  });

  it("reads the quote currency, never a word that is not one", () => {
    expect(parseRequest("in usdt").quote).toBe("USDT");
    expect(parseRequest("try it in usdc").quote).toBe("USDC");
    expect(parseRequest("totals in TRY").quote).toBe("TRY");
    expect(parseRequest("export the CSV in HBAR").quote).toBe("HBAR");
    expect(parseRequest("report in MYCOIN").quote).toBe("MYCOIN");
    expect(parseRequest("everything in my file, as CSV and PNL").quote).toBeNull();
    expect(parseRequest("my BTC trades in USDT").quote).toBe("USDT");
    expect(parseRequest("my BTC trades, please").quote).toBe("BTC");
    expect(parseRequest("my BTC trades in USDT").codes).toEqual(["MY", "BTC", "TRADES", "IN", "USDT"]);
  });
});
