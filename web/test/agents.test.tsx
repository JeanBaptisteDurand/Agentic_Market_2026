import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LedgerResponseSchema, RevenueResponseSchema, type LedgerResponse } from "@am/api/schemas";
import { App, PageBoundary } from "../src/App.tsx";
import { demoLedger, demoRevenue } from "../src/api/demo.ts";
import { ApiContext } from "../src/hooks.ts";
import { AgentsPage, LedgerView, RevenueView } from "../src/pages/Agents.tsx";
import { fakeClient } from "./fakeClient.ts";

/** The books as the indexer serves them while our list of our accounts is incomplete (I12). */
const incompleteLedger: LedgerResponse = LedgerResponseSchema.parse({
  ...demoLedger,
  agents: demoLedger.agents.map((a) => ({ ...a, revenue: { ...a.revenue, external: null } })),
  lines: demoLedger.lines.map((l) => ({
    ...l,
    payerClass: l.payerClass === "external" || l.payerClass === "mixed" ? "unclassified" : l.payerClass,
    split: l.split ? { ...l.split, external: null } : null,
  })),
});

describe("the agents page", () => {
  it("refuses an owner that is not an account id, without crashing", async () => {
    let asked = false;
    const client = fakeClient({
      fleet: async (owner) => {
        asked = true;
        throw new Error(`should not be asked for ${owner}`);
      },
    });
    render(
      <ApiContext.Provider value={client}>
        <AgentsPage owner="hello" />
      </ApiContext.Provider>,
    );
    expect(await screen.findByText("An owner is a Hedera account id, like 0.0.1234.")).toBeTruthy();
    expect(asked).toBe(false);
    // No HashScan link is built from it.
    for (const a of document.querySelectorAll("a")) expect(a.getAttribute("href") ?? "").not.toContain("hello");
  });

  it("refuses an owner with an @ in it", async () => {
    render(
      <ApiContext.Provider value={fakeClient()}>
        <AgentsPage owner="0.0.1@x" />
      </ApiContext.Provider>,
    );
    expect(await screen.findByText("An owner is a Hedera account id, like 0.0.1234.")).toBeTruthy();
    for (const a of document.querySelectorAll("a")) expect(a.getAttribute("href") ?? "").not.toContain("@");
  });

  it("shows no external figure, column or badge while the classification is incomplete", () => {
    const revenue = RevenueResponseSchema.parse({
      ...demoRevenue,
      totals: { ...demoRevenue.totals, external: null },
      classification: { ...demoRevenue.classification, complete: false, missing: ["team accounts (1 of 5)"] },
      agents: demoRevenue.agents.map((a) => ({ ...a, revenue: { ...a.revenue, external: null } })),
    });
    const { container } = render(
      <>
        <RevenueView revenue={revenue} />
        <LedgerView ledger={incompleteLedger} />
      </>,
    );
    expect(screen.getByText("On confirmation")).toBeTruthy();
    expect(screen.getAllByText("on confirmation").length).toBe(incompleteLedger.agents.length);
    // "External" appears only as the column's heading, never as a line's badge.
    expect(screen.getAllByText("External").map((e) => e.tagName)).toEqual(["TH"]);
    expect(screen.getAllByText("Not classified yet").length).toBeGreaterThan(0);
    expect(container.textContent).not.toContain("null");
  });
});

describe("the page boundary", () => {
  it("shows a message instead of blanking the site when a page throws", () => {
    const Broken = (): never => {
      throw new Error("<b>quoted data</b>");
    };
    const quiet = console.error;
    console.error = () => {};
    try {
      render(
        <PageBoundary>
          <Broken />
        </PageBoundary>,
      );
    } finally {
      console.error = quiet;
    }
    expect(screen.getByRole("alert").textContent).toContain("This page could not be shown");
    expect(document.body.innerHTML).not.toContain("quoted data");
  });

  it("keeps the site up for /agents?owner=hello", async () => {
    window.history.replaceState(null, "", "/agents?owner=hello");
    render(<App client={fakeClient()} />);
    expect(await screen.findByText("An owner is a Hedera account id, like 0.0.1234.")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
    window.history.replaceState(null, "", "/");
  });
});
