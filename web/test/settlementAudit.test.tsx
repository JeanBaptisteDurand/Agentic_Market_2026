/**
 * The settlement audit on the site (hardpay's HP5, requests 3 and 7 of its journal): a revenue row
 * the indexer marks `settlement: refused` says "not counted: <reason>", a `pending` one says it is
 * not read on the mirror node yet; both keep their amount struck through, and neither is ever
 * summed by the site (every total comes from the indexer, which leaves them out:
 * services/api/test/settlementCounts.test.ts). A counted row, or one from an older indexer, shows nothing.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LedgerResponseSchema, SkillDetailSchema, type LedgerResponse } from "@am/api/schemas";
import { demoLedger, demoSkillDetail } from "../src/api/demo.ts";
import { LedgerView } from "../src/pages/Agents.tsx";
import { SkillView } from "../src/pages/Skill.tsx";

type Row = LedgerResponse["lines"][number];

const REFUSED_REASON = "the settlement did not credit the machine's account";

/** A revenue row of video-cut's books as the indexer serves it after the audit. */
function row(sequence: number, amount: string, settlement: Row["settlement"]): Row {
  const counted = settlement?.status === "verified" || settlement === undefined || settlement === null;
  return {
    ledgerTopic: "0.0.7019311",
    sequence,
    kind: "revenue",
    amount,
    asset: "USDC",
    counterparty: `0.0.80009${sequence}`,
    // the indexer gives a refused or pending line no class and no split
    payerClass: counted ? "external" : null,
    split: counted ? { external: amount, fundedByUs: "0.00", ours: "0.00" } : null,
    vendor: null,
    txId: `0.0.80009${sequence}-17964200${sequence}-000000000`,
    link: `https://hashscan.io/testnet/transaction/0.0.80009${sequence}-17964200${sequence}-000000000`,
    receiptHash: null,
    at: `2026-12-04T23:0${sequence}:00.000Z`,
    period: null,
    messageLink: `https://hashscan.io/testnet/transaction/17964201${sequence}.000000000`,
    change: null,
    ...(settlement === undefined ? {} : { settlement }),
  };
}

const refused = row(7, "0.77", { status: "refused", reason: REFUSED_REASON });
const pending = row(8, "0.88", { status: "pending", reason: "the settlement is not on the mirror node yet" });
const verified = row(9, "0.99", { status: "verified", reason: null });

const withRows = (...rows: Row[]) => LedgerResponseSchema.parse({ ...demoLedger, lines: [...rows, ...demoLedger.lines], total: demoLedger.total + rows.length });
const lineOf = (amount: string) => screen.getByText(`+${amount} USDC`).closest("li")!;

describe("the books show the settlement audit", () => {
  it("a refused revenue row says not counted, with the indexer's reason, its amount struck through and no payer class", () => {
    render(<LedgerView ledger={withRows(refused)} />);
    const li = lineOf("0.77");
    expect(li.textContent).toContain(`not counted: ${REFUSED_REASON}`);
    expect(screen.getByText("+0.77 USDC").className).toContain("line-through");
    expect(li.textContent).not.toMatch(/External|Funded by us|Ours/);
  });

  it("a pending revenue row says it is not read on the mirror node yet, not counted yet", () => {
    render(<LedgerView ledger={withRows(pending)} />);
    const li = lineOf("0.88");
    expect(li.textContent).toContain("not read on the mirror node yet");
    expect(li.textContent).toContain("not counted yet");
    expect(screen.getByText("+0.88 USDC").className).toContain("line-through");
  });

  it("a counted row, or one from an indexer without the audit, shows no audit note", () => {
    render(<LedgerView ledger={withRows(verified, row(6, "0.66", undefined), row(5, "0.55", null))} />);
    for (const amount of ["0.99", "0.66", "0.55"]) {
      expect(lineOf(amount).textContent).not.toContain("not counted");
      expect(screen.getByText(`+${amount} USDC`).className).not.toContain("line-through");
    }
  });

  it("never sums the rows: the agents' figures are the indexer's, the same with or without refused and pending rows", () => {
    const table = (ledger: LedgerResponse) => {
      const view = render(<LedgerView ledger={ledger} />);
      const text = view.container.querySelector("table")!.textContent;
      view.unmount();
      return text;
    };
    const before = table(LedgerResponseSchema.parse(demoLedger));
    expect(table(withRows(refused, pending))).toBe(before);
    expect(before).not.toMatch(/0\.77|0\.88|1\.65/);
  });

  it("shows the reason as text, never as markup", () => {
    const hostile = '<img src=x onerror="alert(1)"> refused';
    const { container } = render(<LedgerView ledger={withRows(row(7, "0.77", { status: "refused", reason: hostile }))} />);
    expect(screen.getByText(`not counted: ${hostile}`)).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("a skill's receipts show the settlement audit", () => {
  it("each refused or pending receipt is marked, and the count and sum are the indexer's (which leave them out)", () => {
    const skill = SkillDetailSchema.parse({ ...demoSkillDetail, recentReceipts: [refused, pending, verified, ...demoSkillDetail.recentReceipts] });
    render(<SkillView skill={skill} />);
    expect(screen.getByText(`not counted: ${REFUSED_REASON}`)).toBeTruthy();
    expect(screen.getByText("not counted yet: not read on the mirror node yet")).toBeTruthy();
    expect(screen.getByText("0.77 USDC").className).toContain("line-through");
    expect(screen.getByText("0.99 USDC").className).not.toContain("line-through");
    // the section's figures: the indexer's count and sum, untouched by the rows listed
    expect(screen.getByText(`Receipts (${demoSkillDetail.receipts.count})`)).toBeTruthy();
    expect(screen.getByText(`${demoSkillDetail.receipts.revenue} USDC in all`)).toBeTruthy();
  });
});
