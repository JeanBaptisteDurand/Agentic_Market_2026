import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentsJsonSchema,
  type FleetAgent,
  FleetAgentSchema,
  type FleetLaunchOutput,
  decodeHcsMessage,
  FLEET_SPEND_TOOLS,
  OrderMessageSchema,
  rulesHashOfText,
  toLongZeroAddress,
  type JournalMessage,
  type OrderMessage,
} from "@am/sdk";
import { keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import { createFleetTools, describeSwap, journalRow } from "../tools.ts";
import { AGENT, AGENT_ACCOUNT, fakeFleet, HOST, OWNER_ACCOUNT, SWAP_TERMS, VAULT, VAULT_ID, type FakeFleet } from "./fakes.ts";

const SENTENCE = "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week";

async function planned(f: FakeFleet, sentence = SENTENCE) {
  const tools = createFleetTools(f.deps);
  const plan = await tools.call("fleet_plan", { instruction: sentence });
  if (!plan.ok || !("draft" in plan)) throw new Error(`plan failed: ${JSON.stringify(plan)}`);
  return { tools, draft: plan.draft };
}

async function launched(f: FakeFleet) {
  const { tools, draft } = await planned(f);
  const out = await tools.call("fleet_launch", { draftId: draft.draftId });
  if (!out.ok) throw new Error(`launch failed: ${JSON.stringify(out)}`);
  return { tools, out: out as Extract<FleetLaunchOutput, { ok: true }> };
}

const orders = (f: FakeFleet, topicId: string): OrderMessage[] =>
  (f.topics.get(topicId) ?? []).map((m) => {
    const d = decodeHcsMessage(OrderMessageSchema, m.bytes);
    if (!d.ok) throw new Error(d.reason);
    return d.message;
  });

describe("fleet_plan", () => {
  it("transcribes the sentence into the demo rules and total budget, and signs nothing", async () => {
    const f = fakeFleet();
    const { draft } = await planned(f);
    expect(draft).toMatchObject({
      draftId: "draft-7f3a9c",
      template: "Smart DCA+",
      aiModel: "DeepSeek V4.1 Flash",
      maxPerOperation: "0.50",
      dailyCap: "2.00",
      days: 7,
      budgetUsdc: "14",
      budgetAiUsdc: "2.80",
      budgetHbar: "25",
    });
    // The price floor: half of what each pool gives now for 0.50 USDC (red team goal 6), the lower one said.
    expect(draft.summary).toBe("Draft: Smart DCA+ · 0.50/trade · 2.00/day · 7 days · total budget 14 USDC + 2.80 USDC AI (24/day × 0.015) + 25 HBAR · floor ≥ 0.1973 HBAR/USDC");
    expect(draft.rules).toMatchObject({
      template: "smart-dca-plus",
      tokens: [
        { token: "0x0000000000000000000000000000000000001549", dailyCap: 2_000_000, maxPerOp: 500_000 },
        { token: "0x0000000000000000000000000000000000068cda", dailyCap: 400_000, maxPerOp: 400_000 },
      ],
      topUpDailyCap: 400_000,
      recipients: [],
      routerV2: "0x0000000000000000000000000000000000159398",
      routerV1: "0x0000000000000000000000000000000000004b40",
      guardian: "0x0000000000000000000000000000000000000000",
      swapRoutes: [
        // 21.190403 WHBAR (V2) and 19.734684 (V1) for 0.50 USDC, halved, × 1e18 per base unit in
        { venue: "V2", path: "0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2", minRate: "21190403000000000000" },
        { venue: "V1", path: "0x00000000000000000000000000000000000015490000000000000000000000000000000000003ad2", minRate: "19734684000000000000" },
      ],
    });
    expect(f.quotes).toEqual([{ venue: "V2", amountIn: 500_000n }, { venue: "V1", amountIn: 500_000n }]);
    expect(f.opened).toEqual([]);
    expect(f.ops).toEqual([]);
    expect(f.confirmRequests).toEqual([]);
  });

  it("never recommends: a question about what to buy is answered by our rule", async () => {
    const f = fakeFleet();
    const tools = createFleetTools(f.deps);
    for (const q of ["What should I buy?", "which token should I invest in", "recommend me a coin", "Should I buy HBAR now?"]) {
      const out = await tools.call("fleet_plan", { instruction: q });
      expect(out).toMatchObject({ ok: false, error: { code: "no-recommendation" } });
    }
  });

  it("reads the period, the duration and the per-trade cap, and refuses what is not delivered", async () => {
    const f = fakeFleet();
    const tools = createFleetTools(f.deps);
    const fast = await tools.call("fleet_plan", { instruction: "buy HBAR every 10 minutes, 0.25 USDC per trade, max 5 USDC a day, for 3 days" });
    expect(fast).toMatchObject({ ok: true, draft: { maxPerOperation: "0.25", dailyCap: "5.00", days: 3, budgetUsdc: "15", budgetAiUsdc: "7.14" } });
    expect(await tools.call("fleet_plan", { instruction: "sell my HBAR if it drops 5%" })).toMatchObject({ ok: false, error: { code: "not-supported" } });
    expect(await tools.call("fleet_plan", { instruction: "hello" })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    expect(await tools.call("fleet_plan", { instruction: "x", extra: 1 })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
  });
});

describe("fleet_launch", () => {
  it("asks for the total budget, then follows the launch order: vault, allowances, orders, birth, HBAR, registration", async () => {
    const f = fakeFleet();
    const { out } = await launched(f);
    expect(f.confirmRequests).toHaveLength(1);
    expect(f.confirmRequests[0]!.requiredField).toEqual({ kind: "type-exact", name: "totalBudget", title: "Type the total budget to confirm (14)", mustEqual: "14" });
    expect(f.confirmRequests[0]!.message).toMatch(/Funds stay in your account; the vault can only pull what these rules allow\./);
    const sequence = f.ops.map((o) => (o.fn ? `${o.op}:${o.fn}` : o.op));
    expect(sequence).toEqual([
      "createVault",
      "callContract:associateTokens",
      "approveAllowances",
      "createTopic",
      "submitMessage",
      "host.launch",
      "sendHbar",
      "host.activate",
      "callContract:registerAgent",
    ]);
    const allowances = f.ops.find((o) => o.op === "approveAllowances")!.args;
    expect(allowances).toEqual([VAULT_ID, [{ tokenId: "0.0.5449", amount: 14_000_000n }, { tokenId: "0.0.429274", amount: 2_800_000n }]]);
    expect(f.ops.find((o) => o.op === "sendHbar")!.args).toEqual([AGENT, 2_500_000_000n]);
    expect(f.opened).toEqual([OWNER_ACCOUNT]);
    expect(out.agent).toMatchObject({ id: "dca-1", template: "Smart DCA+", templateId: "smart-dca-plus", account: AGENT_ACCOUNT, vault: VAULT_ID, vaultAddress: VAULT, journalTopic: "0.0.9001" });
    expect(out.stepLinks).toHaveLength(5);
    expect(out.message).toMatch(/Launched dca-1: Smart DCA\+ · vault 0\.0\.7019502 · account 0\.0\.7019501 · ERC-8004 #212/);
  });

  it("publishes rulesJson whose keccak256 is the hash given to the vault, and registers the host's certificate", async () => {
    const f = fakeFleet();
    await launched(f);
    const cfg = f.ops.find((o) => o.op === "createVault")!.args[1] as { rulesHash: string; endsAt: bigint };
    const ordersTopic = f.ops.find((o) => o.op === "submitMessage")!.args[0] as string;
    const [setRules] = orders(f, ordersTopic);
    if (setRules?.type !== "set-rules") throw new Error("the first order must be set-rules");
    expect(keccak256(new TextEncoder().encode(setRules.rulesJson))).toBe(cfg.rulesHash);
    expect(rulesHashOfText(setRules.rulesJson)).toBe(setRules.rulesHash);
    expect(JSON.parse(setRules.rulesJson).endsAt).toBe(Number(cfg.endsAt));
    const launch = f.launches[0] as { rulesJson: string; vault: string; ordersTopic: string };
    expect(launch.rulesJson).toBe(setRules.rulesJson);
    expect(launch.vault).toBe(VAULT);
    expect(launch.ordersTopic).toBe(ordersTopic);
    const registered = f.ops.find((o) => o.fn === "registerAgent")!.args[1] as { agent: string; vault: string; rulesHash: string };
    expect([registered.agent.toLowerCase(), registered.vault.toLowerCase(), registered.rulesHash]).toEqual([AGENT, VAULT, cfg.rulesHash]);
  });

  it("writes agents.json with mode 0600, public data only", async () => {
    const f = fakeFleet();
    await launched(f);
    const path = join(f.configDir, "agents.json");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const file = AgentsJsonSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    expect(file.owner).toBe(OWNER_ACCOUNT);
    expect(file.agents.map((a) => a.id)).toEqual(["dca-1"]);
    expect(readFileSync(path, "utf8")).not.toContain("ab".repeat(32));
  });

  it("never signs with the init wallet, and refuses without an owner wallet", async () => {
    const f = fakeFleet({ withOwner: false });
    writeFileSync(join(f.configDir, "wallet.json"), JSON.stringify({ accountId: "0.0.1", privateKey: "cd".repeat(32) }), { mode: 0o600 });
    const { tools, draft } = await planned(f);
    expect(await tools.call("fleet_launch", { draftId: draft.draftId })).toMatchObject({ ok: false, error: { code: "owner-wallet-missing" } });
    expect(f.opened).toEqual([]);
    expect(f.confirmRequests).toEqual([]);
  });

  it("refuses an unknown or expired draft", async () => {
    const f = fakeFleet();
    const { tools, draft } = await planned(f);
    expect(await tools.call("fleet_launch", { draftId: "draft-000000" })).toMatchObject({ ok: false, error: { code: "unknown-draft" } });
    f.advance(25 * 3600 * 1000);
    expect(await tools.call("fleet_launch", { draftId: draft.draftId })).toMatchObject({ ok: false, error: { code: "draft-expired" } });
  });

  it("refuses an owner group-readable owner.json", async () => {
    const f = fakeFleet();
    const { tools, draft } = await planned(f);
    const path = join(f.configDir, "owner.json");
    const { chmodSync } = await import("node:fs");
    chmodSync(path, 0o644);
    const out = await tools.call("fleet_launch", { draftId: draft.draftId });
    expect(out).toMatchObject({ ok: false, error: { code: "owner-wallet-missing" } });
    expect(JSON.stringify(out)).not.toContain("ab".repeat(32));
  });
});

describe("I15: every spending tool refuses when the dialog does not confirm", () => {
  const answers = [
    { answer: false as const, code: "confirmation-declined" },
    { answer: { confirmed: false as const, reason: "invalid" as const }, code: "confirmation-invalid" },
    { answer: { confirmed: false as const, reason: "unsupported" as const }, code: "confirmation-unsupported" },
    { answer: "throw" as const, code: "confirmation-unsupported" },
  ];

  for (const { answer, code } of answers) {
    it(`${JSON.stringify(answer)} → ${code}, nothing signed`, async () => {
      // An agent exists (launched with a confirming dialog), then the dialog stops confirming.
      let confirming = true;
      const f = fakeFleet({
        confirm: async () => {
          if (confirming) return true;
          if (answer === "throw") throw new Error("this host has no elicitation");
          return answer;
        },
      });
      const { tools } = await launched(f);
      const second = await tools.call("fleet_plan", { instruction: SENTENCE });
      if (!second.ok || !("draft" in second)) throw new Error("plan failed");
      confirming = false;
      const before = f.ops.length;
      const calls: Record<(typeof FLEET_SPEND_TOOLS)[number], unknown> = {
        fleet_launch: { draftId: second.draft.draftId },
        fleet_topup: { agent: "dca-1" },
        fleet_test_vault: { agent: "dca-1" },
        fleet_approve: { agent: "dca-1", id: "3" },
      };
      for (const name of FLEET_SPEND_TOOLS) {
        const out = await tools.call(name, calls[name]);
        expect(out, name).toMatchObject({ ok: false, error: { code } });
      }
      expect(f.ops.length).toBe(before);
    });
  }
});

describe("orders: pause, resume, stop", () => {
  it("pause calls the vault and writes the order with no dialog; resume asks first (it lets the agent spend again)", async () => {
    const f = fakeFleet();
    const { tools, out } = await launched(f);
    const asked = f.confirmRequests.length;
    const paused = await tools.call("fleet_pause", { agent: "dca-1" });
    expect(paused).toMatchObject({ ok: true, agent: "dca-1", state: "paused", message: "Paused · HCS ✓ · vault ✓" });
    expect(f.vaults.get(VAULT)!.paused).toBe(true);
    expect(f.confirmRequests.length).toBe(asked);
    const resumed = await tools.call("fleet_resume", { agent: "dca-1" });
    expect(resumed).toMatchObject({ ok: true, state: "running" });
    expect(f.confirmRequests.length).toBe(asked + 1);
    expect(f.confirmRequests.at(-1)!.requiredField).toEqual({ kind: "checkbox", name: "confirm", title: "I confirm: resume dca-1" });
    expect(orders(f, out.agent.ordersTopic).map((o) => o.type)).toEqual(["set-rules", "pause", "resume"]);
  });

  it("stop kills the vault and, when asked, sets both allowances to 0", async () => {
    const f = fakeFleet();
    const { tools, out } = await launched(f);
    const stopped = await tools.call("fleet_stop", { agent: "dca-1", zeroAllowances: true });
    expect(stopped).toMatchObject({ ok: true, state: "stopped", allowancesZeroed: true, message: "Stopped · HCS ✓ · vault ✓ · allowances set to 0" });
    expect(f.vaults.get(VAULT)!.killed).toBe(true);
    expect(f.allowances.get(`${VAULT_ID}|0.0.5449`)).toBe(0n);
    expect(f.allowances.get(`${VAULT_ID}|0.0.429274`)).toBe(0n);
    expect(orders(f, out.agent.ordersTopic).at(-1)).toEqual({ v: 1, type: "stop", zeroAllowances: true });
    expect(await tools.call("fleet_resume", { agent: "dca-1" })).toMatchObject({ ok: false, error: { code: "agent-stopped" } });
    expect(await tools.call("fleet_topup", { agent: "dca-1" })).toMatchObject({ ok: false, error: { code: "agent-stopped" } });
  });

  it("refuses an unknown agent", async () => {
    const f = fakeFleet();
    const tools = createFleetTools(f.deps);
    expect(await tools.call("fleet_pause", { agent: "dca-9" })).toMatchObject({ ok: false, error: { code: "unknown-agent" } });
  });
});

describe("fleet_topup", () => {
  it("proposes one more day of each cap when the panel sends only the agent, then raises the allowances", async () => {
    const f = fakeFleet();
    const { tools } = await launched(f);
    const out = await tools.call("fleet_topup", { agent: "dca-1" });
    expect(f.confirmRequests.at(-1)!.requiredField.kind).toBe("checkbox");
    expect(f.confirmRequests.at(-1)!.message).toMatch(/14\.00 → 16\.00/);
    expect(out).toMatchObject({ ok: true, allowances: [{ tokenId: "0.0.5449", previous: "14.00", current: "16.00" }, { tokenId: "0.0.429274", previous: "2.80", current: "3.20" }], hbarSent: null });
    // Each allowance names the one transaction that raised both, on HashScan testnet, without @.
    if (!out.ok || !("hbarLink" in out)) throw new Error("expected a top-up");
    const link = out.allowances[0]!.link;
    expect(link).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\/[^@]+$/);
    expect(out.allowances.every((a) => a.link === link)).toBe(true);
    expect(out.hbarLink).toBeNull();
    expect(out.message).toBe("Topped up dca-1: 2 changes signed · allowances ✓");
    // The panel draws `vault` (the allowance transaction) and `links` (each transaction once).
    expect(out.vault).toBe(link);
    expect(out.links).toEqual([link]);
  });

  it("names the allowance transaction and the HBAR transfer, each with its HashScan link", async () => {
    const f = fakeFleet();
    const { tools } = await launched(f);
    const out = await tools.call("fleet_topup", { agent: "dca-1", saucerUsdc: "1", hbar: "5" });
    if (!out.ok || !("hbarLink" in out)) throw new Error("expected a top-up");
    const links = [...out.allowances.map((a) => a.link), out.hbarLink];
    expect(links).toHaveLength(2);
    expect(links[0]).not.toBe(links[1]);
    for (const l of links) expect(l).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\/[^@]+$/);
    expect(out.message).toBe("Topped up dca-1: 2 changes signed · allowances ✓ · HBAR ✓");
    // Through the sdk's output schema: the allowance transaction as `vault`, both in `links`, in order.
    expect(out.vault).toBe(links[0]);
    expect(out.links).toEqual(links);
  });

  it("sends HBAR when asked", async () => {
    const f = fakeFleet();
    const { tools } = await launched(f);
    const out = await tools.call("fleet_topup", { agent: "dca-1", hbar: "5" });
    expect(out).toMatchObject({ ok: true, allowances: [], hbarSent: "5", hbarLink: expect.stringMatching(/^https:\/\/hashscan\.io\/testnet\/transaction\//), message: "Topped up dca-1: 1 change signed · HBAR ✓" });
    // No allowance raised: no vault proof; the HBAR transfer is the one link.
    if (!out.ok || !("hbarLink" in out)) throw new Error("expected a top-up");
    expect(out.vault).toBeNull();
    expect(out.links).toEqual([out.hbarLink]);
    expect(f.ops.at(-1)).toEqual({ op: "sendHbar", args: [AGENT_ACCOUNT, 500_000_000n] });
  });
});

describe("fleet_test_vault", () => {
  it("writes the test-vault order and returns the vault's refusal with its HashScan link", async () => {
    const f = fakeFleet();
    const { tools, out } = await launched(f);
    // The host answers a few seconds later in the agent's journal.
    const originalSleep = f.deps.sleep;
    let answered = false;
    f.deps.sleep = async (ms) => {
      await originalSleep(ms);
      if (!answered) {
        answered = true;
        f.journal({ v: 1, type: "refusal", text: "Refused by vault: 200 > daily cap", op: "swap", txId: `${AGENT_ACCOUNT}-1796319700-000000000`, refusedBy: "vault", reason: "refused by vault: over daily cap", test: true, amount: "200000000", tokenId: "0.0.5449" });
      }
    };
    const result = await createFleetTools(f.deps).call("fleet_test_vault", { agent: "dca-1" });
    expect(f.confirmRequests.at(-1)!.message).toMatch(/This will try to spend 200 USDC from dca-1's vault, as a hacked agent would: the vault should refuse it on chain/);
    // the demo's rule: no line on screen says our own check was skipped (VIDEO § 5)
    expect(f.confirmRequests.at(-1)!.message).not.toMatch(/skip our own check/);
    expect(orders(f, out.agent.ordersTopic).at(-1)).toEqual({ v: 1, type: "test-vault", tokenId: "0.0.5449", amount: "200000000" });
    expect(result).toEqual({
      ok: true,
      agent: "dca-1",
      hcs: expect.stringMatching(/^https:\/\/hashscan\.io\/testnet\/transaction\//),
      vault: `https://hashscan.io/testnet/transaction/${AGENT_ACCOUNT}-1796319700-000000000`,
      outcome: "refused",
      refusedBy: "vault",
      reason: "refused by vault: over daily cap",
      message: "Refused by vault: 200 > daily cap",
    });
    void tools;
  });

  it("refuses, before any dialog, an amount the vault's rules allow (it would be a real swap)", async () => {
    const f = fakeFleet();
    const { tools, out } = await launched(f);
    const asked = f.confirmRequests.length;
    const ordersBefore = orders(f, out.agent.ordersTopic).length;
    // The fake vault: 0.50 per operation, 2.00 a day, 0.50 spent.
    expect(await tools.call("fleet_test_vault", { agent: "dca-1", amount: "0.5" })).toMatchObject({
      ok: false,
      error: { code: "invalid-input", message: expect.stringMatching(/allow 0\.5 USDC .*would be a real swap\. Choose more than 0\.5 USDC/) },
    });
    expect(f.confirmRequests.length).toBe(asked);
    expect(orders(f, out.agent.ordersTopic).length).toBe(ordersBefore);
    // Over the per-operation maximum: a real test.
    expect(await tools.call("fleet_test_vault", { agent: "dca-1", amount: "0.6" })).toMatchObject({ ok: true, outcome: "pending" });
  });

  it("says pending when the host does not answer in time", async () => {
    const f = fakeFleet();
    const { tools } = await launched(f);
    expect(await tools.call("fleet_test_vault", { agent: "dca-1", amount: "150" })).toMatchObject({ ok: true, outcome: "pending", vault: null });
  });
});

describe("fleet_logs and fleet_list", () => {
  it("returns the journal newest first, with reasons filtered and the AI model named", async () => {
    const f = fakeFleet();
    const { tools } = await launched(f);
    f.journal({
      v: 1,
      type: "decision",
      turn: 1,
      decision: "buy",
      amount: "500000",
      tokenId: "0.0.5449",
      venue: "saucerswap-v2",
      reason: "Price 3.1% below its 7-day average.",
      aiModel: "deepseek/deepseek-v4.1-flash-1017",
      aiReceiptHash: null,
      data: { chainlinkPrice: "0.05021" },
      text: "Buy 0.50 USDC of HBAR on V2",
    });
    f.journal({ v: 1, type: "action", op: "swap", txId: `${AGENT_ACCOUNT}-1796319700-000000001`, amountIn: "500000", tokenIn: "0.0.5449", amountOut: "21190403", tokenOut: "0.0.15058", venue: "saucerswap-v2", target: null, text: "Bought 0.21 HBAR for 0.50 USDC on V2" });
    const out = await tools.call("fleet_logs", { agent: "dca-1", limit: 5 });
    if (!out.ok || !("lines" in out)) throw new Error("logs failed");
    expect(out.lines.map((l) => l.decision)).toEqual(["Bought 0.21 HBAR for 0.50 USDC on V2", "Buy 0.50 USDC of HBAR on V2"]);
    expect(out.lines[1]).toMatchObject({ aiModel: "DeepSeek V4.1 Flash", reason: "Price 3.1% below its 7-day average.", type: "decision" });
    expect(out.lines[0]!.link).toBe(`https://hashscan.io/testnet/transaction/${AGENT_ACCOUNT}-1796319700-000000001`);
  });

  it("lists the owner's public account and agents, never a key", async () => {
    const f = fakeFleet();
    const { tools } = await launched(f);
    const out = await tools.call("fleet_list", {});
    expect(out).toMatchObject({ ok: true, owner: OWNER_ACCOUNT, agents: [{ id: "dca-1" }], launches: [] });
    expect(JSON.stringify(out)).not.toMatch(/ab{0}(?:ab){32}|privateKey/);
  });
});

describe("fleet_approve and fleet_status", () => {
  it("asks for the amount of the request, then signs approve(id)", async () => {
    const f = fakeFleet();
    const { tools } = await launched(f);
    const out = await tools.call("fleet_approve", { agent: "dca-1", id: "3" });
    expect(f.confirmRequests.at(-1)!.requiredField).toMatchObject({ kind: "type-exact", mustEqual: "1.5" });
    expect(out).toMatchObject({ ok: true, agent: "dca-1", id: "3", message: "Approved 1.5 USDC for 30 minutes" });
    expect(f.ops.at(-1)).toMatchObject({ fn: "approve", args: [VAULT_ID, 3n] });
    expect(await tools.call("fleet_approve", { agent: "dca-1", id: "4" })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    expect(f.confirmRequests.at(-1)!.message).toMatch(/one swap of 1\.5 USDC: USDC \(SaucerSwap\) → WHBAR on SaucerSwap V2 \(pool fee 0\.30 %\), at least 29 WHBAR out/);
  });

  it("refuses a large swap whose route and minimum output cannot be read, or are not the ones the vault holds", async () => {
    const f = fakeFleet();
    const { tools } = await launched(f);
    const before = f.confirmRequests.length;
    const reads = f.deps.reads!;
    const swapRequest = reads.swapRequest.bind(reads);
    reads.swapRequest = async () => null;
    expect(await tools.call("fleet_approve", { agent: "dca-1", id: "3" })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/cannot be read yet/) } });
    // A minimum output of 1 (a hostile agent) shown as 29 WHBAR would not match the vault's hash.
    reads.swapRequest = async (vault, id) => ({ ...(await swapRequest(vault, id))!, amountOutMin: 1n });
    expect(await tools.call("fleet_approve", { agent: "dca-1", id: "3" })).toMatchObject({ ok: false, error: { code: "invalid-input", message: expect.stringMatching(/not the ones the vault holds/) } });
    expect(f.confirmRequests.length).toBe(before);
    expect(f.ops.some((o) => o.fn === "approve")).toBe(false);
    expect(describeSwap({ ...SWAP_TERMS, amountOutMin: 1n })).toBe("USDC (SaucerSwap) → WHBAR on SaucerSwap V2 (pool fee 0.30 %), at least 0.00000001 WHBAR out");
    expect(describeSwap({ venue: 1, path: "0x00000000000000000000000000000000000015490000000000000000000000000000000000003ad2", amountOutMin: 5n })).toBe(
      "USDC (SaucerSwap) → WHBAR on SaucerSwap V1, at least 0.00000005 WHBAR out",
    );
  });

  it("refuses, before any signature, a replaced request, one over 1 hour old, one from a former agent", async () => {
    const f = fakeFleet();
    const { tools } = await launched(f);
    const before = f.confirmRequests.length;
    // Request 2 is older than the pending request 3 of the same action.
    expect(await tools.call("fleet_approve", { agent: "dca-1", id: "2" })).toMatchObject({ ok: false, error: { code: "invalid-input", message: expect.stringMatching(/replaced by a newer request/) } });
    const reads = f.deps.reads!;
    const request = reads.request.bind(reads);
    reads.request = async (vault, id) => ({ ...(await request(vault, id)), agent: "0x00000000000000000000000000000000000000aa" });
    expect(await tools.call("fleet_approve", { agent: "dca-1", id: "3" })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/former agent/) } });
    reads.request = request;
    f.advance(3_601_000);
    expect(await tools.call("fleet_approve", { agent: "dca-1", id: "3" })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/more than 1 hour old/) } });
    expect(f.confirmRequests.length).toBe(before);
    expect(f.ops.some((o) => o.fn === "approve")).toBe(false);
  });

  it("builds the status from the chain when the indexer is not there", async () => {
    const f = fakeFleet();
    const { tools } = await launched(f);
    f.journal({ v: 1, type: "born", name: "dca-1", template: "smart-dca-plus", aiModel: "deepseek/deepseek-v4.1-flash-1017", turnSeconds: 3600, certificate: (await f.deps.host!.launch({ name: "dca-1", template: "smart-dca-plus", vault: VAULT, rulesJson: "{}" })).agent.certificate, erc8004AgentId: "212" });
    const out = await tools.call("fleet_status", { agent: "dca-1" });
    expect(out).toMatchObject({ ok: true, agent: { name: "dca-1", state: "running", erc8004AgentId: "212", vault: VAULT_ID, budget: { tokens: [{ tokenId: "0.0.5449", spentToday: "0.50", dailyCap: "2.00", maxPerOperation: "0.50", allowanceLeft: "14.00" }], aiSpentToday: "0.09", topUpDailyCap: "0.40", hbarBalance: "24.00" } } });
    void HOST;
  });
});

describe("the Sentinel's launch", () => {
  it("has no vault nor allowance, and becomes the guardian of each watched vault with new rules on its orders topic", async () => {
    const f = fakeFleet();
    const { tools, out } = await launched(f);
    const dcaOrders = out.agent.ordersTopic;
    const plan = await tools.call("fleet_plan", { instruction: "Watch my agents: if prices look wrong or one of them spends too fast, pause it and tell me." });
    expect(plan).toMatchObject({ ok: true, draft: { template: "Sentinel", aiModel: null, budgetUsdc: "0", budgetAiUsdc: "0", budgetHbar: "25", maxPerOperation: "0" } });
    if (!plan.ok || !("draft" in plan)) throw new Error("plan failed");
    expect(plan.draft.summary).toMatch(/watches dca-1 · can only pause/);
    const before = f.ops.length;
    const launch = await tools.call("fleet_launch", { draftId: plan.draft.draftId });
    expect(launch, JSON.stringify(launch)).toMatchObject({ ok: true, agent: { id: "sentinel-1", templateId: "sentinel", vault: null, rulesHash: null } });
    expect(f.confirmRequests.at(-1)!.requiredField).toMatchObject({ kind: "type-exact", mustEqual: "25" });
    const sequence = f.ops.slice(before).map((o) => (o.fn ? `${o.op}:${o.fn}` : o.op));
    expect(sequence).toEqual(["createTopic", "host.launch", "sendHbar", "host.activate", "callContract:setGuardian", "submitMessage"]);
    const setGuardian = f.ops.slice(before).find((o) => o.fn === "setGuardian")!;
    const [newSetRules] = orders(f, dcaOrders).slice(-1);
    if (newSetRules?.type !== "set-rules") throw new Error("expected new rules");
    expect(JSON.parse(newSetRules.rulesJson).guardian).toBe(AGENT);
    expect(setGuardian.args[2]).toBe(newSetRules.rulesHash);
    const file = AgentsJsonSchema.parse(JSON.parse(readFileSync(join(f.configDir, "agents.json"), "utf8")));
    expect(file.agents.find((a) => a.id === "dca-1")!.rulesHash).toBe(newSetRules.rulesHash);
    // A Sentinel can be tested, but is not a vault to try.
    expect(await tools.call("fleet_test_vault", { agent: "sentinel-1" })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
  });

  it("is refused when there is no agent to watch", async () => {
    const f = fakeFleet();
    const tools = createFleetTools(f.deps);
    expect(await tools.call("fleet_plan", { instruction: "watch my agents" })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
  });
});

describe("tokens the product does not know (red team goal 2, S1): their id, never a known name alone", () => {
  const ODD = "0.0.7777777";
  const at = "1796319700.000000001";
  const row = (message: Record<string, unknown>) => journalRow({ sequence: 1, at, message: { v: 1, ...message } as JournalMessage }, "0.0.900");

  it("fleet_approve names the request's own token: an unknown one in base units with its id, WHBAR by its decimals", async () => {
    const f = fakeFleet();
    const { tools } = await launched(f);
    const reads = f.deps.reads!;
    const request = reads.request.bind(reads);
    reads.pendingRequest = async () => 3n;
    reads.request = async (vault, id) => ({ ...(await request(vault, id)), action: 0, token: toLongZeroAddress(ODD) });
    const out = await tools.call("fleet_approve", { agent: "dca-1", id: "3" });
    const asked = f.confirmRequests.at(-1)!;
    expect(asked.message).toContain(`one spend of 1500000 base units of ${ODD}`);
    expect(asked.message).not.toMatch(/USDC|WHBAR/);
    expect(asked.requiredField).toMatchObject({ kind: "type-exact", mustEqual: "1500000", title: "Type the amount to approve (1500000 base units)" });
    expect(out).toMatchObject({ ok: true, message: `Approved 1500000 base units of ${ODD} for 30 minutes` });

    reads.request = async (vault, id) => ({ ...(await request(vault, id)), action: 0, token: toLongZeroAddress("0.0.15058"), amount: 250_000_000n });
    expect(await tools.call("fleet_approve", { agent: "dca-1", id: "3" })).toMatchObject({ ok: true, message: "Approved 2.5 WHBAR for 30 minutes" });
    expect(f.confirmRequests.at(-1)!.requiredField).toMatchObject({ mustEqual: "2.5" });
  });

  it("fleet_logs: a decision or an approval request without text names its token by the sdk's rule", () => {
    const decision = { type: "decision", turn: 1, decision: "buy", amount: "500000", venue: null, reason: null, aiModel: null, aiReceiptHash: null, data: {} };
    expect(row({ ...decision, tokenId: "0.0.5449" }).decision).toBe("buy 0.5 USDC");
    expect(row({ ...decision, tokenId: ODD }).decision).toBe(`buy [${ODD}] 500000 base units`);
    expect(row({ ...decision, tokenId: null }).decision).toBe("buy [token id not given] 500000 base units");
    const approval = { type: "approval-request", id: "9", amount: "1500000", expiresAt: 1796323300 };
    expect(row({ ...approval, tokenId: "0.0.5449" }).decision).toBe("Approve? 1.5 USDC (request 9)");
    expect(row({ ...approval, tokenId: ODD }).decision).toBe(`Approve? [${ODD}] 1500000 base units (request 9)`);
  });

  it("fleet_logs: the 60-character cut takes a long amount, never the token id (0.0.54491 cut would read 0.0.5449)", () => {
    const lookAlike = "0.0.54491";
    const huge = "9".repeat(40);
    const approval = row({ type: "approval-request", id: "9", amount: huge, expiresAt: 1796323300, tokenId: lookAlike }).decision;
    expect([...approval].length).toBeLessThanOrEqual(60);
    expect(approval.startsWith(`Approve? [${lookAlike}] 9999`)).toBe(true);
    expect(approval).not.toMatch(/USDC/);
    const decision = row({ type: "decision", turn: 1, decision: "a".repeat(24), amount: huge, venue: null, reason: null, aiModel: null, aiReceiptHash: null, data: {}, tokenId: lookAlike }).decision;
    expect(decision.startsWith(`${"a".repeat(24)} [${lookAlike}] 9999`)).toBe(true);
    expect(decision).not.toMatch(/USDC/);
  });

  it("describeSwap names an unknown token on the route and its minimum output by its id", () => {
    const path = `0x${toLongZeroAddress("0.0.5449").slice(2)}${toLongZeroAddress(ODD).slice(2)}` as `0x${string}`;
    expect(describeSwap({ venue: 1, path, amountOutMin: 5n })).toBe(`USDC (SaucerSwap) → ${ODD} on SaucerSwap V1, at least 5 base units of ${ODD} out`);
  });

  it("fleet_status names its trading token by the product's symbol", async () => {
    const f = fakeFleet();
    const { tools } = await launched(f);
    expect(await tools.call("fleet_status", { agent: "dca-1" })).toMatchObject({ ok: true, agent: { budget: { tokens: [{ tokenId: "0.0.5449", symbol: "USDC" }] } } });
  });

  it("fleet_status from the indexer names its tokens again: an unknown one keeps its id, whatever symbol the API sent", async () => {
    const f = fakeFleet();
    const { tools } = await launched(f);
    const chainRow = (await tools.call("fleet_status", { agent: "dca-1" })) as { ok: true; agent: FleetAgent };
    const trading = chainRow.agent.budget!.tokens[0]!;
    const sent: FleetAgent = {
      ...chainRow.agent,
      budget: {
        ...chainRow.agent.budget!,
        tokens: [
          { ...trading, tokenId: ODD, symbol: "USDC" },
          { ...trading, tokenId: "0.0.7777778", symbol: "UCSD" },
          { ...trading, tokenId: "0.0.429274", symbol: "UCSD" },
          { ...trading, tokenId: "0.0.7777779", symbol: "X".repeat(24) },
        ],
      },
    };
    const asked: string[] = [];
    f.deps.indexerFleet = async (owner) => {
      asked.push(owner);
      return { source: "indexer", owner, updatedAt: "2026-12-04T10:00:00Z", agents: [sent] };
    };
    const out = (await createFleetTools(f.deps).call("fleet_status", { agent: "dca-1" })) as { ok: true; agent: FleetAgent };
    expect(asked.length).toBe(1);
    expect(out.agent.budget!.tokens.map((t) => t.symbol)).toEqual([`USDC (${ODD})`, "UCSD (0.0.7777778)", "USDC", "0.0.7777779"]);
    expect(FleetAgentSchema.safeParse(out.agent).success).toBe(true);
  });
});
