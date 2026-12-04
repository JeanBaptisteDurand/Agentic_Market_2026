#!/usr/bin/env node
/**
 * `node ops/rehearsal/src/report.ts`: the steps of `out/results.json` as a Markdown table (one line per
 * step, the transaction ids and what was read back) of the LAST full run, pasted into docs/rehearsal.md § 4.
 */
import { loadResults } from "./results.ts";

const cell = (text: string | undefined, max: number) => (text ?? "").replace(/\|/g, "/").replace(/\s+/g, " ").slice(0, max);
// results.json keeps every run: the table is the last one (from its last setup's first step on)
const all = loadResults();
const lastStart = all.map((r) => r.flow === "setup" && r.step.startsWith("local network answers")).lastIndexOf(true);
const rows = lastStart >= 0 ? all.slice(lastStart) : all;
const lines = ["| Flow | Step | Result | Transactions | Read back |", "|---|---|---|---|---|"];
for (const r of rows) {
  const txs = (r.txs ?? []).slice(0, 4).map((t) => `\`${t.replace(/^https:\/\/hashscan\.io\/testnet\/(transaction|topic)\//, "")}\``).join(" ");
  lines.push(`| ${r.flow} | ${cell(r.step, 140)} | ${r.ok ? "ok" : "**FAIL**"} | ${txs} | ${cell(r.readback ?? r.detail, 260)} |`);
}
const ok = rows.filter((r) => r.ok).length;
process.stdout.write(`${JSON.stringify({ ok, failed: rows.length - ok })}\n${lines.join("\n")}\n`);
