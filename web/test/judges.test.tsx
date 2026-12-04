/**
 * The texts the judges' read-through flagged: nothing on the site may say, or link as if, something
 * ran on Hedera testnet when it shows the example data; the headline names the route that admitted
 * the machines; the data seller is bought from, not launched with a sentence.
 */
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import { createDemoClient, demoLedger, demoMachines, demoTemplates } from "../src/api/demo.ts";
import { HashscanLink } from "../src/components/ui.tsx";
import { ApiContext } from "../src/hooks.ts";
import { LedgerView } from "../src/pages/Agents.tsx";
import { ruleSentence } from "../src/pages/Home.tsx";
import { TemplatesView, templatesLead } from "../src/pages/Templates.tsx";
import { fakeClient } from "./fakeClient.ts";

const TX = "https://hashscan.io/testnet/transaction/0.0.88-1640084590-665216882";

function at(path: string, client = fakeClient()) {
  window.history.replaceState(null, "", path);
  return render(<App client={client} />);
}

describe("the home page's headline", () => {
  it("says 'the chain checked' only when every machine was admitted by route A", async () => {
    at("/", fakeClient({ machines: async () => ({ kind: "ok", data: { ...demoMachines, routes: { A: 4, C: 0 } } }) }));
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe(ruleSentence(false));
  });

  it("says the route C sentence when routes A and C are mixed", async () => {
    at("/", fakeClient({ machines: async () => ({ kind: "ok", data: { ...demoMachines, routes: { A: 1, C: 3 } } }) }));
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe(ruleSentence(true));
  });

  it("says the route C sentence with route C machines only, with none, and when nothing is deployed", async () => {
    const routeC = ruleSentence(true);
    const { unmount } = at("/", fakeClient({ machines: async () => ({ kind: "ok", data: { ...demoMachines, routes: { A: 0, C: 4 } } }) }));
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe(routeC);
    unmount();
    const second = at("/", fakeClient({ machines: async () => ({ kind: "ok", data: { ...demoMachines, machines: [], routes: { A: 0, C: 0 } } }) }));
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe(routeC);
    second.unmount();
    at("/", fakeClient({ machines: async () => ({ kind: "not-deployed", message: "not deployed", missing: ["EnclaveRegistry"] }) }));
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe(routeC);
  });

  it("does not say that Hedera itself checks what a machine runs", async () => {
    at("/");
    await screen.findByRole("heading", { level: 1 });
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("Hedera admits only after checking");
    expect(text).toContain("every receipt (as a hash), every agent decision and every refused vault spend");
  });
});

describe("the templates page in demo mode", () => {
  it("never says the examples really ran on Hedera testnet", async () => {
    expect(templatesLead(true, 5)).not.toContain("really run");
    expect(templatesLead(false, 0)).not.toContain("really run");
    expect(templatesLead(false, null)).not.toContain("really run");
    expect(templatesLead(false, 2)).toContain("really run on Hedera testnet");
    at("/templates", createDemoClient());
    expect(await screen.findByText(/Templates appear here once an agent of theirs has made a real transaction/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("really run on Hedera testnet");
  });

  it("offers no sentence to copy for the data seller, but a way to buy from it", () => {
    render(<TemplatesView data={demoTemplates} />);
    const seller = screen.getByRole("heading", { name: "Hedera DeFi snapshot" }).closest("li")!;
    expect(within(seller).queryByRole("button", { name: /Copy the sentence/ })).toBeNull();
    expect(seller.textContent).not.toContain("Type this in Claude Code");
    expect(within(seller).getByRole("link", { name: "how to buy a snapshot" }).getAttribute("href")).toBe("/data-seller");
    const dca = screen.getByRole("heading", { name: "Smart DCA+" }).closest("li")!;
    expect(within(dca).getByRole("button", { name: /Copy the sentence/ })).toBeTruthy();
  });
});

describe("HashScan links of the example data", () => {
  it("are plain text marked (example) in demo mode, links otherwise", () => {
    const demo = render(
      <ApiContext.Provider value={createDemoClient()}>
        <HashscanLink href={TX}>tx</HashscanLink>
      </ApiContext.Provider>,
    );
    expect(demo.container.querySelector("a")).toBeNull();
    expect(demo.container.textContent).toBe("tx (example)");
    demo.unmount();
    const live = render(
      <ApiContext.Provider value={fakeClient()}>
        <HashscanLink href={TX}>tx</HashscanLink>
      </ApiContext.Provider>,
    );
    expect(live.container.querySelector("a")?.getAttribute("href")).toBe(TX);
  });

  it("leave no HashScan link on a whole page of example data", async () => {
    at("/agents", createDemoClient());
    await screen.findAllByText(/\(example\)/);
    expect(document.querySelector('a[href^="https://hashscan.io"]')).toBeNull();
  });
});

describe("the books and the bridge's checks say what they count", () => {
  it("names the net figure for what it is", () => {
    render(<LedgerView ledger={demoLedger} />);
    expect(screen.getByRole("columnheader", { name: "Net USDC (all payers, USDC costs only)" })).toBeTruthy();
  });

  it("says the bridge re-reads the admission at least every 10 minutes, not every time", async () => {
    at("/inference");
    expect(await screen.findByRole("heading", { name: "What the bridge checks" })).toBeTruthy();
    expect(document.body.textContent).toContain("again at least every 10 minutes");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("says the measurement's two runs use different models", async () => {
    // no results published: the page reads nothing from the network here
    vi.stubGlobal("fetch", async () => new Response("not found", { status: 404 }));
    at("/measurement");
    expect(await screen.findByText(/so the two runs are not the same conversation/)).toBeTruthy();
  });
});
