/**
 * The worker's command (src/cli.ts) on real folders, as the sealed machine runs it: `/in` with
 * the gate's file and `job.json`, `/out` for `report.json`. Exit 0 done, 2 refused (not charged),
 * 1 failed.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_OPTIONS_CHARS, MAX_REPORT_BYTES, MAX_TRADES_BYTES } from "../src/job.ts";
import type { PnlReport } from "../src/pnl.ts";
import { loadGate, PACKAGE_DIR, readManifestBytes, sealedManifest } from "./checks.ts";

/** The verifier's own test input for a text file (services/verifier/src/testRun.ts, SAMPLE_TEXT). */
const VERIFIER_SAMPLE = "# Test input\n\nA short document written by the verifier for the network-less test run.\n";

const BINANCE = [
  "Date(UTC),Pair,Side,Price,Executed,Amount,Fee",
  "2024-02-01 12:00:00,BTCUSDT,SELL,50000,1.2BTC,60000USDT,60USDT",
  "2024-01-03 10:00:00,BTCUSDT,BUY,40000,0.5BTC,20000USDT,0.0005BTC",
  "2024-01-01 09:00:00,BTCUSDT,BUY,30000,1BTC,30000USDT,30USDT",
  "",
].join("\n");

describe("the manifest and the gate agree with the worker", () => {
  it("uses the manifest's and the gate's limits", async () => {
    const bytes = await readManifestBytes(PACKAGE_DIR);
    const manifest = sealedManifest(bytes);
    const [trades, options] = manifest.tool.inputs;
    // the whole text family: a .csv, .tsv or .txt export goes as it is
    expect(trades).toMatchObject({ name: "trades", type: "files", mediaTypes: ["text/*"], maxCount: 1, maxTotalBytes: MAX_TRADES_BYTES });
    expect(options).toMatchObject({ name: "options", type: "text", maxLength: MAX_OPTIONS_CHARS });
    expect(manifest.permissions.maxInputBytes).toBe(MAX_TRADES_BYTES);
    expect(manifest.price).toBe("0.03");
    const gate = await loadGate(PACKAGE_DIR, bytes);
    expect(gate.outputs.report).toEqual({ file: "report.json", maxBytes: MAX_REPORT_BYTES });
  });
});

describe("the command, from /in to /out", () => {
  const temps: string[] = [];
  afterEach(async () => {
    await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  });

  async function folders(): Promise<{ inDir: string; outDir: string }> {
    const root = await mkdtemp(join(tmpdir(), "trade-pnl-worker-"));
    temps.push(root);
    const inDir = join(root, "in");
    const outDir = join(root, "out");
    await mkdir(inDir);
    await mkdir(outDir);
    return { inDir, outDir };
  }

  function run(inDir: string, outDir: string, args = ["--in", inDir, "--out", outDir]): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((done) => {
      execFile(process.execPath, [join(PACKAGE_DIR, "src", "cli.ts"), ...args], { env: { PATH: process.env.PATH ?? "", TZ: "UTC" } }, (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : -1;
        done({ code, stdout, stderr });
      });
    });
  }

  it("writes /out/report.json and exits 0, its own output without the file's content", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "trades-1.txt"), BINANCE);
    await writeFile(join(inDir, "job.json"), JSON.stringify({ trades: ["trades-1.txt"], options: "Compute my realized PnL from trades.csv with FIFO, in USDT" }));
    const result = await run(inDir, outDir);
    expect(result.code).toBe(0);
    expect(await readdir(outDir)).toEqual(["report.json"]);
    const report = JSON.parse(await readFile(join(outDir, "report.json"), "utf8")) as PnlReport;
    expect(report).toMatchObject({ v: 1, method: "fifo", quote: "USDT", trades: 3, firstTrade: "2024-01-01T09:00:00.000Z", lastTrade: "2024-02-01T12:00:00.000Z" });
    expect(report.assets[0]).toMatchObject({ asset: "BTC", quote: "USDT", realizedPnl: "21901.991991991991991992", fees: "110", open: { quantity: "0.2995", cost: "11991.991991991991991992" } });
    expect(result.stdout).toBe("report.json written: 3 trades\n");
    expect(result.stdout).not.toContain("BTC");
  });

  it("reads a .csv or a .tsv export as it is, under the gate's name for its media type", async () => {
    const tsv = BINANCE.replaceAll(",", "\t");
    for (const [name, text] of [["trades-1.csv", BINANCE], ["trades-1.tsv", tsv]] as const) {
      const { inDir, outDir } = await folders();
      await writeFile(join(inDir, name), text);
      await writeFile(join(inDir, "job.json"), JSON.stringify({ trades: [name], options: "lifo" }));
      expect((await run(inDir, outDir)).code).toBe(0);
      const report = JSON.parse(await readFile(join(outDir, "report.json"), "utf8")) as PnlReport;
      expect(report).toMatchObject({ method: "lifo", trades: 3, rows: { total: 3, read: 3, unread: 0 } });
    }
  });

  it("passes the verifier's own test input (a short Markdown text): a report with no trade, exit 0", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "trades.md"), VERIFIER_SAMPLE);
    await writeFile(join(inDir, "job.json"), JSON.stringify({ trades: ["trades.md"], options: "Test input." }));
    const result = await run(inDir, outDir);
    expect(result.code).toBe(0);
    const report = JSON.parse(await readFile(join(outDir, "report.json"), "utf8")) as PnlReport;
    expect(report).toMatchObject({ trades: 0, quote: null, assets: [], totals: [], rows: { total: 0, read: 0, unread: 0 } });
    expect(report.notes).toHaveLength(1);
  });

  it("takes the options out (the first text input may be absent)", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "trades-1.txt"), BINANCE);
    await writeFile(join(inDir, "job.json"), JSON.stringify({ trades: ["trades-1.txt"] }));
    expect((await run(inDir, outDir)).code).toBe(0);
    expect(JSON.parse(await readFile(join(outDir, "report.json"), "utf8"))).toMatchObject({ method: "fifo", quote: "USDT" });
  });

  const refusals: Array<[string, (inDir: string) => Promise<void>]> = [
    ["no job", async () => {}],
    ["a job that is not JSON", async (d) => writeFile(join(d, "job.json"), "{")],
    ["a job that is a list", async (d) => writeFile(join(d, "job.json"), "[]")],
    ["no trade history", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ trades: [] }))],
    ["two files", async (d) => {
      await writeFile(join(d, "a.txt"), BINANCE);
      await writeFile(join(d, "b.txt"), BINANCE);
      await writeFile(join(d, "job.json"), JSON.stringify({ trades: ["a.txt", "b.txt"] }));
    }],
    ["a name outside /in", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ trades: ["../secret.txt"] }))],
    ["the job itself as the file", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ trades: ["job.json"] }))],
    ["a missing file", async (d) => writeFile(join(d, "job.json"), JSON.stringify({ trades: ["trades-1.txt"] }))],
    ["a link", async (d) => {
      await symlink(join(PACKAGE_DIR, "README.md"), join(d, "trades-1.txt"));
      await writeFile(join(d, "job.json"), JSON.stringify({ trades: ["trades-1.txt"] }));
    }],
    ["a folder", async (d) => {
      await mkdir(join(d, "trades-1.txt"));
      await writeFile(join(d, "job.json"), JSON.stringify({ trades: ["trades-1.txt"] }));
    }],
    ["a file over the limit", async (d) => {
      await writeFile(join(d, "trades-1.txt"), "a".repeat(MAX_TRADES_BYTES + 1));
      await writeFile(join(d, "job.json"), JSON.stringify({ trades: ["trades-1.txt"] }));
    }],
    ["a file that is not text (a spreadsheet)", async (d) => {
      await writeFile(join(d, "trades-1.txt"), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]));
      await writeFile(join(d, "job.json"), JSON.stringify({ trades: ["trades-1.txt"] }));
    }],
    ["options that are not text", async (d) => {
      await writeFile(join(d, "trades-1.txt"), BINANCE);
      await writeFile(join(d, "job.json"), JSON.stringify({ trades: ["trades-1.txt"], options: 3 }));
    }],
    ["options over the limit", async (d) => {
      await writeFile(join(d, "trades-1.txt"), BINANCE);
      await writeFile(join(d, "job.json"), JSON.stringify({ trades: ["trades-1.txt"], options: "x".repeat(MAX_OPTIONS_CHARS + 1) }));
    }],
  ];

  for (const [name, prepare] of refusals) {
    it(`refuses ${name}: exit 2, nothing written`, async () => {
      const { inDir, outDir } = await folders();
      await prepare(inDir);
      const result = await run(inDir, outDir);
      expect(result.code).toBe(2);
      expect(await readdir(outDir)).toEqual([]);
    });
  }

  it("accepts a file of exactly the limit", async () => {
    const { inDir, outDir } = await folders();
    const head = "date,pair,side,quantity,price\n2024-01-01,BTC/USDT,buy,1,100\n";
    await writeFile(join(inDir, "trades-1.txt"), head + "\n".repeat(MAX_TRADES_BYTES - head.length));
    await writeFile(join(inDir, "job.json"), JSON.stringify({ trades: ["trades-1.txt"] }));
    expect((await run(inDir, outDir)).code).toBe(0);
  });

  it("refuses bad arguments with exit 2", async () => {
    const { inDir, outDir } = await folders();
    expect((await run(inDir, outDir, ["--in", inDir])).code).toBe(2);
    expect((await run(inDir, outDir, ["--in", inDir, "--out", outDir, "--extra"])).code).toBe(2);
  });

  it("never writes over a file or through a link in /out (exit 1)", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "trades-1.txt"), BINANCE);
    await writeFile(join(inDir, "job.json"), JSON.stringify({ trades: ["trades-1.txt"] }));
    const target = join(inDir, "target.txt");
    await writeFile(target, "keep");
    await symlink(target, join(outDir, "report.json"));
    expect((await run(inDir, outDir)).code).toBe(1);
    expect(await readFile(target, "utf8")).toBe("keep");
  });
});
