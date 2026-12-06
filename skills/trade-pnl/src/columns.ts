/**
 * The header row of a trade history and what each column holds, by header name with the common
 * aliases of exchange exports (`Date(UTC)`, `Pair`, `Side`, `Executed`, `Price`, `Fee`,
 * `Fee Coin`…). A header is compared after lower-casing, removing accents and turning every run
 * of other characters into one space (`Fee_Coin` → `fee coin`); a unit in brackets at its end
 * (`Price (USD)`) is also tried apart, and kept as a hint (the quote currency of the prices).
 */

export const FIELDS = ["time", "clock", "pair", "base", "quote", "side", "quantity", "price", "fee", "feeAsset"] as const;
export type Field = (typeof FIELDS)[number];

export type Column = { index: number; header: string; unit: string | null };
export type Columns = Partial<Record<Field, Column>>;

/** The names each field answers to, most specific first (a column serves one field only). */
export const ALIASES: Readonly<Record<Field, readonly string[]>> = {
  time: ["datetime", "date time", "timestamp", "date utc", "time utc", "utc time", "created at", "created time", "trade time", "execution time", "executed at", "filled at", "fill time", "filled time", "transaction time", "order time", "date", "trade date", "transaction date", "time", "heure"],
  /** The time of day, when the date has its own column (`Date`, `Time`). */
  clock: ["time", "heure"],
  side: ["side", "trade side", "order side", "buy sell", "direction", "type", "trade type", "transaction type", "action", "operation", "sens"],
  price: ["price", "execution price", "executed price", "exec price", "fill price", "filled price", "avg filled price", "trade price", "deal price", "avg price", "average price", "avg trading price", "unit price", "price per coin", "price per unit", "spot price at transaction", "rate", "prix", "cours"],
  fee: ["fee", "fees", "commission", "trading fee", "fee amount", "fee paid", "transaction fee", "fees and or spread", "frais"],
  feeAsset: ["fee asset", "fee coin", "fee currency", "fee ccy", "fee token", "fee unit", "fee symbol", "commission asset", "commission currency", "frais devise", "devise frais"],
  quantity: ["quantity", "qty", "executed", "executed qty", "executed quantity", "exec qty", "filled", "filled qty", "filled quantity", "fill size", "fill qty", "trade qty", "trade quantity", "quantity transacted", "size", "base amount", "amount base", "volume", "vol", "amount", "quantite"],
  pair: ["pair", "symbol", "market", "product", "product id", "trading pair", "currency pair", "asset pair", "instrument", "instrument id", "ticker", "paire", "marche"],
  base: ["base", "base asset", "base currency", "base coin", "asset", "coin", "token", "size unit", "crypto", "actif"],
  quote: ["quote", "quote asset", "quote currency", "quote coin", "price currency", "spot price currency", "price fee total unit", "price unit", "counter currency", "devise"],
};

/** The order in which fields take their column (the rarer, more specific names first). */
const PICK_ORDER: readonly Field[] = ["time", "side", "price", "feeAsset", "fee", "quantity", "pair", "base", "quote"];
/** The time column names that hold a date only: a `Time` column next to it gives the time of day. */
const DATE_ONLY = new Set(["date", "trade date", "transaction date"]);

/** How many non-blank records may come before the header (a title, an account line…). */
export const HEADER_SEARCH = 20;

export function normalizeHeader(cell: string): string {
  return cell
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const BRACKETED_UNIT = /^(.*?)\s*[([]\s*([A-Za-z][A-Za-z0-9]{1,11})\s*[)\]]\s*$/;
const NOT_A_CURRENCY = new Set(["UTC", "GMT", "LOCAL", "BASE", "QUOTE"]);

type Cell = { full: string; bare: string | null; unit: string | null };

function cellOf(raw: string): Cell {
  const match = BRACKETED_UNIT.exec(raw.trim());
  if (match === null) return { full: normalizeHeader(raw), bare: null, unit: null };
  const unit = (match[2] as string).toUpperCase();
  return { full: normalizeHeader(raw), bare: normalizeHeader(match[1] as string), unit: NOT_A_CURRENCY.has(unit) ? null : unit };
}

/** The columns a header row names (an empty object when it names none). */
export function columnsOf(header: readonly string[]): Columns {
  const cells = header.map(cellOf);
  const taken = new Set<number>();
  const columns: Columns = {};
  for (const field of PICK_ORDER) {
    pick: for (const alias of ALIASES[field]) {
      for (const pass of ["full", "bare"] as const) {
        const index = cells.findIndex((cell, i) => !taken.has(i) && cell[pass] === alias);
        if (index === -1) continue;
        taken.add(index);
        const cell = cells[index] as Cell;
        columns[field] = { index, header: (header[index] as string).trim().slice(0, 64), unit: pass === "bare" ? cell.unit : null };
        break pick;
      }
    }
  }
  const time = columns.time;
  if (time !== undefined && DATE_ONLY.has(normalizeHeader(time.header))) {
    const index = cells.findIndex((cell, i) => !taken.has(i) && ALIASES.clock.includes(cell.full));
    if (index !== -1) columns.clock = { index, header: (header[index] as string).trim().slice(0, 64), unit: null };
  }
  return columns;
}

/** True when the columns are enough to read trades: a quantity, a price, and a pair or a base asset. */
export function isTradeHeader(columns: Columns): boolean {
  return columns.quantity !== undefined && columns.price !== undefined && (columns.pair !== undefined || columns.base !== undefined);
}
