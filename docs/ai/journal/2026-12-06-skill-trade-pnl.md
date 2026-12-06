# 2026-12-06, coding agent "skill-trade-pnl" (a sealed skill: realized profit and loss from a trade history)

- **Asked:** JB (6/12, 01:35): the market shows two skills only; add three small, useful,
  deterministic skills published by the team, verified by our verifier, built from the template
  with the generic driver (no gate change). Mine: `trade-pnl`, realized profit and loss from one CSV
  trade history (up to 5 MB, columns found by header name with the usual aliases), a short text
  with the method (`fifo` by default, `lifo`, `average`) and the quote currency to report in; out
  `report.json` per asset (trades, quantities bought and sold, realized PnL, fees, open position at
  cost, totals) and the rows not read with the reason; exact decimals; 0.03 USDC. The creators'
  guide: `docs/creators.md` (§ 3, § 5, § 6); the machine's contract: `docs/contracts/skill-machine.md`.
- **Branch:** `feat/skill-trade-pnl`, from `main` at `d910164`. Not pushed. Nothing deployed,
  published or signed; no transaction; no `.env` read.

## Files

- `skills/trade-pnl/` (from `node skills/_template/scripts/new-skill.ts trade-pnl`):
  - `manifest.json`: summary "Realized profit and loss per asset from a CSV trade history, by
    FIFO, LIFO or average cost." (91 characters, `checkSummary` clean); tool `realized_pnl`;
    inputs `trades` (files, `text/*`, 1 file, 5 242 880 bytes) and `options`
    (text, 500 characters); output `report` (`application/json`); `maxInputBytes` 5 242 880;
    price `0.03`; split 8500/1000/500; creator = `video-cut`'s (`0.0.11735545`,
    `0x1082686c956d559c41aadb03cc0032240dbe560f`); `image` left as the copy script wrote it.
  - `machine/gate.json`: output `report` in `report.json`, 4 MiB at most (the rest as the
    template: 30 s per command, 120 s per call, net split). `machine/compose.example.json`: as the
    copy script wrote it (name `sealcell-trade-pnl`, the template's limits). `machine/README.md`.
  - `src/`: `cli.ts` and `job.ts` (the template's, with this skill's inputs), `pnl.ts` (entry point
    `tradePnl` and the report), `ledger.ts` (the books), `trades.ts`, `columns.ts`, `csv.ts`,
    `values.ts`, `times.ts` (reading the file), `request.ts` (the text input), `decimal.ts` (exact
    decimals on BigInt). The template's `count.ts` is gone.
  - `test/`: `pnl.test.ts`, `parsing.test.ts`, `worker.test.ts` (new); `checks.ts`, `names.ts`,
    `package.test.ts` kept as they are.
  - `README.md`: what it does, the inputs, the report with an example, the limits.
- `pnpm-lock.yaml`: the new package's importer (from `pnpm install`).

## Tests

- `pnpm --filter @am/skill-trade-pnl test`: **85 passed** (4 files: `package.test.ts` 9,
  including "is verified"; `worker.test.ts` 22; `parsing.test.ts` 23; `pnl.test.ts` 31). Offline,
  no key. They cover hand-computed FIFO, LIFO and average histories, fees in the quote, the base
  and a third asset, rebates, sells with no earlier buy, realistic exports (Binance old and new,
  Coinbase report with lines before the header, Coinbase Advanced fills, Kraken, a French
  semicolon file, tab-separated UTF-16), a `.csv` and a `.tsv` file under the gate's names, every
  unread reason, the request text as an agent words it, and a property: for each method, on 3
  seeded histories of 398 trades, the costs bought equal the costs sold plus the open cost to the
  last unit.
- Root `pnpm typecheck`: green.
- **Verifier dry run** (Docker 29.1.3, buildx 0.30.1; `VERIFIER_PUSH_REPOSITORY` not set):
  `node services/verifier/src/cli.ts skills/trade-pnl --dry-run --out <scratchpad>/skills-dry/trade-pnl`
  printed **`verified`**: evidence `[]` (gitleaks ran), build ok, template ok (`dockerfile:
  package`, `network: none`, no apt package), the run without network on the verifier's own input
  (a short Markdown text, options "Test input.") exit 0, 0 connection attempts, `report.json`
  430 bytes. `onchain.refused`: "verified needs the measured imageId (push the image and give the
  machine template)", as expected without a push.
- **Measured in the machine's limits** (the pinned `node:24.23.0-trixie-slim`, `--network none
  --memory 256m --cpus 0.5 --pids-limit 64 --read-only --user 10001`): a 5 MB history of 145 921
  trades over 500 pairs, fees in the base asset, takes 3.2 s with a 140 MB peak (FIFO) and 2.6 s
  with 130 MB (average). Before sharing asset names and setting times in place it needed over
  64 MB of heap (327 MB of RSS on macOS); now under 64 MB.

## Libraries

None added: Node's built-ins only (the worker image installs nothing). Repository tools: Vitest
5.1.2, the repository's TypeScript. Local Node 25.2.1; image Node 24.23.0.

## Decisions to check

1. **The trade history is any text file** (`text/*`, the lead's request after the first report):
   a `.csv`, `.tsv` or `.txt` export goes as it is, and the summary no longer speaks of `.txt`. A
   `.csv` or `.tsv` path goes through once the platform lane's change is deployed (the sdk's
   `SKILL_FILE_MEDIA_TYPES`, which `skill_run` reads, and the gate's `EXTENSIONS`, in a new gate
   image); until then `skill_run` refuses it and a `.txt` copy works. The manifest needs no change
   either way.
2. **A file with no trade header gives a report with no trade (exit 0, charged), not a refusal.**
   The verifier's derived test plan runs the worker on a short Markdown text; a refusal (exit 2)
   would get the package rejected. Its report says so in one note. Bad inputs that are refused,
   not charged: no file, two files, a link, over 5 MB, NUL bytes (not text), options over 500.
3. **One book per pair** (base and quote): nothing is converted between quote currencies (one
   total per quote currency); a trade of ETH for BTC is not a sale of BTC. The requested quote
   currency puts its totals and assets first, is tried first to split a glued pair, and gives the
   quote of rows that have none (said in a note).
4. **Fees:** a buy's fee in the quote joins the lot's cost; a sell's leaves its proceeds; a fee in
   the base asset leaves the position (a buy receives less, a sell gives more) and is counted in
   `fees` at the trade's price; a fee in a third asset (BNB) is listed apart and left out of the
   PnL. A fee with no asset is taken in the quote currency (a note says it).
5. **Sells with no earlier buy in the file**: the part with no lot is out of `realizedPnl`, under
   `unmatched` (quantity and its share of the proceeds), rather than costed at zero.
6. **Rounding:** only divisions round (a part of a lot, of the proceeds, the average method's
   sale, `averageCost`), half to even at 18 decimals; the rest stays exact with what is left, so
   no cost is lost (`rounded: true` and a note when it happened).
7. **Rows:** a row whose time is not a date is not read (rather than kept in file order); dates
   `xx/xx/yyyy` are read the same way for the whole file, day first when nothing tells (a note);
   a time without a zone is UTC. The report lists the first 100 rows not read, with a fixed reason
   (never the row's content), and counts them all.
8. **The request text:** the method is the first one named; the quote currency is the code after
   "in" ("in USDT", "in HBAR" in capitals), else the first known quote currency in the text. So
   "my profit on HBAR" takes HBAR as the quote currency: if the file has no HBAR-quoted pair the
   report still comes, with the most traded quote first and a note. `CSV`, `PNL`, `FIFO`… are never
   currencies; `try`, `rub`, `sol`, `ars` count only in capitals.
9. **Windows-1252** files are decoded with our own table for 0x80 to 0x9F: Node's
   `TextDecoder("windows-1252")` reads those bytes as Latin-1 control characters (found by a test).
10. Version `0.1.0` as the template; the report is indented JSON (4 MiB at most; beyond, exit 1).

## Requests to the lead

1. **Deploy (yours):** the official dry run with the push, then publish, verify and admit.
   Machine: the template's limits as they are in `machine/compose.example.json` (256 MB, half a
   CPU, 64 processes, `inSize` 8 MB, `outSize` 8 MB; measured fit above). Fields to fill in its
   copy: `enclaveRegistry`, `skillRegistry` (from `deployments/hedera-testnet.json`), `gateImage`
   (the current skill gate), `workerImage` (the digest the verifier pushes); `name`
   `sealcell-trade-pnl`, `imageVersion` `0.1.0`, `manifest` `skills/trade-pnl/manifest.json`.
2. **Deploy order for real `.csv` and `.tsv` files:** the platform lane's sdk and gate change
   (`text/csv`, `text/tab-separated-values`) must be in the gate image this machine runs, and in
   the CLI the person installs; this skill's manifest already accepts them (`text/*`).
3. Optional: a verifier plan with a real trade history would test the CSV path in the official
   run; today a plan can only give the generic text (`kind: "text"`), so the derived plan is used.

## Blockers

None.
