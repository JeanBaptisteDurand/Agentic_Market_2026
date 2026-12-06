/**
 * The books: one per pair (base asset and quote currency), each a list of lots bought and not yet
 * sold. Amounts are never converted between quote currencies.
 *
 * - **A buy** adds a lot: its quantity, and its cost (quantity × price, plus a fee paid in the
 *   quote currency). A fee paid in the base asset leaves the lot instead (you receive less).
 * - **A sell** takes its quantity from the lots: the oldest first (`fifo`), the newest first
 *   (`lifo`), or from the one averaged lot (`average`, where every buy joins the same lot). Its
 *   proceeds are quantity × price, less a fee paid in the quote currency; a fee paid in the base
 *   asset is taken from the lots too (you give more). Realized profit and loss = proceeds − the
 *   cost of what was taken.
 * - **A part of a lot** costs its share (lot cost × part / lot quantity), rounded half to even at
 *   18 decimals; the lot keeps the exact rest, so no cost is ever lost or counted twice. A lot
 *   taken whole costs exactly its cost.
 * - **A sell without enough lots** (bought before the file starts, or a missing row): the part
 *   with no lot has no known cost, so it stays out of the realized profit and loss, under
 *   `unmatched` (its quantity and its share of the proceeds).
 * - **A fee in another asset** (BNB for a BTC/USDT trade) has no price here: it is counted apart,
 *   per asset, and stays out of the profit and loss.
 */
import { add, compare, divide, isZero, mul, sign, sub, ZERO, type Decimal } from "./decimal.ts";
import type { Method } from "./request.ts";
import type { Trade, UnreadRow } from "./trades.ts";

type Lot = { quantity: Decimal; cost: Decimal };

export type Book = {
  asset: string;
  quote: string;
  buys: number;
  sells: number;
  /** Base quantities bought and sold, as written in the file (before any fee in the base asset). */
  bought: Decimal;
  sold: Decimal;
  /** Quantity × price of the buys and of the sells. */
  buyValue: Decimal;
  sellValue: Decimal;
  realizedPnl: Decimal;
  /** Every fee of the pair in its quote currency (a fee in the base asset at the trade's price). */
  fees: Decimal;
  unmatchedQuantity: Decimal;
  unmatchedProceeds: Decimal;
  /** The lots still held: `lots[head]` onwards. */
  lots: Lot[];
  head: number;
};

export type OtherFee = { asset: string; amount: Decimal; trades: number };

export type Ledger = {
  method: Method;
  books: Map<string, Book>;
  otherFees: Map<string, OtherFee>;
  /** Trades the books took. */
  trades: number;
  /** Trades whose fee could not be applied (a fee in the base asset as large as the quantity). */
  unread: UnreadRow[];
  /** True when a share of a lot or of proceeds was rounded. */
  rounded: boolean;
  /** Sells that had no lot, or not enough, for all their quantity. */
  unmatchedSells: number;
};

export const FEE_TOO_LARGE = "the fee in the base asset is not less than the quantity";

function bookOf(ledger: Ledger, trade: Trade): Book {
  const key = `${trade.base}/${trade.quote}`;
  let book = ledger.books.get(key);
  if (book === undefined) {
    book = { asset: trade.base, quote: trade.quote, buys: 0, sells: 0, bought: ZERO, sold: ZERO, buyValue: ZERO, sellValue: ZERO, realizedPnl: ZERO, fees: ZERO, unmatchedQuantity: ZERO, unmatchedProceeds: ZERO, lots: [], head: 0 };
    ledger.books.set(key, book);
  }
  return book;
}

/** Takes `wanted` from the lots of a book: the quantity found (at most `wanted`) and its cost. */
function take(ledger: Ledger, book: Book, wanted: Decimal): { matched: Decimal; cost: Decimal } {
  let remaining = wanted;
  let cost = ZERO;
  while (sign(remaining) > 0 && book.head < book.lots.length) {
    const index = ledger.method === "lifo" ? book.lots.length - 1 : book.head;
    const lot = book.lots[index] as Lot;
    if (compare(lot.quantity, remaining) <= 0) {
      cost = add(cost, lot.cost);
      remaining = sub(remaining, lot.quantity);
      if (ledger.method === "lifo") book.lots.pop();
      else book.head += 1;
      continue;
    }
    const part = divide(mul(lot.cost, remaining), lot.quantity);
    if (!part.exact) ledger.rounded = true;
    cost = add(cost, part.value);
    lot.cost = sub(lot.cost, part.value);
    lot.quantity = sub(lot.quantity, remaining);
    remaining = ZERO;
  }
  // forget the lots already sold, now and then
  if (book.head > 1024 && book.head * 2 > book.lots.length) {
    book.lots = book.lots.slice(book.head);
    book.head = 0;
  }
  return { matched: sub(wanted, remaining), cost };
}

function addLot(ledger: Ledger, book: Book, lot: Lot): void {
  const current = book.lots[book.head];
  if (ledger.method === "average" && current !== undefined) {
    current.quantity = add(current.quantity, lot.quantity);
    current.cost = add(current.cost, lot.cost);
    return;
  }
  book.lots.push(lot);
}

/** Applies one trade; returns the reason when its fee cannot be applied (the trade is then left out). */
export function applyTrade(ledger: Ledger, trade: Trade): UnreadRow | null {
  const value = mul(trade.quantity, trade.price);
  const feeIn = trade.feeAsset === null || trade.feeAsset === trade.quote ? "quote" : trade.feeAsset === trade.base ? "base" : "other";
  const fee = trade.fee;
  let quantity = trade.quantity;
  let amount = value;
  if (feeIn === "quote") amount = trade.side === "buy" ? add(value, fee) : sub(value, fee);
  else if (feeIn === "base") quantity = trade.side === "buy" ? sub(quantity, fee) : add(quantity, fee);
  if (sign(quantity) <= 0) return { line: trade.line, reason: FEE_TOO_LARGE };

  const book = bookOf(ledger, trade);
  ledger.trades += 1;
  if (feeIn === "quote") book.fees = add(book.fees, fee);
  else if (feeIn === "base") book.fees = add(book.fees, mul(fee, trade.price));
  else if (!isZero(fee)) {
    const asset = trade.feeAsset as string;
    const other = ledger.otherFees.get(asset) ?? { asset, amount: ZERO, trades: 0 };
    other.amount = add(other.amount, fee);
    other.trades += 1;
    ledger.otherFees.set(asset, other);
  }

  if (trade.side === "buy") {
    book.buys += 1;
    book.bought = add(book.bought, trade.quantity);
    book.buyValue = add(book.buyValue, value);
    addLot(ledger, book, { quantity, cost: amount });
    return null;
  }

  book.sells += 1;
  book.sold = add(book.sold, trade.quantity);
  book.sellValue = add(book.sellValue, value);
  const { matched, cost } = take(ledger, book, quantity);
  if (compare(matched, quantity) === 0) {
    book.realizedPnl = add(book.realizedPnl, sub(amount, cost));
    return null;
  }
  // a part of the sell had no lot: its share of the proceeds stays out of the realized PnL
  let matchedProceeds = ZERO;
  if (!isZero(matched)) {
    const share = divide(mul(amount, matched), quantity);
    if (!share.exact) ledger.rounded = true;
    matchedProceeds = share.value;
  }
  book.realizedPnl = add(book.realizedPnl, sub(matchedProceeds, cost));
  book.unmatchedQuantity = add(book.unmatchedQuantity, sub(quantity, matched));
  book.unmatchedProceeds = add(book.unmatchedProceeds, sub(amount, matchedProceeds));
  ledger.unmatchedSells += 1;
  return null;
}

/** The books of a list of trades, in the list's order. */
export function runLedger(trades: readonly Trade[], method: Method): Ledger {
  const ledger: Ledger = { method, books: new Map(), otherFees: new Map(), trades: 0, unread: [], rounded: false, unmatchedSells: 0 };
  for (const trade of trades) {
    const unread = applyTrade(ledger, trade);
    if (unread !== null) ledger.unread.push(unread);
  }
  return ledger;
}

/** What a book still holds: its quantity and its cost. */
export function openPosition(book: Book): { quantity: Decimal; cost: Decimal } {
  let quantity = ZERO;
  let cost = ZERO;
  for (let i = book.head; i < book.lots.length; i++) {
    const lot = book.lots[i] as Lot;
    quantity = add(quantity, lot.quantity);
    cost = add(cost, lot.cost);
  }
  return { quantity, cost };
}
