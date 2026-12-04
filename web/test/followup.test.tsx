/**
 * After the contracts review: a swap approval shown as one swap on the exact route and minimum
 * output the agent asked for; the Sentinel (no vault, `watching`); `pausedBy`. On-chain strings
 * are rendered as text, and links are built only from validated ids.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AgentDetailSchema, FleetResponseSchema, type AgentDetail } from "@am/sdk";
import { SkillDetailSchema } from "@am/api/schemas";
import { demoAgent, demoFleet, demoSkillDetail } from "../src/api/demo.ts";
import { SkillView } from "../src/pages/Skill.tsx";
import { AgentView } from "../src/pages/Agent.tsx";
import { FleetView } from "../src/pages/Agents.tsx";

const PATH_V2 = "0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2";
const PATH_V1 = "0x00000000000000000000000000000000000015490000000000000000000000000000000000003ad2";

const sentinel: AgentDetail = AgentDetailSchema.parse({
  ...demoAgent,
  name: "sentinel-1",
  template: "Sentinel",
  aiModel: null,
  account: "0.0.7019601",
  vault: null,
  journalTopic: "0.0.7019602",
  ordersTopic: "0.0.7019603",
  erc8004AgentId: null,
  budget: { tokens: [], aiSpentToday: null, topUpDailyCap: null, hbarBalance: "25.00" },
  policyHash: undefined,
  isStopped: undefined,
  watching: ["dca-1"],
  rules: null,
  rulesHash: null,
  approvals: [],
  links: { ...demoAgent.links, vault: null, identity: null, orders: "https://hashscan.io/testnet/topic/0.0.7019603", journal: "https://hashscan.io/testnet/topic/0.0.7019602" },
});

describe("a swap approval on the agent page", () => {
  it("is one swap on the exact route, with its minimum output and status", () => {
    const detail = AgentDetailSchema.parse({
      ...demoAgent,
      approvals: [
        {
          id: "4",
          amount: "1.50",
          symbol: "USDC",
          expiresAt: "2026-12-05T09:16:30.000Z",
          status: "pending",
          tokenId: "0.0.5449",
          action: "swap",
          swap: { venue: "V2", path: PATH_V2, tokenIn: "0.0.5449", tokenOut: "0.0.15058", symbolOut: "WHBAR", minimumOut: "29.00" },
        },
        { id: "3", amount: "2.00", symbol: "USDC", expiresAt: "2026-12-05T07:16:30.000Z", status: "expired", tokenId: "0.0.5449", action: "swap", swap: { venue: "V1", path: PATH_V1, tokenIn: "0.0.5449", tokenOut: "0.0.15058", symbolOut: "WHBAR", minimumOut: "0.00000001" } },
        // An older indexer's row: no action, no swap.
        { id: "2", amount: "3.00", symbol: "USDC", expiresAt: "2026-12-05T06:16:30.000Z", status: "executed" },
        // A swap request whose route the indexer has not read yet (no LargeSwapRequested seen).
        { id: "5", amount: "1.20", symbol: "USDC", expiresAt: "2026-12-05T09:30:30.000Z", status: "pending", tokenId: "0.0.5449", action: "swap" },
      ],
    });
    const { container } = render(<AgentView detail={detail} />);
    const text = container.textContent ?? "";
    expect(text).toContain("Request 4: one swap of 1.50 USDC: USDC (SaucerSwap test) → WHBAR on SaucerSwap V2 (pool fee 0.30 %), at least 29.00 WHBAR out.");
    expect(text).toContain("waiting for the owner");
    expect(text).toContain("Request 3: one swap of 2.00 USDC: USDC (SaucerSwap test) → WHBAR on SaucerSwap V1, at least 0.00000001 WHBAR out.");
    // no token id on that old row: the symbol alone cannot be checked, so the page says so (red team goal 2)
    expect(text).toContain("Request 2: 3.00 USDC (token id not given).");
    expect(text).toContain("Request 5: one swap of 1.20 USDC (its route is not read yet; the owner's dialog shows it).");
    expect(screen.getByText("done")).toBeTruthy();
  });

  it("renders an on-chain symbol as text, never as HTML", () => {
    const detail = AgentDetailSchema.parse({
      ...demoAgent,
      approvals: [
        {
          id: "9",
          amount: "1.00",
          symbol: "USDC",
          expiresAt: "2026-12-05T09:16:30.000Z",
          status: "pending",
          action: "swap",
          swap: { venue: "V2", path: PATH_V2, tokenIn: "0.0.5449", tokenOut: "0.0.7777777", symbolOut: "<img src=x>", minimumOut: "1.00" },
        },
      ],
    });
    const { container } = render(<AgentView detail={detail} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("1.00 <img src=x> (0.0.7777777) out");
    // A token the product knows is named by the sdk's table, whatever symbol came with it.
    const known = AgentDetailSchema.parse({ ...detail, approvals: [{ ...detail.approvals[0]!, swap: { ...detail.approvals[0]!.swap!, tokenOut: "0.0.15058" } }] });
    const again = render(<AgentView detail={known} />);
    expect(again.container.querySelector("img")).toBeNull();
    expect(again.container.textContent).toContain("1.00 WHBAR out");
  });
});

describe("the Sentinel", () => {
  it("has a page without a vault: it spends nothing, watches dca-1 (a link to its page), and has no rules hash", () => {
    const { container } = render(<AgentView detail={sentinel} />);
    const text = container.textContent ?? "";
    expect(text).toContain("It spends nothing: it has no vault, no allowance and buys no AI decision.");
    expect(text).toContain("25.00 HBAR");
    expect(text).toContain("A Sentinel has no vault and no budget.");
    expect(text).not.toContain("Rules hash");
    expect(text).not.toContain("No rules published.");
    const watched = [...container.querySelectorAll("a")].filter((a) => a.textContent === "dca-1");
    expect(watched.length).toBeGreaterThan(0);
    for (const a of watched) expect(a.getAttribute("href")).toBe(`/agents/dca-1?owner=${demoAgent.owner}`);
  });

  it("is listed as watching its agents, and an agent it paused says so", () => {
    const row = { ...sentinel, watching: ["dca-1"] };
    const fleet = FleetResponseSchema.parse({
      ...demoFleet,
      agents: [{ ...demoFleet.agents[0]!, state: "paused", pausedBy: "sentinel" }, row],
    });
    const { container } = render(<FleetView fleet={fleet} />);
    const text = container.textContent ?? "";
    expect(text).toContain("Sentinel · watching dca-1");
    expect(text).toContain("No vault: it spends nothing, it can only pause.");
    expect(text).toContain("by the Sentinel");
  });
});

describe("the skill page after CreatorSet", () => {
  it("says the platform gave the id to another creator, and that published versions keep theirs", () => {
    const skill = SkillDetailSchema.parse({
      ...demoSkillDetail,
      idReassigned: { creator: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4", previous: null, at: "2026-12-05T08:00:00.000Z", link: "https://hashscan.io/testnet/transaction/1796457600.000000000" },
    });
    const { container } = render(<SkillView skill={skill} />);
    expect(container.textContent).toContain("The platform gave the id video-cut to 0x5b38da6a701c568545dcfcb03fcb875f56beddc4: only that address can publish its next version.");
    expect(container.textContent).toContain("Versions already published keep their creator.");
    const none = render(<SkillView skill={SkillDetailSchema.parse(demoSkillDetail)} />);
    expect(none.container.textContent).not.toContain("gave the id");
  });
});
