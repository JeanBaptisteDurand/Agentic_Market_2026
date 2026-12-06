import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { isHashscanUrl } from "@am/sdk";
import { LedgerResponseSchema, type LedgerResponse } from "@am/api/schemas";
import { App } from "../src/App.tsx";
import { demoLedger, demoMachines } from "../src/api/demo.ts";
import { ApiContext } from "../src/hooks.ts";
import { LedgerView } from "../src/pages/Agents.tsx";
import { DataSellerPage } from "../src/pages/DataSeller.tsx";
import { matchRoute } from "../src/router.tsx";
import { fakeClient } from "./fakeClient.ts";

function page(over: Parameters<typeof fakeClient>[0] = {}) {
  return render(
    <ApiContext.Provider value={fakeClient(over)}>
      <DataSellerPage />
    </ApiContext.Provider>,
  );
}

const sellerOnly = (ledger: LedgerResponse): LedgerResponse => {
  const agents = ledger.agents.filter((a) => a.role === "data-seller");
  const lines = ledger.lines.filter((l) => agents.some((a) => a.ledgerTopic === l.ledgerTopic));
  return LedgerResponseSchema.parse({ ...ledger, agents, lines, total: lines.length });
};

describe("the data seller's page", () => {
  it("is a page of the site", () => {
    expect(matchRoute("/data-seller")).toEqual({ name: "data-seller" });
    expect(matchRoute("/data-seller/")).toEqual({ name: "data-seller" });
  });

  it("shows its machine, its price now, its books, its price history, its sales and its costs", async () => {
    const { container } = page();
    expect(await screen.findByText("0.025 USDC")).toBeTruthy();
    expect(screen.getByText("Verified now")).toBeTruthy();
    // the books
    const sold = screen.getAllByText("Sales").find((e) => e.tagName === "DT")!;
    expect(sold.nextElementSibling?.textContent).toBe("3");
    expect(screen.getByText(/0\.065 USDC: 0\.045 external, 0\.02 funded by us, 0\.00 ours/)).toBeTruthy();
    expect(screen.getByText("0.015 USDC (its AI summaries)")).toBeTruthy();
    expect(screen.getByText("25.00 HBAR")).toBeTruthy();
    expect(screen.getByText("1.46 USD (its machine)")).toBeTruthy();
    // the price history: what changed, the reason code as text with our words
    const history = screen.getByRole("heading", { name: "Price history" }).closest("section")!;
    expect(within(history).getByText("Price raised")).toBeTruthy();
    expect(within(history).getByText(/0\.02 → 0\.025 USDC/)).toBeTruthy();
    expect(within(history).getByText("balance-under-floor")).toBeTruthy();
    expect(history.textContent).toContain("its USDC fell under the cost of one AI summary");
    expect(history.textContent).toContain("No money moved.");
    // the sales, by payer class
    const sales = screen.getByRole("heading", { name: "Sales" }).closest("section")!;
    expect(within(sales).getAllByText("External")).toHaveLength(2);
    expect(within(sales).getAllByText("Funded by us")).toHaveLength(1);
    // only HashScan testnet links without @
    for (const a of container.querySelectorAll("a[target=_blank]")) expect(isHashscanUrl(a.getAttribute("href"))).toBe(true);
  });

  it("says when it has stopped selling, and shows an unknown reason code as the code alone", async () => {
    const stopped = sellerOnly(demoLedger);
    const agent = stopped.agents[0]!;
    const changeLine = stopped.lines.find((l) => l.kind === "service-change")!;
    const ledger = LedgerResponseSchema.parse({
      ...stopped,
      agents: [{ ...agent, service: { ...agent.service!, stopped: true } }],
      lines: [{ ...changeLine, sequence: 8, change: { ...changeLine.change!, event: "stopped", previousAmount: changeLine.amount, reason: "click-here-now" } }, ...stopped.lines],
    });
    page({ ledger: async () => ({ kind: "ok", data: ledger }) });
    expect(await screen.findByText("It has stopped selling.")).toBeTruthy();
    expect(screen.getByText("Stopped selling")).toBeTruthy();
    const code = screen.getByText("click-here-now");
    expect(code.tagName).toBe("SPAN");
    expect(code.closest("a")).toBeNull();
  });

  it("publishes no external figure while the classification is incomplete", async () => {
    const seller = sellerOnly(demoLedger);
    const ledger = LedgerResponseSchema.parse({ ...seller, agents: seller.agents.map((a) => ({ ...a, revenue: { ...a.revenue, external: null } })) });
    const { container } = page({ ledger: async () => ({ kind: "ok", data: ledger }) });
    expect(await screen.findByText(/external on confirmation/)).toBeTruthy();
    expect(container.textContent).not.toContain("0.045 external");
    expect(container.textContent).not.toContain("null");
  });

  it("says plainly that it has no books yet, and that no data seller is admitted", async () => {
    page({
      ledger: async () => ({ kind: "not-found", message: "no sealed agent data-seller" }),
      machines: async () => ({ kind: "ok", data: { ...demoMachines, verifiedCount: 0, machines: [] } }),
    });
    expect(await screen.findByText(/It has not written its books on Hedera yet/)).toBeTruthy();
    expect(await screen.findByText("No data seller is admitted on Hedera yet.")).toBeTruthy();
  });

  it("shows how to buy from its public address when the machine published one, and nothing when it did not", async () => {
    const seller = demoMachines.machines.find((m) => m.role === "data-seller")!;
    page({ machines: async () => ({ kind: "ok", data: { ...demoMachines, machines: [{ ...seller, publicUrl: "https://seller.example-sealcell.org" }] } }) });
    expect(await screen.findByText("GET https://seller.example-sealcell.org/v1/snapshot")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy a curl call: curl -i https://seller.example-sealcell.org/v1/snapshot" })).toBeTruthy();
  });

  it("offers no buying address for a machine that published none", async () => {
    const seller = demoMachines.machines.find((m) => m.role === "data-seller")!;
    page({ machines: async () => ({ kind: "ok", data: { ...demoMachines, machines: [{ ...seller, publicUrl: null }] } }) });
    expect(await screen.findByText("Verified now")).toBeTruthy();
    expect(screen.queryByText(/^GET https:/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Copy a curl call/ })).toBeNull();
  });

  it("is in the site's navigation", async () => {
    window.history.replaceState(null, "", "/data-seller");
    render(<App client={fakeClient()} />);
    expect(await screen.findByRole("heading", { level: 1, name: "The data seller: Hedera DeFi snapshot" })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByText("Data seller").getAttribute("aria-current")).toBe("page");
    window.history.replaceState(null, "", "/");
  });
});

describe("a service-change line in the books", () => {
  it("says what changed, with no money sign, and links the data seller to its page", () => {
    const { container } = render(<LedgerView ledger={demoLedger} />);
    const row = screen.getByText("Price raised").closest("li")!;
    expect(row.textContent).not.toMatch(/[+−]0\.025/);
    expect(row.textContent).toContain("No money moved.");
    expect(within(row).getByText("balance-under-floor")).toBeTruthy();
    const link = screen.getByRole("link", { name: "data-seller" });
    expect(link.getAttribute("href")).toBe("/data-seller");
    expect(container.textContent).not.toContain("undefined");
  });
});

describe("the data seller among the templates", () => {
  it("says its price is what it sells a call for, and links its page", async () => {
    const { TemplatesView } = await import("../src/pages/Templates.tsx");
    const { demoTemplates } = await import("../src/api/demo.ts");
    render(<TemplatesView data={demoTemplates} />);
    const item = screen.getByRole("heading", { name: "Hedera DeFi snapshot" }).closest("li")!;
    expect(item.textContent).toContain("It sells each call for 0.025 USDC now (its price adapts to its balance).");
    expect(item.textContent).not.toContain("per action");
    expect(within(item).getByRole("link", { name: "Its books and its price history" }).getAttribute("href")).toBe("/data-seller");
  });
});
