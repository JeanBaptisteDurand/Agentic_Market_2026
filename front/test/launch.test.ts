// Le lancement d'un agent depuis le wallet du navigateur (src/lib/launch.ts), hors ligne : un faux wallet EIP-1193 (une clé
// viem : ses signatures sont vraies), un faux relais et un faux hôte de la flotte (il ouvre vraiment l'enveloppe HPKE, vérifie
// la signature EIP-191 du lancement et signe un vrai certificat de naissance) ; ce monde est dans test/fakeLaunch.ts.
import { describe, expect, it } from "vitest";
import { HEDERA_TESTNET_EXTERNAL, parseRulesJson } from "@am/sdk";
import { decodeFunctionData, type Hex } from "viem";
import {
  ERC20_ABI,
  FACTORY_ABI,
  STEPS,
  VAULT_ABI,
  WEIBARS_PER_TINYBAR,
  LaunchError,
  aiDailyCap,
  launchAuthMessage,
  newLaunch,
  orderAuthMessage,
  ownerOf,
  planLaunch,
  routeFloor,
  rulesAtLaunch,
  runLaunch,
  sendOrder,
  topicRequestMessage,
  type LaunchState,
} from "@/lib/launch";
import { ACCOUNT, AGENT, FACTORY, HOST, NOW, OWNER, TOPIC, VAULT, world } from "./fakeLaunch";

describe("planLaunch (the rules of fleet_plan that are pure)", () => {
  it("Smart DCA+ with AI: the day's AI cap is the day's decisions plus 10 %, the budgets are the caps times the days", () => {
    const plan = planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5", dailyCap: "2", days: 3 });
    expect(aiDailyCap(3600)).toBe(400_000n); // 24 × 0.015 × 1.1 = 0.396 → 0.40
    expect(plan).toMatchObject({ aiModel: "deepseek/deepseek-v4.1-flash-1017", turnSeconds: 3600, maxPerOp: "500000", dailyCap: "2000000", topUpDailyCap: "400000", params: { maxVenueGapBps: 5000 } });
    expect(plan.budget).toEqual({ saucer: "6000000", circle: "1200000", hbarTinybars: "2500000000" });
  });

  it("without AI, a threshold order, and the refusals", () => {
    expect(planLaunch({ template: "smart-dca-plus", name: "dca-2", maxPerOperation: "1", aiModel: null }).budget.circle).toBe("0");
    const order = planLaunch({ template: "threshold-order", name: "order-1", maxPerOperation: "3", thresholdBps: 200 });
    expect(order).toMatchObject({ template: "threshold-order", aiModel: null, turnSeconds: 1800, params: { thresholdBps: 200 }, budget: { saucer: "3000000", circle: "0" } });
    expect(() => planLaunch({ template: "smart-dca-plus", name: "DCA 1", maxPerOperation: "1" })).toThrow(LaunchError);
    expect(() => planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "1", days: 31 })).toThrow(/1 to 30 days/);
    expect(() => planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "-1" })).toThrow(LaunchError);
    expect(() => planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "1", turnSeconds: 60, days: 3 })).toThrow(/over 20 USDC/);
    expect(() => planLaunch({ template: "threshold-order", name: "order-1", maxPerOperation: "1", thresholdBps: 1 })).toThrow(/threshold/);
  });

  it("the rules at launch: ends after the days, the floors of the routes that quoted, Circle USDC only with AI", () => {
    const plan = planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5", days: 2 });
    const rules = rulesAtLaunch(plan, NOW, { V2: routeFloor(500_000n, 10_000_000n), V1: null });
    expect(rules.endsAt).toBe(NOW / 1000 + 2 * 86_400);
    expect(rules.swapRoutes).toHaveLength(1);
    expect(rules.swapRoutes[0]!.venue).toBe("V2");
    expect(rules.tokens.map((t) => t.token)).toEqual([HEDERA_TESTNET_EXTERNAL.saucerUsdc.address, HEDERA_TESTNET_EXTERNAL.usdc.address]);
    expect(() => rulesAtLaunch(plan, NOW, { V2: null, V1: null })).toThrow(/price floor/);
  });
});

describe("runLaunch (a fake wallet, a fake relay, a fake fleet host)", () => {
  it("does every step in order: the wallet's transactions, three signatures, the sealed launch with its certificate checked", async () => {
    const w = await world();
    const plan = planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5", dailyCap: "2", days: 3 });
    const state = newLaunch(plan, await ownerOf(w.deps));
    expect(state.owner).toEqual({ address: OWNER, account: ACCOUNT });
    const seen: string[] = [];
    const done = await runLaunch(state, w.deps, (_s, step, status) => status === "done" && seen.push(step));
    expect(seen).toEqual([...STEPS]);

    // The wallet's transactions: createVault, associateTokens, two approvals, the HBAR, registerAgent.
    expect(w.sent.map((t) => t.to)).toEqual([FACTORY, VAULT, HEDERA_TESTNET_EXTERNAL.saucerUsdc.address, HEDERA_TESTNET_EXTERNAL.usdc.address, AGENT, VAULT]);
    expect(decodeFunctionData({ abi: FACTORY_ABI, data: w.sent[0]!.data as Hex }).functionName).toBe("createVault");
    expect(w.sent[0]!.gas).toBe(`0x${(6_000_000).toString(16)}`);
    // HIP-218 approvals to the vault's own EVM address (B3), for the whole budget of each token.
    expect(decodeFunctionData({ abi: ERC20_ABI, data: w.sent[2]!.data as Hex }).args).toEqual([VAULT, 6_000_000n]);
    expect(decodeFunctionData({ abi: ERC20_ABI, data: w.sent[3]!.data as Hex }).args).toEqual([VAULT, 1_200_000n]);
    expect(BigInt(w.sent[4]!.value!)).toBe(2_500_000_000n * WEIBARS_PER_TINYBAR);
    const reg = decodeFunctionData({ abi: VAULT_ABI, data: w.sent[5]!.data as Hex });
    expect(reg.functionName).toBe("registerAgent");
    expect((reg.args![0] as { agent: string }).agent.toLowerCase()).toBe(AGENT);

    // The rules hash given to the vault is the hash of the published rules, and the floors came from the pools.
    const cfg = decodeFunctionData({ abi: FACTORY_ABI, data: w.sent[0]!.data as Hex }).args![0] as { rulesHash: Hex; swapRoutes: ReadonlyArray<{ minRate: bigint }> };
    expect(cfg.rulesHash).toBe(done.rules!.hash);
    expect(cfg.swapRoutes.map((r) => r.minRate)).toEqual([routeFloor(500_000n, 10_000_000n), routeFloor(500_000n, 8_000_000n)]);
    expect(parseRulesJson(done.rules!.json).template).toBe("smart-dca-plus");

    // Three signatures (the topic, set-rules, the launch); set-rules reached the relay signed.
    expect(w.signed).toHaveLength(3);
    expect(w.orders).toHaveLength(1);
    expect(w.orders[0]).toMatchObject({ type: "set-rules", rulesHash: done.rules!.hash, ownerSig: { v: 1 } });
    // The sealed launch: our relay's topic, ordersSigned, the EIP-191 auth for the admitted host; then the activation.
    // Before the HBAR, the agent's phase on the host (review of PR #130, PR130-4); again before registering it (6/12).
    expect(w.hostCalls.map((c) => c.path)).toEqual(["/agents", `/agents/${AGENT}`, `/agents/${AGENT}/activate`, `/agents/${AGENT}`]);
    expect(w.hostCalls[0]!.body).toMatchObject({ ordersTopic: TOPIC, ordersSigned: true, vault: VAULT, ownerAccount: ACCOUNT, auth: { scheme: "eip191", host: HOST } });
    expect(done.active).toEqual({ account: "0.0.7020300", journalTopic: "0.0.9001", ledgerTopic: "0.0.9002", erc8004AgentId: "212" });
  });

  it("is resumable: a refusal in the wallet stops at its step, and running again goes on from there", async () => {
    const w = await world({ rejectSign: 2 }); // the set-rules signature
    const plan = planLaunch({ template: "threshold-order", name: "order-1", maxPerOperation: "3" });
    const saved: string[] = [];
    let state: LaunchState = newLaunch(plan, { address: OWNER, account: ACCOUNT });
    const error = await runLaunch(state, w.deps, (s) => saved.push(JSON.stringify(s))).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LaunchError);
    expect(error).toMatchObject({ step: "set-rules", rejected: true });
    // One approval only (a threshold order has no Circle USDC), nothing sent twice on resume.
    expect(w.sent.map((t) => t.to)).toEqual([FACTORY, VAULT, HEDERA_TESTNET_EXTERNAL.saucerUsdc.address]);
    state = JSON.parse(saved.at(-1)!) as LaunchState;
    expect(state.done).toEqual(["host", "rules", "tokens", "vault", "associate", "allowances", "topic"]);
    await runLaunch(state, w.deps);
    expect(state.done).toEqual([...STEPS]);
    expect(w.sent.map((t) => t.to)).toEqual([FACTORY, VAULT, HEDERA_TESTNET_EXTERNAL.saucerUsdc.address, AGENT, VAULT]);
  });

  it("stops before anything is signed when the host is not admitted, or buys another AI model", async () => {
    const w = await world();
    const plan = planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5" });
    const notAdmitted = { ...w.deps, readAdmission: async () => ({ admitted: false, hpkeKey: null, expiresAt: 0 }) };
    await expect(runLaunch(newLaunch(plan, { address: OWNER, account: ACCOUNT }), notAdmitted)).rejects.toMatchObject({ step: "host" });
    const other = await world({ hostModel: "z-ai/glm-5.3" });
    await expect(runLaunch(newLaunch(plan, { address: OWNER, account: ACCOUNT }), other.deps)).rejects.toThrow(/glm-5.3/);
    expect([...w.sent, ...other.sent]).toEqual([]);
    expect([...w.signed, ...other.signed]).toEqual([]);
  });

  it("a reverted transaction is an error of its step (the vault)", async () => {
    const w = await world({ revertTo: FACTORY });
    const plan = planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5" });
    await expect(runLaunch(newLaunch(plan, { address: OWNER, account: ACCOUNT }), w.deps)).rejects.toMatchObject({ step: "vault" });
  });

  it("refuses a birth certificate for another vault (nothing more is signed or sent)", async () => {
    const w = await world();
    const plan = planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5" });
    const state = newLaunch(plan, { address: OWNER, account: ACCOUNT });
    // Up to the topic, then a vault the host's certificate does not name.
    await runLaunch(state, { ...w.deps }, (s, step, status) => {
      if (step === "vault" && status === "done") s.vault = { address: "0x000000000000000000000000000000000000dead", tx: s.vault!.tx };
    }).catch((e: unknown) => {
      expect(e).toMatchObject({ step: "born" });
    });
    expect(state.done).not.toContain("born");
    expect(w.sent.some((t) => t.value !== undefined && BigInt(t.value) > 0n)).toBe(false);
  });

  it("sends a later order (stop) signed by the wallet, through the relay", async () => {
    const w = await world();
    const txId = await sendOrder(w.deps, OWNER, TOPIC, { v: 1, type: "stop", zeroAllowances: true });
    expect(txId).toBe("0.0.6001-1796319600-000000002");
    expect(w.orders[0]).toMatchObject({ type: "stop", zeroAllowances: true, ownerSig: { v: 1 } });
  });

  it("pins the signed bytes the host and the relay check", () => {
    expect(new TextDecoder().decode(orderAuthMessage("0.0.8500", `0x${"01".repeat(16)}`, 1796320200, { v: 1, type: "pause" }))).toBe(
      `{"domain":"fleet-order/v1","expiresAt":1796320200,"nonce":"0x${"01".repeat(16)}","order":{"type":"pause","v":1},"ordersTopic":"0.0.8500"}`,
    );
    expect(new TextDecoder().decode(topicRequestMessage("0.0.7", 9))).toBe('{"domain":"fleet-relay-topic/v1","expiresAt":9,"ownerAccount":"0.0.7"}');
    expect(new TextDecoder().decode(launchAuthMessage({ v: 1 }, "0xABC", 5))).toBe('{"domain":"fleet-launch/v1","expiresAt":5,"host":"0xabc","launch":{"v":1}}');
  });
});

describe("review of PR #130 and the launch check (6/12)", () => {
  const dca = () => planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5", dailyCap: "2", days: 3 });
  const hbarSends = (w: Awaited<ReturnType<typeof world>>) => w.sent.filter((t) => t.to === AGENT).length;

  it("PR130-2: a host with no room for this owner stops at the first step, before any wallet window", async () => {
    const w = await world({ full: "this owner already has a live agent or a launch under way on this host" });
    const state = newLaunch(dca(), await ownerOf(w.deps));
    const error = await runLaunch(state, w.deps).catch((e: unknown) => e);
    expect(error).toMatchObject({ step: "host" });
    expect(String((error as Error).message)).toMatch(/cannot take this launch now \(this owner already has a live agent/);
    expect(w.sent).toHaveLength(0);
    expect(w.signed).toHaveLength(0);
    expect(w.healthCalls[0]).toBe(`/demo-runner/launch/health?owner=${ACCOUNT}`);
  });

  it("PR130-4: an agent the host forgot is born again before its HBAR is sent; nothing goes to the old one", async () => {
    let looks = 0;
    const w = await world({ phase: () => (looks++ === 0 ? "unknown" : "born") });
    const state = newLaunch(dca(), await ownerOf(w.deps));
    const done = await runLaunch(state, w.deps);
    expect(done.done).toEqual([...STEPS]);
    expect(w.hostCalls.map((c) => c.path)).toEqual(["/agents", `/agents/${AGENT}`, "/agents", `/agents/${AGENT}`, `/agents/${AGENT}/activate`, `/agents/${AGENT}`]);
    expect(hbarSends(w)).toBe(1);
    expect(w.signed).toHaveLength(4); // one more launch signature
  });

  it("PR130-4: a born agent near its activateBefore is not funded: the launch waits for it to lapse, then it is born again", async () => {
    const w = await world({ activateBefore: new Date(NOW + 60_000).toISOString() });
    let slept = 0;
    const deps = { ...w.deps, sleep: async (ms: number) => void (slept += ms) };
    const state = newLaunch(dca(), await ownerOf(deps));
    // The second birth answers the same date: the launch gives up after one new birth, with nothing sent to the agent.
    const error = await runLaunch(state, deps).catch((e: unknown) => e);
    expect(error).toMatchObject({ step: "funded" });
    expect(String((error as Error).message)).toMatch(/expired again/);
    expect(slept).toBeGreaterThanOrEqual(60_000);
    expect(hbarSends(w)).toBe(0);
  });

  it("PR130-4: the transfer's hash is kept before its receipt; a resume looks at it and never sends the HBAR twice", async () => {
    const options: Parameters<typeof world>[0] = { pendingTo: AGENT };
    const w = await world(options);
    const state = newLaunch(dca(), await ownerOf(w.deps));
    const saved: string[] = [];
    const error = await runLaunch(state, w.deps, (s) => void saved.push(JSON.stringify(s.pending?.funded ?? null))).catch((e: unknown) => e);
    expect(error).toMatchObject({ step: "funded" });
    expect(state.pending?.funded).toMatch(/^0x[0-9a-f]{64}$/);
    expect(saved.some((s) => s !== "null")).toBe(true);
    // Resume while the receipt is still unseen: nothing is sent again.
    const again = await runLaunch(state, w.deps).catch((e: unknown) => e);
    expect(String((again as Error).message)).toMatch(/sent already/);
    expect(hbarSends(w)).toBe(1);
    // The receipt appears: the resume goes on without a second transfer.
    options.pendingTo = undefined;
    const done = await runLaunch(state, w.deps);
    expect(done.done).toEqual([...STEPS]);
    expect(hbarSends(w)).toBe(1);
  });

  it("PR130-4: an activation the host refuses as expired says so, and the resume launches a new agent", async () => {
    const w = await world({ activateExpired: true });
    const state = newLaunch(dca(), await ownerOf(w.deps));
    const error = await runLaunch(state, w.deps).catch((e: unknown) => e);
    expect(error).toMatchObject({ step: "active" });
    expect(String((error as Error).message)).toMatch(/This launch expired: the fleet host no longer has this agent .* Resume to launch a new agent/);
    expect(state.done).not.toContain("born");
    expect(state.done).not.toContain("funded");
    expect(state.born).toBeUndefined();
  });

  it("the last step: an agent its host stopped after the activation is never registered; the resume launches a new one", async () => {
    let looks = 0;
    const w = await world({ phaseAfterActivation: () => (looks++ === 0 ? "stopped" : "active") });
    const state = newLaunch(dca(), await ownerOf(w.deps));
    const error = await runLaunch(state, w.deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LaunchError);
    expect(error).toMatchObject({ step: "registered", rejected: false });
    expect(String((error as Error).message)).toMatch(/no longer runs this agent \(it is stopped\).*nothing was sent\. The 25 HBAR sent to it stay on its account\. Resume to launch a new agent: one more signature, and 25 HBAR again/);
    // No registerAgent: the vault got its associateTokens only.
    expect(w.sent.filter((t) => t.to === VAULT)).toHaveLength(1);
    expect(state.done).toEqual(["host", "rules", "tokens", "vault", "associate", "allowances", "topic", "set-rules"]);
    expect(state.born).toBeUndefined();
    expect(state.active).toBeUndefined();
    // The resume: a new birth, its HBAR, its activation, then the registration of a running agent.
    const done = await runLaunch(state, w.deps);
    expect(done.done).toEqual([...STEPS]);
    expect(hbarSends(w)).toBe(2);
    expect(w.sent.filter((t) => t.to === VAULT)).toHaveLength(2);
    expect(w.hostCalls.map((c) => c.path)).toEqual(["/agents", `/agents/${AGENT}`, `/agents/${AGENT}/activate`, `/agents/${AGENT}`, "/agents", `/agents/${AGENT}`, `/agents/${AGENT}/activate`, `/agents/${AGENT}`]);
  });

  it("the last step: a host that no longer knows the agent (it restarted) gets no registration either", async () => {
    const w = await world({ phaseAfterActivation: "unknown" });
    const state = newLaunch(dca(), await ownerOf(w.deps));
    const error = await runLaunch(state, w.deps).catch((e: unknown) => e);
    expect(error).toMatchObject({ step: "registered" });
    expect(String((error as Error).message)).toMatch(/no longer runs this agent \(it does not know it any more: the host restarted\)/);
    expect(w.sent.filter((t) => t.to === VAULT)).toHaveLength(1);
  });

  it("PR130-7: signatures are dated by the relay's clock, not the browser's", async () => {
    const w = await world({ serverSkew: 600 });
    const state = newLaunch(dca(), await ownerOf(w.deps));
    await runLaunch(state, w.deps);
    const launch = w.hostCalls[0]!.body as { auth: { expiresAt: number } };
    expect(launch.auth.expiresAt).toBe(NOW / 1000 + 600 + 300);
    expect((w.orders[0]!.ownerSig as { expiresAt: number }).expiresAt).toBe(NOW / 1000 + 600 + 600);
  });
});
