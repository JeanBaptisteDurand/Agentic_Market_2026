/**
 * Red team, goal 2, "What remains" 3: a token the site does not know is shown with its id next to
 * its symbol everywhere the site shows a budget, a cap or an approval (anyone can create a token
 * and choose its symbol; an anagram such as `UCSD` passes the indexer's list of refused names).
 * The tokens the product uses keep their symbol alone.
 */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AgentDetailSchema, FleetResponseSchema, type AgentDetail, type FleetResponse } from "@am/sdk";
import { demoAgent, demoFleet, demoOrderAgent } from "../src/api/demo.ts";
import { tokenUnit } from "../src/lib/tokens.ts";
import { AgentView } from "../src/pages/Agent.tsx";
import { FleetView } from "../src/pages/Agents.tsx";

const ODD = "0.0.7777777";

describe("an unknown token shows its id next to its symbol (goal 2, What remains 3)", () => {
  it("tokenUnit: the symbol alone for the product's tokens, symbol and id for any other, the id once when the indexer already showed it", () => {
    expect(tokenUnit("0.0.5449", "USDC")).toBe("USDC");
    expect(tokenUnit("0.0.429274", "USDC")).toBe("USDC");
    expect(tokenUnit("0.0.15058", "WHBAR")).toBe("WHBAR");
    expect(tokenUnit(ODD, "UCSD")).toBe(`UCSD (${ODD})`);
    // a known symbol on an unknown id is exactly the impersonation: the id is shown
    expect(tokenUnit(ODD, "USDC")).toBe(`USDC (${ODD})`);
    expect(tokenUnit(ODD, ODD)).toBe(ODD);
    expect(tokenUnit(undefined, "UCSD")).toBe("UCSD (token id not given)");
  });

  it("the agent page: the budget's meter and an approval (amount in and output) name the unknown token with its id", () => {
    const budget = demoAgent.budget!;
    const odd: AgentDetail = {
      ...demoOrderAgent,
      budget: { ...budget, tokens: [{ ...budget.tokens[0]!, tokenId: ODD, symbol: "UCSD", spentToday: "1.00", dailyCap: "5.00" }] },
      approvals: [
        { ...demoOrderAgent.approvals[0]!, tokenId: ODD, symbol: "UCSD", swap: { ...demoOrderAgent.approvals[0]!.swap!, tokenIn: ODD, tokenOut: "0.0.8888888", symbolOut: "HBARX" } },
        { id: "8", amount: "3.00", symbol: "UCSD", expiresAt: "2026-12-05T09:12:40.000Z", status: "pending", action: "pay" },
      ],
    };
    const { container } = render(<AgentView detail={AgentDetailSchema.parse(odd)} />);
    const text = container.textContent ?? "";
    expect(text).toContain(`1.00 of 5.00 UCSD (${ODD})`);
    expect(text).toContain(`one swap of 2.00 UCSD (${ODD})`);
    expect(text).toContain("39.10 HBARX (0.0.8888888)");
    expect(text).toContain("a payment of 3.00 UCSD (token id not given)");
  });

  it("the agents list: the first budget line names the unknown token with its id; the product's tokens stay as they are", () => {
    const first = demoFleet.agents[0]!;
    const fleet: FleetResponse = { ...demoFleet, agents: [{ ...first, budget: { ...first.budget!, tokens: [{ ...first.budget!.tokens[0]!, tokenId: ODD, symbol: "UCSD" }] } }] };
    const odd = render(<FleetView fleet={FleetResponseSchema.parse(fleet)} />);
    expect(odd.container.textContent).toMatch(new RegExp(`of [0-9.]+ UCSD \\(${ODD.replace(/\./g, "\\.")}\\)`));
    odd.unmount();
    const plain = render(<FleetView fleet={FleetResponseSchema.parse(demoFleet)} />);
    expect(plain.container.textContent).toMatch(/of [0-9.]+ USDC today/);
    expect(plain.container.textContent).not.toContain("(0.0.5449)");
  });
});
