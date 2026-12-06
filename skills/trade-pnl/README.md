# The sealed skill `trade-pnl`

Realized profit and loss from a trade history: one CSV file in (an exchange export), one JSON
report out, per pair: the trades, the quantities bought and sold, the realized profit and loss
after fees, the fees, the position still held at its cost, and the totals per quote currency;
plus the rows it could not read, with the reason. **Your trading history stays sealed**: the file
goes into a machine with no network, and only the report comes back, to you.

Made from the sealed skill template (`skills/_template`), generic driver, no dependency beyond
Node. This page is for the people who review the package, never for the user's agent (it reads
only the manifest's summary, filtered, in the `SKILL.md` we generate). The path, the rules and
what the creator earns: [`docs/creators.md`](../../docs/creators.md).

| | |
|---|---|
| Summary | Realized profit and loss per asset from a CSV trade history, by FIFO, LIFO or average cost. |
| Price | 0.03 USDC per call (85 % to the creator, the team's account, as `video-cut`) |
| Inputs | `trades` (the agent's `file_1`): one text file (`text/*`: a `.csv`, `.tsv` or `.txt` export as it is), 5 MB at most; `options` (`text_1`): a text of 500 characters at most |
| Output | `report` (`output_1`): `report.json`, 4 MiB at most |

## The inputs

**`trades`: the trade history**, the exchange's export taken as it is: a `.csv`, `.tsv` or `.txt`
file (the manifest accepts the whole text family, `text/*`; nothing to rename or convert). The
worker reads its text whatever its name or media type:

- **The text**: UTF-8 (with or without a byte order mark), UTF-16 with its byte order mark,
  otherwise Windows-1252. A file with NUL bytes (a spreadsheet, an archive) is refused: exit 2,
  not charged.
- **The delimiter**: comma, semicolon, tab or bar, the one the first lines use most outside
  quotes. Quoted fields (RFC 4180) may hold delimiters, `""` and line breaks.
- **The header**: the first of the first 20 non-blank lines that names a quantity, a price, and a
  pair or a base asset (title lines before it are skipped). Columns are found by name, after
  lower-casing and removing accents and punctuation (`src/columns.ts` has the full list):

  | Field | Some of the names it answers to |
  |---|---|
  | time | `Date(UTC)`, `Timestamp`, `Time`, `Created at`, `Date` (+ a `Time` column) |
  | pair | `Pair`, `Symbol`, `Market`, `Product`, `Instrument` (`BTC/USDT`, `BTC-USD`, `BTCUSDT`, `XXBTZUSD`) |
  | base, quote | `Base`, `Asset`, `Coin`, `Size Unit`; `Quote`, `Price Currency`, `Spot Price Currency` |
  | side | `Side`, `Type`, `Direction`, `Transaction Type` (buy, sell, `Market Buy`, `b`, `s`, `Achat`…) |
  | quantity | `Quantity`, `Qty`, `Executed`, `Filled`, `Size`, `Vol`, `Amount` (the most specific wins) |
  | price | `Price`, `Avg Price`, `Fill Price`, `Spot Price at Transaction`, `Rate`, `Prix` |
  | fee, fee asset | `Fee`, `Commission`, `Fees and/or Spread`; `Fee Asset`, `Fee Coin`, `Fee Currency` |

  Coinbase, Binance (old and new exports), Kraken, Coinbase Advanced fills and French files are
  covered by the tests. A unit in brackets (`Price (USD)`, `Fee (BNB)`) is used when the rows
  do not give it.
- **Numbers**: `1,234.56`, `1.234,56`, `60 000,00`, `0,5` (decimal comma in a semicolon file),
  `$1,000.50`, `(12.5)`, `1e-8`, and a currency code glued to the number (`0.5BTC`, `15 USDT`),
  which gives the fee's asset when there is no fee asset column.
- **Times**: ISO-like dates with or without a zone (UTC by default), epoch seconds to
  nanoseconds, `05/01/2024 10:20` (day first or month first, decided for the whole file),
  `AM`/`PM`, month names. With a time column the trades are put in time order (equal times keep
  the file's order); without one, the file's order is used.
- **No side column**: a positive quantity is a buy, a negative one a sell.

**`options`: the method and the quote currency.** This first text input receives the person's
request as the agent words it, so any short text is valid and only these words are read:

- the method: `fifo` (the default), `lifo`, or `average` (`avg`, `wac`, `acb`, `pmp`, "weighted
  average", "first in first out", "last in first out"); the first one named wins;
- the quote currency to report in: the code right after "in" (`in USDT`, `in usdc`, `in HBAR`),
  else the first known quote currency of the text. Its totals and assets come first in the
  report; it is also tried first to split a glued pair, and gives the quote of rows that have
  none. Nothing is ever converted from one quote currency to another.

"Compute my realized PnL from trades.csv with LIFO, in EUR" gives LIFO and EUR; "Test input."
gives FIFO and the most traded quote currency first.

## The report

```json
{ "v": 1, "method": "fifo", "quote": "USDT", "trades": 3,
  "firstTrade": "2024-01-01T09:00:00.000Z", "lastTrade": "2024-02-01T12:00:00.000Z",
  "totals": [{ "quote": "USDT", "assets": 1, "trades": 3, "realizedPnl": "21901.991991991991991992",
               "fees": "110", "openCost": "11991.991991991991991992", "unmatchedProceeds": "0" }],
  "assets": [{ "asset": "BTC", "quote": "USDT", "trades": 3, "buys": 2, "sells": 1,
               "bought": "1.5", "sold": "1.2", "buyValue": "50000", "sellValue": "60000",
               "realizedPnl": "21901.991991991991991992", "fees": "110",
               "open": { "quantity": "0.2995", "cost": "11991.991991991991991992", "averageCost": "40040.04004004004004004" },
               "unmatched": { "quantity": "0", "proceeds": "0" } }],
  "feesNotConverted": [],
  "rows": { "total": 4, "read": 3, "unread": 1 },
  "unread": [{ "line": 5, "reason": "side is neither buy nor sell" }],
  "columns": { "time": "Date(UTC)", "side": "Side", "price": "Price", "fee": "Fee", "quantity": "Executed", "pair": "Pair" },
  "rounded": true,
  "notes": ["Some shares of a lot or of proceeds were rounded to 18 decimals, half to even; …"] }
```

That is a Binance export, newest first, with the request "Realized PnL of trades.csv, FIFO, in
USDT": buy 1 BTC at 30 000 with a 30 USDT fee, buy 0.5 BTC at 40 000 with a 0.0005 BTC fee, sell
1.2 BTC at 50 000 with a 60 USDT fee, and a deposit row (not a trade).

- Every amount is a decimal text, **exact**: BigInt integers, never binary floats. Amounts are in
  the pair's quote currency, quantities in its base asset.
- `realizedPnl` is after fees: proceeds (quantity × price, less a sell's fee) minus the cost of
  the lots sold (quantity × price, plus a buy's fee). `fees` adds every fee of the pair in its
  quote currency; a fee paid in the base asset is valued at the trade's price, and it leaves the
  position (a buy receives less, a sell gives more).
- `open` is what is still held, at its cost; `averageCost` = cost ÷ quantity.
- `unmatched`: the part of a sell with no earlier buy in the file (bought before the export
  starts): its cost is unknown, so it is out of `realizedPnl`, with its share of the proceeds.
- `feesNotConverted`: fees paid in a third asset (BNB for a BTC/USDT trade), out of the PnL.
- `unread`: the first 100 rows not read, each with its line and a fixed reason (never the row's
  content); `rows.unread` counts them all.
- `rounded`: a part of a lot (cost × part ÷ lot quantity), a part of the proceeds, or the
  average cost of a sale is rounded half to even at 18 decimals; what is left keeps the exact
  rest, so the totals lose nothing (a test checks, for each method, that the costs bought equal
  the costs sold plus the open cost to the last unit). `averageCost` is rounded the same way.
- `notes`: fixed sentences for what the reader should know (no side or time column, dates read
  day first, several quote currencies, a requested currency absent from the file…).

A file with no trade header (the verifier's own test input is a short Markdown text) gives a
report with no trade and one note, with exit 0: the verifier's run must pass.

## Limits

- **Spot trades only.** Deposits, withdrawals, transfers, conversions, staking or futures rows
  are listed as not read; a perpetual pair (`BTC-USD-PERP`) cannot be split.
- **One book per pair**, in its own quote currency: a trade of ETH for BTC is not counted as a
  sale of BTC, and nothing is converted (one total per quote currency).
- **No tax rules**: no wash sales, no 30-day matching, no jurisdiction; the method is the
  person's choice. This is arithmetic on their file, not advice.
- Dates written `xx/xx/yyyy` are read the same way for the whole file (day first when nothing
  tells); a time without a zone is UTC. Glued pairs need a known quote currency (or the requested
  one); asset names are letters, digits, `.`, `_` and `-`, 20 characters at most.
- Size: 5 MB of input. Measured in the pinned Node 24 image with the machine's limits (256 MB,
  half a CPU, no network): about 146,000 trades over 500 pairs in 3.2 s, 140 MB at the peak
  (FIFO; 2.6 s and 130 MB with the average method). A report over 4 MiB fails (exit 1, not charged).

## How it runs

In the skill machine the worker has **no network** (`network_mode: none`), reads `/in`
(read-only) and writes `/out`, as user 10001, 30 s at most per call (`machine/gate.json`). The
gate writes the caller's file in `/in` under its own name, with the extension of its media type
(`trades-1.csv`, `trades-1.tsv`, `trades-1.txt`), and `/in/job.json`:

```json
{ "trades": ["trades-1.csv"], "options": "Realized PnL of trades.csv, FIFO, in USDT" }
```

Exit 0 done; 2 refused (no file, two files, a link, over 5 MB, not text, options over 500
characters: not charged); 1 failed. Its own output is one line (`report.json written: 3 trades`),
never the file's content.

| File | What it is |
|---|---|
| `src/cli.ts`, `src/job.ts` | the command, and its reads of `/in` and write to `/out` (from the template) |
| `src/pnl.ts` | the entry point (`tradePnl`) and the report |
| `src/ledger.ts` | the books: lots, the three methods, fees, unmatched sells |
| `src/trades.ts`, `src/columns.ts`, `src/csv.ts`, `src/values.ts`, `src/times.ts` | the file: text, records, header, fields, times |
| `src/request.ts` | the text input: method and quote currency |
| `src/decimal.ts` | exact decimals on BigInt |
| `test/pnl.test.ts`, `test/parsing.test.ts`, `test/worker.test.ts` | the logic on realistic exports, the readers, the command on real folders |
| `test/checks.ts`, `test/names.ts`, `test/package.test.ts` | the template's checks (verifier, `skill_add`, machine), kept as they are |

## Commands

```sh
pnpm --filter @am/skill-trade-pnl test          # offline: the logic and the checks of the verifier, skill_add and the machine
node services/verifier/src/cli.ts skills/trade-pnl --dry-run --out /tmp/verify-reports   # with Docker: prints verified
```

Only `package.json` and `src/` reach the worker image (`.dockerignore`, and the `COPY` lines of
the `Dockerfile`, always under `/app`).
