import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AgentDetailSchema, WITHHELD_REASON, isHashscanUrl, type AgentDetail } from "@am/sdk";
import { demoAgent } from "../src/api/demo.ts";
import { ApiContext } from "../src/hooks.ts";
import { AgentPage, AgentView } from "../src/pages/Agent.tsx";
import { fakeClient } from "./fakeClient.ts";

function links(container: HTMLElement): string[] {
  return [...container.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");
}

describe("the agent page (the panel for a judge without Claude Code)", () => {
  it("shows the state, the spend against the caps, the journal with its AI decisions and the refusals", () => {
    const { container } = render(<AgentView detail={AgentDetailSchema.parse(demoAgent)} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("dca-1");
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText(/Read-only: public data from Hedera, no wallet/)).toBeTruthy();
    // Today's spend against the caps, per token, in token units.
    expect(screen.getAllByText("USDC (SaucerSwap test, for swaps)").length).toBeGreaterThan(0);
    expect(container.textContent).toContain("0.50 of 2.00 USDC");
    expect(container.textContent).toContain("13.50 left in the owner's allowance");
    expect(container.textContent).toContain("24.12 HBAR");
    // The journal: each AI decision with its model; the demo refusal marked test.
    expect(screen.getAllByText("AI decision (DeepSeek V4.1 Flash)")).toHaveLength(2);
    expect(screen.getByText("Price 3.1% below its 7-day average, oracles agree within 0.4%; V2 gives 7% more HBAR than V1.")).toBeTruthy();
    const refusals = screen.getByRole("heading", { name: "Refusals" }).closest("section")!;
    expect(within(refusals).getByText("Refused by vault: 200 > daily cap")).toBeTruthy();
    expect(within(refusals).getByText("test")).toBeTruthy();
    // The rules: no pay recipient, and the only swaps allowed (contracts review: swapRoutes).
    expect(container.textContent).toContain("May pay no one.");
    expect(container.textContent).toContain(
      "May swap only: USDC (SaucerSwap test) → WHBAR on SaucerSwap V2 (pool fee 0.30 %); USDC (SaucerSwap test) → WHBAR on SaucerSwap V1.",
    );
    // The rules hash against the vault's policyOf().
    expect(screen.getByText("The vault's policyOf() returns the same hash")).toBeTruthy();
    // The verified host and its admission.
    expect(screen.getByText("Admission on HashScan").getAttribute("href")).toBe(demoAgent.host!.admissionLink);
  });

  it("links only to HashScan testnet, never with @, and opens them in a new tab", () => {
    const { container } = render(<AgentView detail={demoAgent} />);
    const external = [...container.querySelectorAll("a[target=_blank]")].map((a) => a.getAttribute("href") ?? "");
    expect(external.length).toBeGreaterThan(5);
    for (const href of external) {
      expect(href.includes("@")).toBe(false);
      expect(isHashscanUrl(href)).toBe(true);
    }
    for (const a of container.querySelectorAll("a[target=_blank]")) expect(a.getAttribute("rel")).toContain("noopener");
  });

  it("renders chain and HCS text as text, never as HTML, and filters a reason again", () => {
    const evil: AgentDetail = {
      ...demoAgent,
      journal: [
        { ...demoAgent.journal[0]!, decision: "<img src=x onerror=alert(1)>" },
        { ...demoAgent.journal[1]!, reason: "Visit evil.com to read more" },
      ],
    };
    const { container } = render(<AgentView detail={AgentDetailSchema.parse(evil)} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(container.textContent).not.toContain("evil.com");
    expect(container.textContent).toContain(WITHHELD_REASON);
  });

  it("shows an unwanted refusal as an alert, and a mismatched rules hash", () => {
    const detail: AgentDetail = {
      ...demoAgent,
      alerts: [{ kind: "refusal", text: "Refused by vault: recipient not allowed", at: "2026-12-05T08:20:00Z", link: demoAgent.refusals[0]!.link! }],
      policyHash: `0x${"ab".repeat(32)}`,
    };
    render(<AgentView detail={detail} />);
    expect(screen.getByText("Refused by vault: recipient not allowed")).toBeTruthy();
    expect(screen.getByText("Different from the vault's policyOf()")).toBeTruthy();
  });

  it("reads the agent from the indexer, and says plainly when there is no such agent", async () => {
    const { unmount } = render(
      <ApiContext.Provider value={fakeClient()}>
        <AgentPage name="dca-1" owner="0.0.7019100" />
      </ApiContext.Provider>,
    );
    expect(await screen.findByText("Running")).toBeTruthy();
    unmount();
    render(
      <ApiContext.Provider value={fakeClient({ agent: async () => ({ kind: "not-found", message: "no agent dca-9 for owner 0.0.7019100" }) })}>
        <AgentPage name="dca-9" owner="0.0.7019100" />
      </ApiContext.Provider>,
    );
    expect(await screen.findByText("Not found")).toBeTruthy();
    expect(screen.getByText("no agent dca-9 for owner 0.0.7019100")).toBeTruthy();
  });

  it("asks for the owner's account when the address has none", () => {
    render(
      <ApiContext.Provider value={fakeClient()}>
        <AgentPage name="dca-1" owner={null} />
      </ApiContext.Provider>,
    );
    expect(screen.getByText(/This page needs the owner's account/)).toBeTruthy();
    expect(links(document.body).every((h) => !h.includes("@"))).toBe(true);
  });
  it("names the rules' tokens by the sdk's table: an unknown token keeps its id and its caps stay in base units", () => {
    // 0.0.7777777 = 0x76adf1; 0.0.15058 (WHBAR) = 0x3ad2.
    const odd = "0x000000000000000000000000000000000076adf1";
    const whbar = "0x0000000000000000000000000000000000003ad2";
    const rules = {
      ...demoAgent.rules!,
      tokens: [
        ...demoAgent.rules!.tokens,
        { token: odd, dailyCap: 1500000, maxPerOp: 500000, softLimit: 250000 },
        { token: whbar, dailyCap: 250000000, maxPerOp: 100000000 },
      ],
      swapRoutes: [{ venue: "V1" as const, path: `0x${"0000000000000000000000000000000000001549"}${odd.slice(2)}`, minRate: 0 }],
    };
    const { container } = render(<AgentView detail={AgentDetailSchema.parse({ ...demoAgent, rules })} />);
    const text = container.textContent ?? "";
    expect(text).toContain("0.0.7777777: at most 1500000 base units a day, 500000 base units per operation; above 250000 base units, only once the owner approves that exact spend");
    expect(text).toContain("WHBAR: at most 2.50 a day, 1.00 per operation");
    expect(text).toContain("May swap only: USDC (SaucerSwap test) → 0.0.7777777 on SaucerSwap V1.");
    expect(text).not.toContain("0.0.7777777: at most 1.50");
  });
});
