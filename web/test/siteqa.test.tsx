/**
 * What the site check in a real browser found (desktop and phone, light and dark), kept as
 * behaviors: the pending swap first, the threshold order's rules in words, the Sentinel as an
 * account, a heading on every state, named scrollable blocks, copy buttons a screen reader
 * understands, and demo times that read as recent.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgentDetailSchema, FleetResponseSchema, type AgentDetail } from "@am/sdk";
import { SkillDetailSchema } from "@am/api/schemas";
import { DEMO_UPDATED, createDemoClient, demoAgent, demoOrderAgent, demoSentinel, shiftDates } from "../src/api/demo.ts";
import { CodeBlock, CopyButton } from "../src/components/ui.tsx";
import { ApiContext } from "../src/hooks.ts";
import { AgentPage, AgentView } from "../src/pages/Agent.tsx";
import { ProofsPage } from "../src/pages/Proofs.tsx";
import { SkillPage } from "../src/pages/Skill.tsx";
import { fakeClient } from "./fakeClient.ts";

const headings = (): string[] => [...document.querySelectorAll("h1, h2")].map((h) => h.textContent ?? "");

describe("the agent page, as the browser check found it", () => {
  it("puts a swap waiting for the owner first, on its exact route", () => {
    render(<AgentView detail={AgentDetailSchema.parse(demoOrderAgent)} />);
    const order = headings();
    const waiting = order.indexOf("Waiting for the owner's approval");
    expect(waiting).toBeGreaterThan(0);
    expect(waiting).toBeLessThan(order.indexOf("Today's spend against its caps"));
    expect(document.body.textContent).toContain(
      "Request 7: one swap of 2.00 USDC: USDC (SaucerSwap test) → WHBAR on SaucerSwap V2 (pool fee 0.30 %), at least 39.10 WHBAR out.",
    );
    expect(screen.getByText("waiting for the owner")).toBeTruthy();
  });

  it("keeps a settled request at the end, under its usual title", () => {
    const detail: AgentDetail = AgentDetailSchema.parse({ ...demoOrderAgent, approvals: [{ ...demoOrderAgent.approvals[0]!, status: "executed" }] });
    render(<AgentView detail={detail} />);
    const order = headings();
    expect(order).not.toContain("Waiting for the owner's approval");
    expect(order.indexOf("Large spends and the owner's approval")).toBeGreaterThan(order.indexOf("Journal"));
  });

  it("says the threshold order's soft limit and that it buys no AI decision", () => {
    render(<AgentView detail={AgentDetailSchema.parse(demoOrderAgent)} />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("at most 2.00 a day, 2.00 per operation; above 1.00, only once the owner approves that exact spend");
    expect(text).toContain("No top-up: it buys no AI decision.");
    expect(text).not.toContain("at most 0.00 USDC a day");
    // Its reference price and trigger, as the panel says them, with the born message on HashScan.
    expect(text).toContain("Reference 0.0506 USD at its start; buys at 0.0500 USD or under.");
  });

  it("names the Sentinel of a vault by its account, linked to HashScan, not as a 40-digit address", () => {
    render(<AgentView detail={AgentDetailSchema.parse(demoOrderAgent)} />);
    const link = screen.getByText("0.0.7019601").closest("a");
    expect(link?.getAttribute("href")).toBe("https://hashscan.io/testnet/account/0.0.7019601");
    expect(document.body.textContent).not.toContain("0x00000000000000000000000000000000006b1c51");
  });

  it("shows a non long-zero Sentinel address short, with a copy button", () => {
    const guardian = "0x5b38da6a701c568545dcfcb03fcb875f56beddc4";
    const detail = AgentDetailSchema.parse({ ...demoOrderAgent, rules: { ...demoOrderAgent.rules!, guardian } });
    render(<AgentView detail={detail} />);
    expect(screen.getByText("0x5b38…ddc4")).toBeTruthy();
    expect(screen.getByRole("button", { name: `Copy: ${guardian}` })).toBeTruthy();
  });

  it("does not speak of caps for the Sentinel, which spends nothing", () => {
    render(<AgentView detail={AgentDetailSchema.parse(demoSentinel)} />);
    expect(headings()).toContain("What it spends");
    expect(headings()).not.toContain("Today's spend against its caps");
  });
});

describe("every state of a page has its heading", () => {
  const notDeployed = async () => ({ kind: "not-deployed" as const, message: "Not deployed yet.", missing: ["deployments/hedera-testnet.json"] });

  it("on the proofs, a skill and an agent before anything is deployed", async () => {
    const client = fakeClient({ machines: notDeployed, skill: notDeployed, agent: notDeployed });
    for (const [page, title] of [
      [<ProofsPage key="p" />, "Machines verified on Hedera"],
      [<SkillPage key="s" id="video-cut" />, "video-cut"],
      [<AgentPage key="a" name="dca-1" owner="0.0.7019100" />, "dca-1"],
    ] as const) {
      const { unmount } = render(<ApiContext.Provider value={client}>{page}</ApiContext.Provider>);
      expect(await screen.findByText("Not deployed yet")).toBeTruthy();
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(title);
      unmount();
    }
  });
});

describe("the small pieces", () => {
  it("a scrollable code block takes the focus and has a name", () => {
    render(<CodeBlock text={"{\n  \"a\": 1\n}"} label="The OpenCode settings" />);
    const block = screen.getByRole("region", { name: "The OpenCode settings" });
    expect(block.tagName).toBe("PRE");
    expect(block.getAttribute("tabindex")).toBe("0");
  });

  it("a copy button names a short value, keeps its label for a long block, and announces the copy", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const long = "x".repeat(200);
    render(
      <>
        <CopyButton text="0x84dbe720" />
        <CopyButton text={long} label="Copy the settings" />
      </>,
    );
    expect(screen.getByRole("button", { name: "Copy: 0x84dbe720" })).toBeTruthy();
    const settings = screen.getByRole("button", { name: "Copy the settings" });
    await act(async () => {
      fireEvent.click(settings);
    });
    expect(writeText).toHaveBeenCalledWith(long);
    expect(screen.getAllByRole("status").some((s) => s.textContent === "Copied")).toBe(true);
  });
});

describe("demo times", () => {
  it("are moved so that the newest reads as now, and still fit the formats", async () => {
    const now = Date.parse("2027-01-10T12:00:00Z");
    const client = createDemoClient({ now });
    const fleet = await client.fleet("0.0.7019100");
    if (fleet.kind !== "ok") throw new Error("no fleet");
    FleetResponseSchema.parse(fleet.data);
    expect(fleet.data.updatedAt).toBe("2027-01-10T12:00:00Z");
    const agent = await client.agent("order-1", "0.0.7019100");
    if (agent.kind !== "ok") throw new Error("no agent");
    const parsed = AgentDetailSchema.parse(agent.data);
    const delta = (now - Date.parse(DEMO_UPDATED)) / 1000;
    expect(parsed.rules!.endsAt).toBe(demoOrderAgent.rules!.endsAt + delta);
    expect(Date.parse(parsed.approvals[0]!.expiresAt) - now).toBe(Date.parse(demoOrderAgent.approvals[0]!.expiresAt) - Date.parse(DEMO_UPDATED));
    const skill = await client.skill("trapped-demo");
    if (skill.kind !== "ok") throw new Error("no skill");
    expect(SkillDetailSchema.parse(skill.data).status).toBe("flagged");
  });

  it("stay fixed for the tests (no `now`), and the data itself is never changed", async () => {
    const before = JSON.stringify(demoAgent);
    const moved = shiftDates(demoAgent, 86_400_000);
    expect(moved.updatedAt).toBe("2026-12-06T08:21:30Z");
    expect(JSON.stringify(demoAgent)).toBe(before);
    const fixed = await createDemoClient().agent("dca-1", "0.0.7019100");
    expect(fixed.kind === "ok" && fixed.data.updatedAt).toBe(DEMO_UPDATED);
  });
});
