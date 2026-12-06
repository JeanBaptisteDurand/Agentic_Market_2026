/**
 * The trades of a CSV trade history: the header is found among the first lines, each later record
 * becomes a trade or an unread row with its reason (a fixed text, never the field's content), and
 * the trades are put in time order when the file has a time column (file order otherwise; equal
 * times keep their file order).
 */
import { columnsOf, HEADER_SEARCH, isTradeHeader, normalizeHeader, type Columns, type Field } from "./columns.ts";
import { csvRecords, detectDelimiter, isBlank, type CsvRecord, type Delimiter } from "./csv.ts";
import { abs, isZero, sign, ZERO, type Decimal } from "./decimal.ts";
import { dateOrderOf, readTime, type DateOrder } from "./times.ts";
import { readAmount, readAsset, readSide, splitPair, type Side } from "./values.ts";

export type Trade = {
  /** The line of the file where the trade's record starts (1 is the first line). */
  line: number;
  /** Milliseconds since 1970 UTC, or null when the file has no time column. */
  time: number | null;
  base: string;
  quote: string;
  side: Side;
  /** The base quantity, above 0. */
  quantity: Decimal;
  /** The price in the quote currency, 0 or above. */
  price: Decimal;
  /** The fee (0 when none; negative for a rebate). */
  fee: Decimal;
  /** The fee's asset, or null when the file does not say (then the quote currency is assumed). */
  feeAsset: string | null;
};

export type UnreadRow = { line: number; reason: string };

export type ReadTrades = {
  columns: Columns | null;
  delimiter: Delimiter;
  trades: Trade[];
  unread: UnreadRow[];
  /** Records after the header that were not blank. */
  rows: number;
  dateOrder: DateOrder;
  /** True when dates written `xx/xx/yyyy` were all ambiguous (read day first). */
  dateOrderGuessed: boolean;
  /** Trades whose fee had no asset (the quote currency was assumed). */
  feeAssetAssumed: number;
  /** Trades whose quote currency came from the request, not from the file. */
  quoteFromRequest: number;
  /** True when the side came from the sign of the quantity (no side column). */
  sideFromSign: boolean;
};

/** A trade whose time text is not read yet (its `time` is set in place once the file's date order is known). */
type Pending = Trade & { timeText: string | null };

function field(record: CsvRecord, columns: Columns, name: Field): string {
  const column = columns[name];
  return column === undefined ? "" : (record.fields[column.index] ?? "");
}

/** One record as a trade (and whether its quote currency came from the request), or the reason it cannot be one. */
function readRecord(record: CsvRecord, columns: Columns, delimiter: Delimiter, requestedQuote: string | null): { trade: Pending; quoteFromRequest: boolean } | { reason: string } {
  // the side
  let side: Side | null = null;
  if (columns.side !== undefined) {
    side = readSide(field(record, columns, "side"));
    if (side === null) return { reason: "side is neither buy nor sell" };
  }
  // the quantity (its sign gives the side when there is no side column)
  const quantity = readAmount(field(record, columns, "quantity"), delimiter);
  if ("problem" in quantity) return { reason: `quantity is ${quantity.problem === "empty" ? "empty" : "not a number"}` };
  if (isZero(quantity.value)) return { reason: "quantity is zero" };
  if (side === null) side = sign(quantity.value) > 0 ? "buy" : "sell";
  // the price
  const price = readAmount(field(record, columns, "price"), delimiter);
  if ("problem" in price) return { reason: `price is ${price.problem === "empty" ? "empty" : "not a number"}` };
  if (sign(price.value) < 0) return { reason: "price is negative" };
  // the base and the quote
  let base: string | null = null;
  let quote: string | null = null;
  if (columns.pair !== undefined) {
    const pairText = field(record, columns, "pair");
    if (pairText.trim() !== "") {
      const pair = splitPair(pairText, requestedQuote);
      if (pair === null && columns.base === undefined) return { reason: "pair: cannot tell the base asset from the quote currency" };
      if (pair !== null) ({ base, quote } = pair);
    }
  }
  if (base === null && columns.base !== undefined) base = readAsset(field(record, columns, "base"));
  if (quote === null && columns.quote !== undefined) quote = readAsset(field(record, columns, "quote"));
  base ??= quantity.unit;
  quote ??= price.unit ?? columns.price?.unit ?? null;
  let fromRequest = false;
  if (quote === null && requestedQuote !== null) {
    quote = requestedQuote;
    fromRequest = true;
  }
  if (base === null) return { reason: "no base asset" };
  if (quote === null) return { reason: "no quote currency" };
  if (base === quote) return { reason: "the base asset and the quote currency are the same" };
  // the fee
  let fee: Decimal = ZERO;
  let feeAsset: string | null = null;
  if (columns.fee !== undefined) {
    const read = readAmount(field(record, columns, "fee"), delimiter);
    if ("problem" in read) {
      if (read.problem === "not a number") return { reason: "fee is not a number" };
    } else {
      fee = read.value;
      feeAsset = readAsset(field(record, columns, "feeAsset")) ?? read.unit ?? columns.fee.unit ?? null;
    }
  }
  // the time (read later, once the order of day and month is known for the whole file)
  let timeText: string | null = null;
  if (columns.time !== undefined) {
    timeText = field(record, columns, "time").trim();
    if (columns.clock !== undefined) timeText = `${timeText} ${field(record, columns, "clock").trim()}`.trim();
    if (timeText === "") return { reason: "time is empty" };
  }
  return { trade: { line: record.line, time: null, timeText, base, quote, side, quantity: abs(quantity.value), price: price.value, fee, feeAsset }, quoteFromRequest: fromRequest };
}

/** The trades of a trade history's text. */
export function readTrades(text: string, requestedQuote: string | null): ReadTrades {
  const delimiter = detectDelimiter(text);
  // read by hand: a for-of that stops at the header would close the generator
  const records = csvRecords(text, delimiter);
  const result: ReadTrades = { columns: null, delimiter, trades: [], unread: [], rows: 0, dateOrder: "day-first", dateOrderGuessed: false, feeAssetAssumed: 0, quoteFromRequest: 0, sideFromSign: false };

  // the header: among the first non-blank records
  let header: { record: CsvRecord; columns: Columns } | null = null;
  for (let seen = 0; header === null && seen < HEADER_SEARCH; ) {
    const next = records.next();
    if (next.done === true) break;
    if (isBlank(next.value)) continue;
    seen += 1;
    const columns = columnsOf(next.value.fields);
    if (isTradeHeader(columns)) header = { record: next.value, columns };
  }
  if (header === null) return result;
  const { columns } = header;
  result.columns = columns;
  result.sideFromSign = columns.side === undefined;
  const headerKey = header.record.fields.map(normalizeHeader).join("\u0001");

  const pending: Pending[] = [];
  // one string per asset name, shared by every trade (a large history repeats a few names)
  const names = new Map<string, string>();
  const shared = (name: string): string => {
    const known = names.get(name);
    if (known !== undefined) return known;
    names.set(name, name);
    return name;
  };
  for (let next = records.next(); next.done !== true; next = records.next()) {
    const record = next.value;
    if (isBlank(record)) continue;
    result.rows += 1;
    if (record.fields.map(normalizeHeader).join("\u0001") === headerKey) {
      result.unread.push({ line: record.line, reason: "a repeated header row" });
      continue;
    }
    const read = readRecord(record, columns, delimiter, requestedQuote);
    if ("reason" in read) {
      result.unread.push({ line: record.line, reason: read.reason });
      continue;
    }
    if (read.quoteFromRequest) result.quoteFromRequest += 1;
    const trade = read.trade;
    if (!isZero(trade.fee) && trade.feeAsset === null) result.feeAssetAssumed += 1;
    trade.base = shared(trade.base);
    trade.quote = shared(trade.quote);
    if (trade.feeAsset !== null) trade.feeAsset = shared(trade.feeAsset);
    pending.push(trade);
  }

  // the times, in one order of day and month for the whole file
  if (columns.time !== undefined) {
    const { order, guessed } = dateOrderOf(pending.map((p) => p.timeText ?? ""));
    result.dateOrder = order;
    result.dateOrderGuessed = guessed;
  }
  const timed: Trade[] = [];
  for (const trade of pending) {
    if (trade.timeText !== null) {
      const time = readTime(trade.timeText, result.dateOrder);
      trade.timeText = null;
      if (time === null) {
        result.unread.push({ line: trade.line, reason: "time is not a date" });
        continue;
      }
      trade.time = time;
    }
    timed.push(trade);
  }
  pending.length = 0;
  if (columns.time !== undefined) timed.sort((a, b) => (a.time as number) - (b.time as number) || a.line - b.line);
  result.unread.sort((a, b) => a.line - b.line);
  result.trades = timed;
  return result;
}
