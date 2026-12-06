/**
 * The skill's logic: a CSV trade history in, the realized profit and loss report out. Pure and
 * synchronous: no file, no clock, no randomness. `src/job.ts` reads the inputs from `/in` and
 * `src/cli.ts` writes the report to `/out/report.json`.
 *
 * Every amount is a decimal text in the pair's quote currency ("1234.5"), computed exactly
 * (`src/decimal.ts`); quantities are in the base asset. How the books work: `src/ledger.ts`.
 */
import type { Field } from "./columns.ts";
import { decodeText, type Encoding } from "./csv.ts";
import { add, divide, format, isZero, sign, ZERO, type Decimal } from "./decimal.ts";
import { openPosition, runLedger, type Book } from "./ledger.ts";
import { parseRequest, type Method, type Request } from "./request.ts";
import { isoTime } from "./times.ts";
import { readTrades, type ReadTrades, type UnreadRow } from "./trades.ts";

export type AssetReport = {
  asset: string;
  quote: string;
  trades: number;
  buys: number;
  sells: number;
  bought: string;
  sold: string;
  buyValue: string;
  sellValue: string;
  /** After fees: the sells' fees, and the buys' fees of what was sold. */
  realizedPnl: string;
  fees: string;
  /** What is still held, at its cost (with its buys' fees). `averageCost` is cost ÷ quantity, rounded to 18 decimals. */
  open: { quantity: string; cost: string; averageCost: string | null };
  /** Sold with no earlier buy in the file: no known cost, left out of `realizedPnl`. */
  unmatched: { quantity: string; proceeds: string };
};

export type QuoteTotals = { quote: string; assets: number; trades: number; realizedPnl: string; fees: string; openCost: string; unmatchedProceeds: string };

export type PnlReport = {
  v: 1;
  method: Method;
  /** The quote currency whose totals and assets come first: the requested one when the file has it. */
  quote: string | null;
  trades: number;
  firstTrade: string | null;
  lastTrade: string | null;
  /** One total per quote currency, never converted into another. */
  totals: QuoteTotals[];
  assets: AssetReport[];
  /** Fees paid in an asset that is neither the base nor the quote of their pair: left out of the PnL. */
  feesNotConverted: Array<{ asset: string; amount: string; trades: number }>;
  /** The rows after the header: read as trades, or not read. */
  rows: { total: number; read: number; unread: number };
  /** The rows not read, with the reason (the first `MAX_UNREAD_LISTED`). */
  unread: UnreadRow[];
  /** The header of the file's column used for each field. */
  columns: Partial<Record<Field, string>>;
  /** True when a share of a lot or of proceeds was rounded to 18 decimals (the rest stays with what is left). */
  rounded: boolean;
  notes: string[];
};

/** How many unread rows the report lists (it counts them all). */
export const MAX_UNREAD_LISTED = 100;

export const NOTES = {
  noHeader: "No header row with a quantity, a price and a pair or base asset column was found in the first 20 lines: no trade was read.",
  noSide: "There is no side column: positive quantities are read as buys and negative ones as sells.",
  noTime: "There is no time column: the trades are taken in the order of the file.",
  dayFirst: "Every date written as xx/xx/yyyy could be read either way: they are read day first.",
  feeInQuote: "Fees without an asset are taken in the quote currency of their pair.",
  quoteFromRequest: "Rows without a quote currency are taken in the requested quote currency.",
  otherFees: "Fees paid in an asset other than their pair's are listed in feesNotConverted and left out of the profit and loss.",
  unmatched: "Some sells had no earlier buy in the file for all their quantity: that part has no known cost and is under unmatched, out of the realized profit and loss.",
  severalQuotes: "Each pair is its own book, and amounts are never converted between quote currencies: there is one total per quote currency.",
  quoteMissing: (quote: string) => `No trade in the file is quoted in ${quote}, the requested currency.`,
  methods: "The request named more than one method: the first one named is used.",
  rounded: "Some shares of a lot or of proceeds were rounded to 18 decimals, half to even; what was left keeps the exact rest, so the totals lose nothing.",
  windows1252: "The file is not UTF-8 text: it was read as Windows-1252.",
  unreadCut: `Only the first ${MAX_UNREAD_LISTED} rows not read are listed.`,
} as const;

function sum(values: Decimal[]): Decimal {
  return values.reduce((a, b) => add(a, b), ZERO);
}

function assetReport(book: Book): AssetReport {
  const open = openPosition(book);
  return {
    asset: book.asset,
    quote: book.quote,
    trades: book.buys + book.sells,
    buys: book.buys,
    sells: book.sells,
    bought: format(book.bought),
    sold: format(book.sold),
    buyValue: format(book.buyValue),
    sellValue: format(book.sellValue),
    realizedPnl: format(book.realizedPnl),
    fees: format(book.fees),
    open: { quantity: format(open.quantity), cost: format(open.cost), averageCost: sign(open.quantity) > 0 ? format(divide(open.cost, open.quantity).value) : null },
    unmatched: { quantity: format(book.unmatchedQuantity), proceeds: format(book.unmatchedProceeds) },
  };
}

/** The quote currency to put first: the requested one if the file has it, else the first one the request names, else the most traded. */
export function reportingQuote(tradesPerQuote: ReadonlyMap<string, number>, requested: string | null, codes: readonly string[]): string | null {
  if (requested !== null && tradesPerQuote.has(requested)) return requested;
  for (const code of codes) if (tradesPerQuote.has(code)) return code;
  let best: string | null = null;
  for (const [quote, count] of tradesPerQuote) {
    const bestCount = best === null ? -1 : (tradesPerQuote.get(best) as number);
    if (count > bestCount || (count === bestCount && best !== null && quote < best)) best = quote;
  }
  return best;
}

/** The report of a trade history (its bytes) for the text input `options`. Throws `NotText` for a file that is not text. */
export function tradePnl(bytes: Uint8Array, options?: string): PnlReport {
  const { text, encoding } = decodeText(bytes);
  const request = parseRequest(options);
  return reportOf(readTrades(text, request.quote), request, encoding);
}

/** The report of trades already read, for a request already parsed. */
export function reportOf(read: ReadTrades, request: Request, encoding: Encoding = "utf-8"): PnlReport {
  const ledger = runLedger(read.trades, request.method);
  const unread = [...read.unread, ...ledger.unread].sort((a, b) => a.line - b.line);
  const left = new Set(ledger.unread.map((u) => u.line));
  const taken = read.trades.filter((t) => !left.has(t.line));

  const books = [...ledger.books.values()];
  const tradesPerQuote = new Map<string, number>();
  for (const book of books) tradesPerQuote.set(book.quote, (tradesPerQuote.get(book.quote) ?? 0) + book.buys + book.sells);
  const quote = reportingQuote(tradesPerQuote, request.quote, request.codes);
  const quoteOrder = (q: string): string => `${q === quote ? "0" : "1"}${q}`;
  books.sort((a, b) => (quoteOrder(a.quote) < quoteOrder(b.quote) ? -1 : quoteOrder(a.quote) > quoteOrder(b.quote) ? 1 : a.asset < b.asset ? -1 : a.asset > b.asset ? 1 : 0));

  const totals: QuoteTotals[] = [];
  for (const q of [...tradesPerQuote.keys()].sort((a, b) => (quoteOrder(a) < quoteOrder(b) ? -1 : 1))) {
    const own = books.filter((b) => b.quote === q);
    totals.push({
      quote: q,
      assets: own.length,
      trades: tradesPerQuote.get(q) as number,
      realizedPnl: format(sum(own.map((b) => b.realizedPnl))),
      fees: format(sum(own.map((b) => b.fees))),
      openCost: format(sum(own.map((b) => openPosition(b).cost))),
      unmatchedProceeds: format(sum(own.map((b) => b.unmatchedProceeds))),
    });
  }

  let firstTime: number | null = null;
  let lastTime: number | null = null;
  for (const { time } of taken) {
    if (time === null) continue;
    if (firstTime === null || time < firstTime) firstTime = time;
    if (lastTime === null || time > lastTime) lastTime = time;
  }
  const columns: Partial<Record<Field, string>> = {};
  for (const [name, column] of Object.entries(read.columns ?? {})) columns[name as Field] = column.header;

  const notes: string[] = [];
  if (encoding === "windows-1252") notes.push(NOTES.windows1252);
  if (read.columns === null) notes.push(NOTES.noHeader);
  else {
    if (read.sideFromSign) notes.push(NOTES.noSide);
    if (read.columns.time === undefined) notes.push(NOTES.noTime);
    if (read.dateOrderGuessed) notes.push(NOTES.dayFirst);
  }
  if (request.methodsConflict) notes.push(NOTES.methods);
  if (request.quote !== null && !tradesPerQuote.has(request.quote) && taken.length > 0) notes.push(NOTES.quoteMissing(request.quote));
  if (tradesPerQuote.size > 1) notes.push(NOTES.severalQuotes);
  if (read.feeAssetAssumed > 0) notes.push(NOTES.feeInQuote);
  if (read.quoteFromRequest > 0) notes.push(NOTES.quoteFromRequest);
  if (ledger.otherFees.size > 0) notes.push(NOTES.otherFees);
  if (ledger.unmatchedSells > 0) notes.push(NOTES.unmatched);
  if (ledger.rounded) notes.push(NOTES.rounded);
  if (unread.length > MAX_UNREAD_LISTED) notes.push(NOTES.unreadCut);

  return {
    v: 1,
    method: request.method,
    quote,
    trades: ledger.trades,
    firstTrade: firstTime === null ? null : isoTime(firstTime),
    lastTrade: lastTime === null ? null : isoTime(lastTime),
    totals,
    assets: books.map(assetReport),
    feesNotConverted: [...ledger.otherFees.values()]
      .filter((f) => !isZero(f.amount))
      .sort((a, b) => (a.asset < b.asset ? -1 : 1))
      .map((f) => ({ asset: f.asset, amount: format(f.amount), trades: f.trades })),
    rows: { total: read.rows, read: ledger.trades, unread: unread.length },
    unread: unread.slice(0, MAX_UNREAD_LISTED),
    columns,
    rounded: ledger.rounded,
    notes,
  };
}
