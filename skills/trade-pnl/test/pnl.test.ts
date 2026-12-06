/**
 * The books and the report, on hand-computed histories and on realistic exports (Binance,
 * Coinbase, Kraken, a French bank-style file), plus a property: whatever the method, no cost is
 * lost or counted twice.
 */
import { describe, expect, it } from "vitest";
import { add, decimal, format, mul, sub, ZERO, type Decimal } from "../src/decimal.ts";
import { FEE_TOO_LARGE, openPosition, runLedger } from "../src/ledger.ts";
import { MAX_UNREAD_LISTED, NOTES, tradePnl, type AssetReport, type PnlReport } from "../src/pnl.ts";
import type { Method } from "../src/request.ts";
import type { Trade } from "../src/trades.ts";

const utf8 = (text: string) => new TextEncoder().encode(text);
const report = (csv: string, options?: string): PnlReport => tradePnl(utf8(csv), options);
const asset = (r: PnlReport, name: string, quote?: string): AssetReport => {
  const found = r.assets.find((a) => a.asset === name && (quote === undefined || a.quote === quote));
  if (found === undefined) throw new Error(`no ${name}`);
  return found;
};

/** Buy 1 @ 100, buy 1 @ 200, sell 1.5 @ 300, buy 1 @ 400, sell 1 @ 500 (no fee). */
const LADDER = ["date,pair,side,quantity,price", "2024-01-01,BTC/USDT,buy,1,100", "2024-01-02,BTC/USDT,buy,1,200", "2024-01-03,BTC/USDT,sell,1.5,300", "2024-01-04,BTC/USDT,buy,1,400", "2024-01-05,BTC/USDT,sell,1,500"].join("\n");

describe("the three methods, by hand", () => {
  it("FIFO sells the oldest lots first", () => {
    // sell 1.5: lot 1 (100) + half of lot 2 (100) → 450 − 200 = 250; sell 1: 0.5 left of lot 2 (100) + half of lot 3 (200) → 500 − 300 = 200
    const r = report(LADDER, "fifo");
    expect(asset(r, "BTC")).toMatchObject({ realizedPnl: "450", open: { quantity: "0.5", cost: "200", averageCost: "400" }, bought: "3", sold: "2.5", buyValue: "700", sellValue: "950", trades: 5, buys: 3, sells: 2 });
    expect(r.rounded).toBe(false);
  });

  it("LIFO sells the newest lots first", () => {
    // sell 1.5: lot 2 (200) + half of lot 1 (50) → 450 − 250 = 200; sell 1: lot 3 (400) → 100
    const r = report(LADDER, "LIFO please");
    expect(r.method).toBe("lifo");
    expect(asset(r, "BTC")).toMatchObject({ realizedPnl: "300", open: { quantity: "0.5", cost: "50", averageCost: "100" } });
  });

  it("the average method sells at the average cost, rounding the share and keeping the exact rest", () => {
    // sell 1.5 of 2 costing 300: 225 → 225; then 1.5 costing 475, sell 1: 316.666…667 (rounded) → 183.333…333
    const r = report(LADDER, "average cost");
    expect(r.method).toBe("average");
    expect(asset(r, "BTC")).toMatchObject({ realizedPnl: "408.333333333333333333", open: { quantity: "0.5", cost: "158.333333333333333333" } });
    expect(r.rounded).toBe(true);
    expect(r.notes).toContain(NOTES.rounded);
    // nothing lost: the costs released (950 − 408.33…) and the open cost add up to the 700 bought
    expect(format(add(sub(decimal("950"), decimal("408.333333333333333333")), decimal("158.333333333333333333")))).toBe("700");
  });
});

describe("fees", () => {
  it("a fee in the quote currency joins a buy's cost and leaves a sell's proceeds", () => {
    const r = report(["date,pair,side,quantity,price,fee,fee asset", "2024-01-01,ETH/USDC,buy,2,1000,4,USDC", "2024-01-02,ETH/USDC,sell,1,1500,3,usdc"].join("\n"));
    // cost 2004, half sold: 1002; proceeds 1497 → 495
    expect(asset(r, "ETH")).toMatchObject({ realizedPnl: "495", fees: "7", open: { quantity: "1", cost: "1002" } });
  });

  it("a fee in the base asset leaves the lot on a buy and is taken from the lots on a sell, valued at the trade's price in fees", () => {
    const r = report(["date,pair,side,quantity,price,fee,fee asset", "2024-01-01,ETH/USDC,buy,2,1000,0.01,ETH", "2024-01-02,ETH/USDC,sell,1,1500,0.01,ETH"].join("\n"));
    // lot 1.99 for 2000; the sell takes 1.01: 2000 × 1.01 / 1.99 = 1015.075376884422110553 (rounded); proceeds 1500
    expect(asset(r, "ETH")).toMatchObject({ realizedPnl: "484.924623115577889447", fees: "25", open: { quantity: "0.98", cost: "984.924623115577889447" }, bought: "2", sold: "1" });
  });

  it("a fee in another asset is listed apart and left out of the profit and loss", () => {
    const r = report(["date,pair,side,quantity,price,fee,fee coin", "2024-01-01,BTCUSDT,buy,1,100,0.01,BNB", "2024-01-02,BTCUSDT,sell,1,150,0.02,BNB", "2024-01-03,ETHUSDT,buy,1,10,0.005,BNB"].join("\n"));
    expect(asset(r, "BTC")).toMatchObject({ realizedPnl: "50", fees: "0" });
    expect(r.feesNotConverted).toEqual([{ asset: "BNB", amount: "0.035", trades: 3 }]);
    expect(r.notes).toContain(NOTES.otherFees);
  });

  it("a fee without an asset is taken in the quote currency (and said so); a glued unit names it", () => {
    const plain = report(["date,pair,side,quantity,price,fee", "2024-01-01,BTC/EUR,buy,1,100,1", "2024-01-02,BTC/EUR,sell,1,110,1"].join("\n"));
    expect(asset(plain, "BTC")).toMatchObject({ realizedPnl: "8", fees: "2" });
    expect(plain.notes).toContain(NOTES.feeInQuote);
    const glued = report(["date,pair,side,quantity,price,fee", "2024-01-01,BTC/EUR,buy,1,100,0.01BTC"].join("\n"));
    expect(asset(glued, "BTC")).toMatchObject({ fees: "1", open: { quantity: "0.99", cost: "100" } });
    expect(glued.notes).not.toContain(NOTES.feeInQuote);
  });

  it("a negative fee (a rebate) lowers the cost", () => {
    const r = report(["date,pair,side,quantity,price,fee", "2024-01-01,BTC/EUR,buy,1,100,-0.5"].join("\n"));
    expect(asset(r, "BTC")).toMatchObject({ fees: "-0.5", open: { cost: "99.5" } });
  });

  it("leaves out a buy whose fee in the base asset is the whole quantity", () => {
    const r = report(["date,pair,side,quantity,price,fee,fee asset", "2024-01-01,BTC/EUR,buy,1,100,1,BTC", "2024-01-02,BTC/EUR,buy,2,100,0,BTC"].join("\n"));
    expect(r.unread).toEqual([{ line: 2, reason: FEE_TOO_LARGE }]);
    expect(r.rows).toEqual({ total: 2, read: 1, unread: 1 });
    expect(asset(r, "BTC")).toMatchObject({ trades: 1, open: { quantity: "2" } });
  });
});

describe("sells without enough lots", () => {
  it("keeps the part with no lot out of the realized PnL, under unmatched", () => {
    const r = report(["date,pair,side,quantity,price,fee", "2024-01-01,SOL/USDT,buy,0.5,80,0", "2024-01-02,SOL/USDT,sell,2,100,2"].join("\n"));
    // proceeds 198, a quarter matched: 49.5 − 40 = 9.5; unmatched 1.5 for 148.5
    expect(asset(r, "SOL")).toMatchObject({ realizedPnl: "9.5", unmatched: { quantity: "1.5", proceeds: "148.5" }, open: { quantity: "0", cost: "0", averageCost: null } });
    expect(r.totals[0]).toMatchObject({ quote: "USDT", unmatchedProceeds: "148.5" });
    expect(r.notes).toContain(NOTES.unmatched);
  });

  it("a sell with no lot at all realizes nothing", () => {
    const r = report(["date,pair,side,quantity,price", "2024-01-02,SOL/USDT,sell,2,100"].join("\n"));
    expect(asset(r, "SOL")).toMatchObject({ realizedPnl: "0", unmatched: { quantity: "2", proceeds: "200" } });
  });
});

describe("realistic exports", () => {
  it("a Binance trade history, newest first, with glued units and fees in three assets", () => {
    const csv = [
      "Date(UTC),Pair,Side,Price,Executed,Amount,Fee",
      "2024-03-02 08:15:00,ETHUSDT,SELL,3400.00,0.5000ETH,1700.00USDT,1.70USDT",
      "2024-02-01 12:00:00,BTCUSDT,SELL,50000.00,1.20000000BTC,60000.00USDT,60.00USDT",
      "2024-01-20 18:30:00,ETHUSDT,BUY,2500.00,1.0000ETH,2500.00USDT,0.00075000BNB",
      "2024-01-03 10:00:00,BTCUSDT,BUY,40000.00,0.50000000BTC,20000.00USDT,0.00050000BTC",
      "2024-01-01 09:00:00,BTCUSDT,BUY,30000.00,1.00000000BTC,30000.00USDT,30.00USDT",
    ].join("\r\n");
    const r = report(csv, "Compute my realized profit and loss from binance.txt, FIFO, in USDT");
    expect(r).toMatchObject({ method: "fifo", quote: "USDT", trades: 5, firstTrade: "2024-01-01T09:00:00.000Z", lastTrade: "2024-03-02T08:15:00.000Z", rows: { total: 5, read: 5, unread: 0 } });
    expect(asset(r, "BTC")).toMatchObject({ realizedPnl: "21901.991991991991991992", fees: "110", open: { quantity: "0.2995", cost: "11991.991991991991991992" } });
    // ETH: 1 bought for 2500 (fee in BNB), half sold for 1700 − 1.70
    expect(asset(r, "ETH")).toMatchObject({ realizedPnl: "448.3", fees: "1.7", open: { quantity: "0.5", cost: "1250" } });
    expect(r.totals).toEqual([{ quote: "USDT", assets: 2, trades: 5, realizedPnl: "22350.291991991991991992", fees: "111.7", openCost: "13241.991991991991991992", unmatchedProceeds: "0" }]);
    expect(r.feesNotConverted).toEqual([{ asset: "BNB", amount: "0.00075", trades: 1 }]);
  });

  it("the newer Binance export: Type for the side, Amount for the quantity, a Fee Coin column", () => {
    const csv = ["Date(UTC),Pair,Type,Price,Amount,Total,Fee,Fee Coin", "2024-01-01 09:00:00,SOLUSDT,BUY,100,10,1000,0.01,SOL", "2024-01-02 09:00:00,SOLUSDT,SELL,120,5,600,0.6,USDT"].join("\n");
    const r = report(csv);
    expect(r.columns).toMatchObject({ side: "Type", quantity: "Amount", feeAsset: "Fee Coin" });
    // lot 9.99 for 1000; 5 sold: 1000 × 5 / 9.99 = 500.500500500500500501 (rounded); proceeds 599.4
    expect(asset(r, "SOL")).toMatchObject({ realizedPnl: "98.899499499499499499", fees: "1.6", open: { quantity: "4.99", cost: "499.499499499499499499" } });
  });

  it("Coinbase Advanced fills: product, size, size unit, and one unit column for price, fee and total", () => {
    const csv = ["portfolio,trade id,product,side,created at,size,size unit,price,fee,total,price/fee/total unit", "default,1001,ETH-USD,BUY,2024-01-05T10:00:00.123Z,0.5,ETH,2200.00,1.10,-1101.10,USD", "default,1002,ETH-USD,SELL,2024-02-05T10:00:00.456Z,0.2,ETH,2600.00,0.52,519.48,USD"].join("\n");
    const r = report(csv);
    expect(r.columns).toMatchObject({ pair: "product", time: "created at", quantity: "size", base: "size unit", quote: "price/fee/total unit" });
    expect(asset(r, "ETH", "USD")).toMatchObject({ realizedPnl: "79.04", fees: "1.62", open: { quantity: "0.3", cost: "660.66" } });
    expect(r.notes).toContain(NOTES.feeInQuote);
  });

  it("a Coinbase transaction report: lines before the header, transfers listed as not read", () => {
    const csv = [
      "You can use this transaction report to inform your likely tax obligations.",
      "",
      "Transactions",
      "User,someone,an id",
      "",
      "Timestamp,Transaction Type,Asset,Quantity Transacted,Spot Price Currency,Spot Price at Transaction,Subtotal,Total (inclusive of fees and/or spread),Fees and/or Spread,Notes",
      "2024-01-05T10:00:00Z,Buy,BTC,0.01,USD,$42000.00,$420.00,$424.99,$4.99,Bought 0.01 BTC for $424.99 USD",
      "2024-02-10T15:30:00Z,Send,BTC,0.002,USD,$47000.00,,,,Sent 0.002 BTC",
      "2024-03-01T08:00:00Z,Sell,BTC,0.005,USD,$61000.00,$305.00,$300.50,$4.50,Sold 0.005 BTC for $300.50 USD",
    ].join("\n");
    const r = report(csv);
    expect(r.columns).toMatchObject({ time: "Timestamp", side: "Transaction Type", base: "Asset", quote: "Spot Price Currency", price: "Spot Price at Transaction", quantity: "Quantity Transacted", fee: "Fees and/or Spread" });
    // cost 424.99, half sold: 212.495; proceeds 300.50
    expect(asset(r, "BTC", "USD")).toMatchObject({ realizedPnl: "88.005", fees: "9.49", open: { quantity: "0.005", cost: "212.495" } });
    expect(r.unread).toEqual([{ line: 8, reason: "side is neither buy nor sell" }]);
    expect(r.rows).toEqual({ total: 3, read: 2, unread: 1 });
  });

  it("a Kraken trades export: quoted fields, XXBTZUSD names, fees in the quote currency", () => {
    const csv = [
      '"txid","ordertxid","pair","time","type","ordertype","price","cost","fee","vol","margin","misc","ledgers"',
      '"T1","O1","XXBTZUSD","2024-01-02 10:00:00.1234","buy","limit","40000.0","4000.00000","6.40000","0.10000000","0.00000","",""',
      '"T2","O2","XETHZUSD","2024-01-03 11:00:00.5","buy","market","2500.00","2500.00000","4.00000","1.00000000","0.00000","",""',
      '"T3","O3","XXBTZUSD","2024-03-02 10:00:00","sell","limit","60000.0","3000.00000","4.80000","0.05000000","0.00000","",""',
    ].join("\n");
    const r = report(csv, "in USD");
    expect(asset(r, "XBT", "USD")).toMatchObject({ realizedPnl: "992", fees: "11.2", open: { quantity: "0.05", cost: "2003.2" } });
    expect(asset(r, "ETH", "USD")).toMatchObject({ realizedPnl: "0", open: { quantity: "1", cost: "2504" } });
    expect(r.columns).toMatchObject({ side: "type", quantity: "vol" });
  });

  it("a French file: semicolons, decimal commas, grouped thousands, dates day first, newest first", () => {
    const csv = ["Date;Paire;Sens;Quantité;Prix;Frais;Devise frais", "15/03/2024 14:00;BTC/EUR;Vente;0,25;60 000,00;15,00;EUR", "02/01/2024 09:30;BTC/EUR;Achat;0,5;40 000,00;20,00;EUR"].join("\n");
    const r = report(csv, "en EUR, méthode PMP");
    expect(r).toMatchObject({ method: "average", quote: "EUR", firstTrade: "2024-01-02T09:30:00.000Z", lastTrade: "2024-03-15T14:00:00.000Z" });
    expect(asset(r, "BTC")).toMatchObject({ realizedPnl: "4975", fees: "35", open: { quantity: "0.25", cost: "10010" } });
    expect(r.notes).not.toContain(NOTES.dayFirst);
  });

  it("a file with no side and no time column: signed quantities, the file's order", () => {
    const r = report(["asset,quote,amount,price", "ETH,USDC,2,1000", "ETH,USDC,-1,1500"].join("\n"));
    expect(asset(r, "ETH")).toMatchObject({ buys: 1, sells: 1, realizedPnl: "500" });
    expect(r.notes).toEqual(expect.arrayContaining([NOTES.noSide, NOTES.noTime]));
    expect(r.firstTrade).toBeNull();
  });

  it("a tab-separated file with a date and a time column, and UTF-16 with its byte order mark", () => {
    const text = ["Date\tTime\tSymbol\tSide\tQty\tPrice", "2024-01-02\t09:00:00\tHBAR/USDC\tbuy\t1000\t0.07", "2024-01-02\t08:00:00\tHBAR/USDC\tbuy\t1000\t0.06", "2024-01-03\t10:00:00\tHBAR/USDC\tsell\t1500\t0.09"].join("\n");
    const bytes = new Uint8Array([0xff, 0xfe, ...Buffer.from(text, "utf16le")]);
    const r = tradePnl(bytes, "fifo");
    // 08:00 lot first: 1000 × 0.06 + 500 × 0.07 = 95; proceeds 135
    expect(asset(r, "HBAR")).toMatchObject({ realizedPnl: "40", open: { quantity: "500", cost: "35" } });
    expect(r.columns).toMatchObject({ time: "Date", clock: "Time" });
  });
});

describe("rows that cannot be read", () => {
  it("lists each with its line and a fixed reason, never its content", () => {
    const csv = [
      "date,pair,side,quantity,price,fee",
      "2024-01-01,BTC/USDT,buy,1,100,0",
      "2024-01-02,BTC/USDT,deposit,1,100,0",
      "2024-01-03,BTC/USDT,buy,,100,0",
      "2024-01-04,BTC/USDT,buy,one,100,0",
      "2024-01-05,BTC/USDT,buy,0,100,0",
      "2024-01-06,BTC/USDT,buy,1,,0",
      "2024-01-07,BTC/USDT,buy,1,-5,0",
      "2024-01-08,BTC-USD-PERP,buy,1,100,0",
      "2024-01-09,BTC/BTC,buy,1,100,0",
      "2024-01-10,BTC/USDT,buy,1,100,lots",
      "someday,BTC/USDT,buy,1,100,0",
      ",BTC/USDT,buy,1,100,0",
      "date,pair,side,quantity,price,fee",
      ",,,,,",
      "2024-01-11,BTC/USDT,sell,1,150,0",
    ].join("\n");
    const r = report(csv);
    expect(r.unread).toEqual([
      { line: 3, reason: "side is neither buy nor sell" },
      { line: 4, reason: "quantity is empty" },
      { line: 5, reason: "quantity is not a number" },
      { line: 6, reason: "quantity is zero" },
      { line: 7, reason: "price is empty" },
      { line: 8, reason: "price is negative" },
      { line: 9, reason: "pair: cannot tell the base asset from the quote currency" },
      { line: 10, reason: "the base asset and the quote currency are the same" },
      { line: 11, reason: "fee is not a number" },
      { line: 12, reason: "time is not a date" },
      { line: 13, reason: "time is empty" },
      { line: 14, reason: "a repeated header row" },
    ]);
    expect(r.rows).toEqual({ total: 14, read: 2, unread: 12 });
    expect(asset(r, "BTC")).toMatchObject({ realizedPnl: "50" });
    expect(JSON.stringify(r.unread)).not.toMatch(/deposit|one|lots|someday|PERP/);
  });

  it("counts every unread row but lists the first hundred", () => {
    const rows = Array.from({ length: 150 }, (_, i) => `2024-01-01,BTC/USDT,transfer,${i + 1},100`);
    const r = report(["date,pair,side,quantity,price", ...rows].join("\n"));
    expect(r.rows.unread).toBe(150);
    expect(r.unread).toHaveLength(MAX_UNREAD_LISTED);
    expect(r.notes).toContain(NOTES.unreadCut);
  });

  it("without a pair column, takes the quote currency from the request (and says so)", () => {
    const r = report(["date,coin,side,quantity,price", "2024-01-01,BTC,buy,1,100"].join("\n"), "in EUR");
    expect(asset(r, "BTC", "EUR")).toMatchObject({ trades: 1 });
    expect(r.notes).toContain(NOTES.quoteFromRequest);
    const none = report(["date,coin,side,quantity,price", "2024-01-01,BTC,buy,1,100"].join("\n"));
    expect(none.unread).toEqual([{ line: 2, reason: "no quote currency" }]);
    const hinted = report(["date,coin,side,quantity,price (USD)", "2024-01-01,BTC,buy,1,100"].join("\n"));
    expect(asset(hinted, "BTC", "USD")).toMatchObject({ trades: 1 });
  });
});

describe("the quote currencies and the request", () => {
  const MIXED = ["date,pair,side,quantity,price", "2024-01-01,ETH/BTC,buy,1,0.05", "2024-01-02,BTC/USDT,buy,1,100", "2024-01-03,SOL/USDT,buy,1,10", "2024-01-04,ETH/BTC,sell,1,0.06"].join("\n");

  it("puts the requested quote currency first, never converting between them", () => {
    const r = report(MIXED, "in BTC");
    expect(r.quote).toBe("BTC");
    expect(r.totals.map((t) => t.quote)).toEqual(["BTC", "USDT"]);
    expect(r.assets.map((a) => `${a.asset}/${a.quote}`)).toEqual(["ETH/BTC", "BTC/USDT", "SOL/USDT"]);
    expect(r.totals[0]).toMatchObject({ realizedPnl: "0.01", trades: 2 });
    expect(r.notes).toContain(NOTES.severalQuotes);
  });

  it("without a request, puts the most traded first; a requested currency absent from the file is said", () => {
    expect(report(MIXED).quote).toBe("BTC");
    expect(report(MIXED.replace("2024-01-04,ETH/BTC,sell,1,0.06", "2024-01-04,SOL/USDT,sell,1,12")).quote).toBe("USDT");
    const r = report(MIXED, "in EUR");
    expect(r.quote).toBe("BTC");
    expect(r.notes).toContain(NOTES.quoteMissing("EUR"));
  });

  it("splits glued pairs with the requested quote currency first", () => {
    const r = report(["date,symbol,side,quantity,price", "2024-01-01,ABCXYZ,buy,1,2"].join("\n"), "in XYZ");
    expect(asset(r, "ABC", "XYZ")).toMatchObject({ trades: 1 });
    expect(report(["date,symbol,side,quantity,price", "2024-01-01,ABCXYZ,buy,1,2"].join("\n")).unread).toEqual([{ line: 2, reason: "pair: cannot tell the base asset from the quote currency" }]);
  });

  it("says when the request names two methods, and uses the first", () => {
    const r = report(LADDER, "lifo or fifo?");
    expect(r.method).toBe("lifo");
    expect(r.notes).toContain(NOTES.methods);
  });
});

describe("no cost is lost or counted twice, whatever the method", () => {
  /** A small deterministic generator (no randomness in the tests' results). */
  function generator(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      return state / 2 ** 32;
    };
  }

  function history(seed: number): Trade[] {
    const next = generator(seed);
    const trades: Trade[] = [];
    let held = 0;
    for (let line = 2; line < 400; line++) {
      const price = decimal((1 + Math.floor(next() * 100_000) / 100).toFixed(2));
      const fee = decimal((Math.floor(next() * 500) / 100).toFixed(2));
      if (held > 0 && next() < 0.45) {
        const units = 1 + Math.floor(next() * held);
        held -= units;
        trades.push({ line, time: line, base: "BTC", quote: "USDT", side: "sell", quantity: decimal((units / 1000).toFixed(3)), price, fee, feeAsset: null });
      } else {
        const units = 1 + Math.floor(next() * 3000);
        held += units;
        trades.push({ line, time: line, base: "BTC", quote: "USDT", side: "buy", quantity: decimal((units / 1000).toFixed(3)), price, fee, feeAsset: "USDT" });
      }
    }
    return trades;
  }

  for (const method of ["fifo", "lifo", "average"] as Method[]) {
    it(`${method}: the costs bought = the costs sold + the open cost, to the last unit`, () => {
      for (const seed of [1, 2, 3]) {
        const trades = history(seed);
        const ledger = runLedger(trades, method);
        const book = ledger.books.get("BTC/USDT");
        if (book === undefined) throw new Error("no book");
        let bought: Decimal = ZERO;
        let proceeds: Decimal = ZERO;
        for (const t of trades) {
          if (t.side === "buy") bought = add(bought, add(mul(t.quantity, t.price), t.fee));
          else proceeds = add(proceeds, sub(mul(t.quantity, t.price), t.fee));
        }
        const costSold = sub(proceeds, book.realizedPnl);
        expect(format(add(costSold, openPosition(book).cost))).toBe(format(bought));
        expect(ledger.unmatchedSells).toBe(0);
      }
    });
  }

  it("the three methods realize the same total once everything is sold", () => {
    const csv = ["date,pair,side,quantity,price,fee", "2024-01-01,BTC/USDT,buy,1,100,1", "2024-01-02,BTC/USDT,buy,2,130,1.3", "2024-01-03,BTC/USDT,sell,1.7,120,0.7", "2024-01-04,BTC/USDT,buy,0.3,90,0", "2024-01-05,BTC/USDT,sell,1.6,150,1"].join("\n");
    const totals = (["fifo", "lifo", "average"] as const).map((m) => asset(report(csv, m), "BTC").realizedPnl);
    // proceeds 203.3 + 239 = 442.3; costs 101 + 261.3 + 27 = 389.3
    expect(totals).toEqual(["53", "53", "53"]);
  });
});

describe("a large history", () => {
  it("reads about 5 MB (some 70,000 trades over 20 pairs) in a few seconds", () => {
    const pairs = Array.from({ length: 20 }, (_, i) => `C${String.fromCharCode(65 + i)}X/USDT`);
    const lines = ["Date(UTC),Pair,Side,Price,Executed,Amount,Fee,Fee Coin"];
    const start = Date.UTC(2024, 0, 1);
    let size = lines[0]?.length ?? 0;
    for (let i = 0; size < 5_000_000; i++) {
      const side = i % 3 === 2 ? "SELL" : "BUY";
      const line = `${new Date(start + i * 60_000).toISOString().replace("T", " ").slice(0, 19)},${pairs[i % 20]},${side},${(100 + (i % 977) / 10).toFixed(2)},${(0.5 + (i % 13) / 100).toFixed(4)},0,${(0.01 + (i % 7) / 1000).toFixed(4)},USDT`;
      lines.push(line);
      size += line.length + 1;
    }
    const began = performance.now();
    const r = report(lines.join("\n"), "fifo in USDT");
    const seconds = (performance.now() - began) / 1000;
    expect(r.rows.unread).toBe(0);
    expect(r.trades).toBe(lines.length - 1);
    expect(r.assets).toHaveLength(20);
    expect(seconds).toBeLessThan(15);
  }, 60_000);
});
