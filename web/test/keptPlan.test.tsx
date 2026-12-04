/**
 * The plan price a skill's split kept (polish4's `plan-reserve`, shown by polish5): under a split
 * line, the site shows the indexer's `kept.text`, written from a fixed reason code, never by the
 * machine; as text, never as markup, and never added to anything. A line without it shows nothing.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LedgerResponseSchema, type LedgerResponse } from "@am/api/schemas";
import { demoLedger } from "../src/api/demo.ts";
import { LedgerView } from "../src/pages/Agents.tsx";

const VIDEO_CUT_TOPIC = "0.0.7019311";
const CREATOR = "0.0.7019901";
/** What the indexer writes for a `plan-reserve` split line (services/api/src/views/ledger.ts, `keptOf`). */
const KEPT_TEXT = "0.015 USDC kept by the machine for its next AI plan (not paid out, not a cost)";

function withSplit(kept: LedgerResponse["lines"][number]["kept"]): LedgerResponse {
  const split: LedgerResponse["lines"][number] = {
    ledgerTopic: VIDEO_CUT_TOPIC,
    sequence: 9,
    kind: "usdc-cost",
    amount: "0.035",
    asset: "USDC",
    counterparty: CREATOR,
    payerClass: null,
    split: null,
    vendor: null,
    txId: "0.0.7019310-1796430009-000000000",
    link: "https://hashscan.io/testnet/transaction/1796430009.000000000",
    receiptHash: null,
    at: "2026-12-04T23:00:00.000Z",
    period: null,
    messageLink: "https://hashscan.io/testnet/transaction/1796430019.000000000",
    change: null,
    ...(kept === undefined ? {} : { kept }),
  };
  return LedgerResponseSchema.parse({ ...demoLedger, lines: [split, ...demoLedger.lines], total: demoLedger.total + 1 });
}

describe("a skill's split line that kept its next plan's price", () => {
  it("shows the indexer's text under the split line, in that line", () => {
    render(<LedgerView ledger={withSplit({ reason: "plan-reserve", amount: "0.015", text: KEPT_TEXT })} />);
    const text = screen.getByText(KEPT_TEXT);
    const row = text.closest("li")!;
    // the line itself: what was paid out, to the creator
    expect(row.textContent).toContain("−0.035 USDC");
    expect(row.textContent).toContain(CREATOR);
    // the kept amount is not shown as money moved (no sign before it)
    expect(row.textContent).not.toMatch(/[+−]0\.015/);
    // under the line: its own row of the flex line
    expect(text.className).toContain("basis-full");
  });

  it("shows the text as text, never as markup", () => {
    const hostile = '<img src=x onerror="alert(1)"> kept';
    const { container } = render(<LedgerView ledger={withSplit({ reason: "plan-reserve", amount: "0.015", text: hostile })} />);
    expect(screen.getByText(hostile)).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
  });

  it("shows nothing for a line without it (any other line, or an older indexer)", () => {
    for (const kept of [undefined, null]) {
      const view = render(<LedgerView ledger={withSplit(kept)} />);
      expect(view.container.textContent).not.toContain("kept by the machine");
      expect(view.container.textContent).not.toContain("undefined");
      view.unmount();
    }
  });
});
