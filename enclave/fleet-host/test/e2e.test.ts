/**
 * Both lanes together, offline: the MCP's fleet tools (packages/cli/src/mcp/fleet) launch an agent
 * through the sealed envelope on the real fleet host server, over an in-memory Hedera. The fake
 * vault checks `registerAgent` as the contract does (I6): an admitted fleet-host signer, this
 * vault, this owner and its current policy.
 */
import type { AddressInfo } from "node:net";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFleetHostClient, createFleetTools, transcribe, type ConfirmRequest, type FleetReads, type OwnerChain } from "@am/cli/mcp/fleet";
import { DEFAULT_DECISION_MODEL } from "../src/host/gatewayAi.ts";
import { getRecipe } from "../recipes/index.ts";
import { decodeHcsMessage, deriveHpkeKeyPair, JournalMessageSchema, verifyBirthCertificate, type JournalMessage } from "@am/sdk";
import { decodeFunctionData, encodeAbiParameters, keccak256, parseAbi, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it } from "vitest";
import { agentKeyFromAccount } from "../src/host/agentKey.ts";
import { createFleetHost, type FleetHost } from "../src/host/fleetHost.ts";
import type { AiDecider } from "../src/host/ai.ts";
import type { HostKit } from "../src/kit.ts";
import { createFleetHostServer } from "../src/server.ts";
import { lower, type Address } from "../src/chain/evm.ts";
import { quoteV1, quoteV2, WHBAR_ADDRESS } from "../src/chain/saucerswap.ts";
import { DEPLOYMENTS, fakeHedera, OWNER, OWNER_ACCOUNT, OWNER_KEY, routeKeyOf, SAUCER_USDC, type FakeHedera } from "./fakeHedera.ts";

const hostAccount = privateKeyToAccount(keccak256(toBytes("e2e: fleet host")));
const HOST = hostAccount.address.toLowerCase();
const NEW_VAULT: Address = "0x00000000000000000000000000000000006b2000";
const NEW_VAULT_ID = "0.0.7020544";
const AGENT_ACCOUNT = "0.0.7019501";

/** Minimal ABIs to read the owner's calls in the fake chain. */
const FACTORY = parseAbi([
  "function createVault(((address token, uint120 dailyCap, uint120 maxPerOp, uint120 softLimit)[] tokens, address topUpToken, uint120 topUpDailyCap, address[] recipients, address routerV2, address routerV1, uint64 endsAt, address guardian, bytes32 rulesHash, (uint8 venue, bytes path, uint256 minRate)[] swapRoutes) cfg) returns (address vault)",
]);
const VAULT_OWNER = parseAbi([
  "function associateTokens()",
  "function pause()",
  "function unpause()",
  "function kill()",
  "function approve(uint256 id)",
  "function registerAgent((address agent, address owner, bytes32 templateHash, bytes32 rulesHash, address vault, uint64 bornAt) cert, bytes hostSignature)",
]);

function ownerChainOn(world: FakeHedera, ops: string[]): OwnerChain {
  let tx = 0;
  const txId = () => `${OWNER_ACCOUNT}-${Math.floor(world.now() / 1000)}-${String(++tx).padStart(9, "0")}`;
  let topics = 8500;
  return {
    accountId: OWNER_ACCOUNT,
    async createVault(_factoryId, data) {
      ops.push("createVault");
      const cfg = decodeFunctionData({ abi: FACTORY, data }).args[0] as {
        tokens: ReadonlyArray<{ token: string; dailyCap: bigint; maxPerOp: bigint; softLimit: bigint }>;
        topUpToken: string;
        topUpDailyCap: bigint;
        endsAt: bigint;
        guardian: string;
        rulesHash: Hex;
        recipients: readonly string[];
        routerV2: string;
        routerV1: string;
        swapRoutes: ReadonlyArray<{ venue: number; path: Hex; minRate: bigint }>;
      };
      // As AgentVault.initialize: a router is never a pay recipient.
      const routers = [lower(cfg.routerV2), lower(cfg.routerV1)];
      if (cfg.recipients.some((r) => routers.includes(lower(r)))) {
        return { txId: txId(), status: "reverted", revertReason: "AgentVault: a router is never a pay recipient", vaultAddress: null, vaultId: null };
      }
      world.vaults.set(NEW_VAULT, {
        owner: OWNER,
        agent: "0x0000000000000000000000000000000000000000",
        guardian: lower(cfg.guardian),
        paused: false,
        killed: false,
        endsAt: Number(cfg.endsAt),
        policy: cfg.rulesHash.toLowerCase() as Hex,
        limits: new Map(cfg.tokens.map((t) => [lower(t.token), { dailyCap: t.dailyCap, maxPerOp: t.maxPerOp }])),
        spent: new Map(),
        topUpToken: lower(cfg.topUpToken),
        topUpDailyCap: cfg.topUpDailyCap,
        topUpSpent: 0n,
        routes: new Map(cfg.swapRoutes.map((r) => [routeKeyOf(r.venue, r.path), r.minRate])),
        softLimits: new Map(cfg.tokens.filter((t) => t.softLimit > 0n).map((t) => [lower(t.token), t.softLimit])),
        requests: [],
        pendingSwap: 0n,
      });
      return { txId: txId(), status: "success", revertReason: null, vaultAddress: NEW_VAULT, vaultId: NEW_VAULT_ID };
    },
    async callContract(_id, data) {
      const { functionName, args } = decodeFunctionData({ abi: VAULT_OWNER, data });
      ops.push(functionName);
      const vault = world.vaults.get(NEW_VAULT)!;
      if (functionName === "registerAgent") {
        // As AgentVault.registerAgent does (I6).
        const [cert, signature] = args as unknown as [{ agent: string; owner: string; templateHash: Hex; rulesHash: Hex; vault: string; bornAt: bigint }, Hex];
        const signed = {
          certificate: { agent: lower(cert.agent), owner: lower(cert.owner), templateHash: cert.templateHash, rulesHash: cert.rulesHash, vault: lower(cert.vault), bornAt: Number(cert.bornAt) },
          host: HOST,
          signature: signature.toLowerCase(),
        };
        const verified = await verifyBirthCertificate(signed, { expectedVault: NEW_VAULT, expectedRulesHash: vault.policy });
        const admitted = verified.ok && world.admitted.has(`${verified.host}|fleet-host`);
        if (!admitted || signed.certificate.owner !== vault.owner) return { txId: txId(), status: "reverted", revertReason: "AgentVault: certificate not signed by an admitted fleet host" };
        vault.agent = signed.certificate.agent;
      }
      if (functionName === "pause") vault.paused = true;
      if (functionName === "unpause") vault.paused = false;
      if (functionName === "kill") vault.killed = true;
      if (functionName === "approve") {
        try {
          world.approve((args as readonly [bigint])[0], NEW_VAULT);
        } catch (e) {
          return { txId: txId(), status: "reverted", revertReason: (e as Error).message };
        }
      }
      return { txId: txId(), status: "success", revertReason: null };
    },
    async approveAllowances() {
      ops.push("approveAllowances");
      return { txId: txId() };
    },
    async createTopic() {
      ops.push("createTopic");
      const topicId = `0.0.${++topics}`;
      world.topics.set(topicId, []);
      return { txId: txId(), topicId };
    },
    async submitMessage(topicId, message) {
      ops.push("submitMessage");
      const list = world.topics.get(topicId)!;
      world.advance(1);
      list.push({ sequenceNumber: list.length + 1, consensusTimestamp: `${Math.floor(world.now() / 1000)}.000000001`, payer: OWNER_ACCOUNT, bytes: message });
      return { txId: txId() };
    },
    async sendHbar(to, tinybars) {
      ops.push("sendHbar");
      world.fund(to, tinybars, AGENT_ACCOUNT);
      return { txId: txId() };
    },
    close() {},
  };
}

function mcpReads(world: FakeHedera, kit: HostKit): FleetReads {
  return {
    async vault(address) {
      const v = world.vaults.get(lower(address))!;
      return { owner: v.owner, agent: v.agent, guardian: v.guardian, paused: v.paused, killed: v.killed, endsAt: v.endsAt, isStopped: v.killed || world.now() / 1000 >= v.endsAt, policy: v.policy };
    },
    tokenLimit: async () => ({ listed: true, dailyCap: 2_000_000n, maxPerOp: 500_000n, spent: 0n }),
    topUp: async () => ({ cap: 400_000n, spent: 0n }),
    // The fake vault's large requests, as `requestOf`, `LargeSwapRequested` and `pendingRequestOf` give them.
    async request(address, id) {
      const r = world.vaults.get(lower(address))!.requests[Number(id) - 1];
      const zero = "0x0000000000000000000000000000000000000000" as Address;
      if (r === undefined) return { action: 0, token: zero, amount: 0n, approvedUntil: 0, executed: false, requestedAt: 0, agent: zero, terms: `0x${"00".repeat(32)}` };
      const terms = swapTermsOf(r.terms);
      const hash = keccak256(encodeAbiParameters([{ type: "uint8" }, { type: "bytes" }, { type: "uint256" }], [terms.venue, terms.path, terms.amountOutMin]));
      return { action: r.action, token: r.token, amount: r.amount, approvedUntil: r.approvedUntil, executed: r.executed, requestedAt: r.requestedAt, agent: r.agent, terms: hash };
    },
    async swapRequest(address, id) {
      const r = world.vaults.get(lower(address))!.requests[Number(id) - 1];
      return r === undefined ? null : swapTermsOf(r.terms);
    },
    pendingRequest: async (address, action) => (action === 2 ? world.vaults.get(lower(address))!.pendingSwap : 0n),
    allowance: async () => 0n,
    async account(id) {
      if (id === OWNER_ACCOUNT) return { accountId: OWNER_ACCOUNT, hbarTinybars: 1_000n * 100_000_000n, tokens: new Map([["0.0.5449", 100_000_000n]]) };
      const a = await world.reads.account(id);
      return a === null ? null : { accountId: a.accountId, hbarTinybars: a.balanceTinybars, tokens: new Map() };
    },
    contractId: async () => NEW_VAULT_ID,
    topic: (topicId, after) => world.reads.readTopic(topicId, after),
    isAdmitted: async (address, role) => world.admitted.has(`${lower(address)}|${role}`),
    admission: async () => ({ hpkeKey: `0x${Buffer.from(kit.hpke.publicKey).toString("hex")}` as Hex, admittedAt: 0, expiresAt: 0 }),
    chainlinkPrice: async () => 5_036_552n,
    // The same pools the host quotes (the MCP's floor comes from them).
    quote: (venue, _path, amountIn) =>
      venue === "V2" ? quoteV2(world.reads.ethCall, DEPLOYMENTS.quoterV2, SAUCER_USDC, WHBAR_ADDRESS, amountIn) : quoteV1(world.reads.ethCall, DEPLOYMENTS.routerV1, SAUCER_USDC, WHBAR_ADDRESS, amountIn),
    async ownerKey(id) {
      const key = await world.reads.ownerKey(id);
      return key === null ? null : { keyType: key.keyType, publicKey: key.publicKey };
    },
  };
}

/** The fake vault keeps a swap request's terms as `venue|path|minOut`. */
function swapTermsOf(text: string): { venue: number; path: Hex; amountOutMin: bigint } {
  const [venue, path, minOut] = text.split("|");
  return { venue: Number(venue), path: path as Hex, amountOutMin: BigInt(minOut!) };
}

describe("MCP fleet tools ↔ fleet host, end to end", () => {
  let close: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await close?.();
    close = null;
  });

  async function setup(options: { ai?: AiDecider } = {}) {
    const world = fakeHedera();
    world.admit(HOST, "fleet-host");
    const kit: HostKit = {
      identity: hostAccount,
      hpke: await deriveHpkeKeyPair(toBytes(keccak256(toBytes("e2e: hpke")))),
      attestation: { document: async () => ({ v: 1, role: "fleet-host", address: HOST }) },
    };
    const host: FleetHost = createFleetHost({
      kit,
      reads: world.reads,
      hcs: world.hcs,
      evm: world.evm,
      deployments: DEPLOYMENTS,
      now: world.now,
      sleep: async () => world.advance(2),
      waitMs: { orders: 0, funding: 0 },
      createKey: () => agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes("e2e: agent")))),
      ...(options.ai ? { ai: options.ai } : {}),
    });
    const server = createFleetHostServer({ host, kit });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    close = () => new Promise((r) => server.close(() => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const configDir = mkdtempSync(join(tmpdir(), "fleet-e2e-"));
    writeFileSync(join(configDir, "owner.json"), JSON.stringify({ version: 1, accountId: OWNER_ACCOUNT, keyType: "ecdsa", privateKey: OWNER_KEY.toStringRaw() }), { mode: 0o600 });
    chmodSync(join(configDir, "owner.json"), 0o600);
    const ops: string[] = [];
    const reads = mcpReads(world, kit);
    let journalAnswered = false;
    const dialogs: ConfirmRequest[] = [];
    const tools = createFleetTools({
      configDir,
      now: world.now,
      randomHex: () => "e2e0e2",
      sleep: async () => {
        world.advance(3);
        // While the MCP waits for the journal, the host's loop runs.
        if (!journalAnswered) await host.tick();
      },
      confirm: async (request) => {
        dialogs.push(request);
        return true;
      },
      openOwnerChain: () => ownerChainOn(world, ops),
      host: createFleetHostClient({ baseUrl: base, reads: { isAdmitted: reads.isAdmitted, admittedHpkeKey: async () => kit.hpke.publicKey } }),
      reads,
      indexerFleet: null,
      deployments: {
        network: "hedera-testnet",
        chainId: 296,
        updatedAt: "2026-12-04T10:00:00Z",
        contracts: {
          EnclaveRegistry: { address: DEPLOYMENTS.enclaveRegistry, contractId: "0.0.7019009", deployTx: `0x${"01".repeat(32)}` },
          AgentVaultFactory: { address: "0x00000000000000000000000000000000006b1a05", contractId: "0.0.7019013", deployTx: `0x${"05".repeat(32)}` },
        },
        external: {
          usdc: { tokenId: "0.0.429274", address: "0x0000000000000000000000000000000000068cda", decimals: 6 },
          saucerUsdc: { tokenId: "0.0.5449", address: "0x0000000000000000000000000000000000001549", decimals: 6 },
          erc8004: { identity: "0x8004A818BFB912233c491871b3d84c89A494BD9e", reputation: "0x8004B663056A597Dffe9eCcC1965A193B7388713", validation: "0x8004Cb1BF31DAf7788923b405b754f57acEB4272" },
          saucerswap: {
            swapRouterV2: { contractId: "0.0.1414040", address: "0x0000000000000000000000000000000000159398" },
            quoterV2: { contractId: "0.0.1390002", address: "0x00000000000000000000000000000000001535b2" },
            routerV1: { contractId: "0.0.19264", address: "0x0000000000000000000000000000000000004b40" },
          },
          oracles: { chainlinkHbarUsd: "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a", supraPush: "0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917" },
          daimoP256Verifier: "0xc2b78104907F722DABAc4C69f826a522B2754De4",
        },
        topics: {},
      },
      journalWaitMs: 60_000,
      pollMs: 3000,
    });
    return { world, host, tools, ops, dialogs, stopAnswering: () => (journalAnswered = true) };
  }

  const journal = (world: FakeHedera, topic: string): JournalMessage[] =>
    world.topicMessages(topic).map((m) => {
      const d = decodeHcsMessage(JournalMessageSchema, m.bytes);
      if (!d.ok) throw new Error(d.reason);
      return d.message;
    });

  it("launches Smart DCA+ in seven steps, then the agent trades, obeys a pause, and the vault refuses the test spend", async () => {
    const { world, host, tools, ops } = await setup();
    const plan = await tools.call("fleet_plan", { instruction: "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week" });
    if (!plan.ok || !("draft" in plan)) throw new Error(JSON.stringify(plan));
    const launch = await tools.call("fleet_launch", { draftId: plan.draft.draftId });
    expect(launch, JSON.stringify(launch)).toMatchObject({ ok: true, agent: { id: "dca-1", vault: NEW_VAULT_ID, account: AGENT_ACCOUNT } });
    expect(ops).toEqual(["createVault", "associateTokens", "approveAllowances", "createTopic", "submitMessage", "sendHbar", "registerAgent"]);
    if (!launch.ok || !("agent" in launch) || typeof launch.agent === "string") throw new Error("no agent");
    const agentAddress = world.vaults.get(NEW_VAULT)!.agent;
    expect(host.status(agentAddress)).toMatchObject({ phase: "active", vault: NEW_VAULT });

    // A turn: the agent buys through the vault.
    world.advance(3600);
    await host.tick();
    const journalTopic = launch.agent.journalTopic;
    expect(journal(world, journalTopic).map((m) => m.type)).toEqual(["born", "order-ack", "decision", "action"]);

    // The owner pauses from the MCP: the vault and the host both stop spending.
    const paused = await tools.call("fleet_pause", { agent: "dca-1" });
    expect(paused).toMatchObject({ ok: true, state: "paused" });
    world.advance(3600);
    await host.tick();
    expect(world.sent.filter((s) => s.fn === "swap")).toHaveLength(1);
    const resumed = await tools.call("fleet_resume", { agent: "dca-1" });
    expect(resumed).toMatchObject({ ok: true, state: "running" });
    await host.tick();

    // The vault test: the host signs 200 USDC without its own check; the vault refuses on chain.
    const test = await tools.call("fleet_test_vault", { agent: "dca-1" });
    expect(test, JSON.stringify(test)).toMatchObject({ ok: true, outcome: "refused", refusedBy: "vault", reason: "refused by vault: over daily cap", message: "Refused by vault: 200 > daily cap" });
    if (!test.ok || !("vault" in test) || typeof test.vault !== "string") throw new Error("no refusal link");
    expect(test.vault).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\/0\.0\.7019501-/);
  });
  describe("the green light on a threshold order (spec S6 § 2 quinquies)", () => {
    const SENTENCE = "Buy 1.5 USDC of HBAR if it drops 1 % below now, until Sunday. Above 1 USDC, ask me first.";

    async function asked() {
      const t = await setup();
      const plan = await t.tools.call("fleet_plan", { instruction: SENTENCE });
      if (!plan.ok || !("draft" in plan)) throw new Error(JSON.stringify(plan));
      const launch = await t.tools.call("fleet_launch", { draftId: plan.draft.draftId });
      if (!launch.ok || !("agent" in launch) || typeof launch.agent === "string") throw new Error(JSON.stringify(launch));
      expect(launch.agent).toMatchObject({ id: "order-1", templateId: "threshold-order", aiModel: null });
      expect(t.world.vaults.get(NEW_VAULT)!.softLimits.get("0x0000000000000000000000000000000000001549")).toBe(1_000_000n);
      await t.host.tick(); // the reference
      t.world.setChainlink(4_976_000n);
      t.world.setSupra(49_780_000_000_000_000n);
      t.world.advance(300);
      await t.host.tick(); // crossed: above the soft limit, the agent asks
      const requested = t.world.sent.filter((s) => s.fn === "requestLargeSwap");
      expect(requested).toHaveLength(1);
      expect(t.world.sent.filter((s) => s.fn === "swap")).toEqual([]);
      const ask = journal(t.world, launch.agent.journalTopic).find((m) => m.type === "approval-request");
      expect(ask).toMatchObject({ id: "1", amount: "1500000", tokenId: "0.0.5449" });
      return { ...t, journalTopic: launch.agent.journalTopic, requested: requested[0]! };
    }

    it("request → fleet_approve under I15 with the exact route and minimum output → the host makes that swap once", async () => {
      const { world, host, tools, ops, dialogs, journalTopic, requested } = await asked();
      const [amountIn, minOut, path, venue] = requested.args as [bigint, bigint, Hex, number];
      const approved = await tools.call("fleet_approve", { agent: "order-1", id: "1" });
      expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, agent: "order-1", id: "1", message: "Approved 1.5 USDC for 30 minutes" });
      const dialog = dialogs.at(-1)!;
      expect(dialog.requiredField).toMatchObject({ kind: "type-exact", name: "amount", mustEqual: "1.5" });
      const minimum = (Number(minOut) / 1e8).toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
      expect(dialog.message).toContain(`one swap of 1.5 USDC: USDC (SaucerSwap) → WHBAR on SaucerSwap ${venue === 0 ? "V2 (pool fee 0.30 %)" : "V1"}, at least ${minimum} WHBAR out`);
      expect(ops.at(-1)).toBe("approve");

      world.advance(300);
      await host.tick();
      const swaps = world.sent.filter((s) => s.fn === "swap");
      expect(swaps).toHaveLength(1);
      expect(swaps[0]!.args).toEqual([amountIn, minOut, path, venue]);
      expect(swaps[0]!.outcome.status).toBe("success");
      expect(world.vaults.get(NEW_VAULT)!.requests[0]!.executed).toBe(true);
      expect(journal(world, journalTopic).at(-1)).toMatchObject({ type: "decision", decision: "stop", reason: "Order filled once, as the owner approved: closed." });
      // Once: later turns, and an approval sent again, change nothing.
      for (let i = 0; i < 3; i++) {
        world.advance(300);
        await host.tick();
      }
      expect(world.sent.filter((s) => s.fn === "swap" || s.fn === "requestLargeSwap")).toHaveLength(2);
      expect(await tools.call("fleet_approve", { agent: "order-1", id: "1" })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/already used/) } });
    });

    it("unapproved, the request expires after 1 hour: nothing is swapped, and the old request cannot be approved", async () => {
      const { world, host, tools, ops } = await asked();
      for (let i = 0; i < 13; i++) {
        world.advance(300);
        await host.tick();
      }
      expect(world.sent.filter((s) => s.fn === "swap")).toEqual([]);
      // The order watches again and asks again (request 2); request 1 is too old and replaced.
      expect(world.sent.filter((s) => s.fn === "requestLargeSwap")).toHaveLength(2);
      expect(await tools.call("fleet_approve", { agent: "order-1", id: "1" })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
      expect(ops).not.toContain("approve");
    });
  });
  it("a host buying another model: fleet_plan reads it from /health and drafts it, priced for it, so the launch goes through", async () => {
    const glm: AiDecider = { model: "z-ai/glm-5.3", pricePerDecision: 50_000n, decide: async () => ({ ok: false, reason: "not used in this test" }) as never };
    const { tools, ops, dialogs } = await setup({ ai: glm });
    const plan = await tools.call("fleet_plan", { instruction: "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week" });
    if (!plan.ok || !("draft" in plan)) throw new Error(JSON.stringify(plan));
    expect(plan.draft.aiModel).toBe("GLM-5.3");
    // the vault's top-up cap (the agent's daily AI limit on the host) pays 24 GLM decisions a day: 24 × 0.05 × 1.1
    expect(BigInt(plan.draft.rules.topUpDailyCap)).toBe(1_320_000n);
    expect(plan.draft.budgetAiUsdc).toBe("9.24");
    const launch = await tools.call("fleet_launch", { draftId: plan.draft.draftId });
    expect(launch, JSON.stringify(launch)).toMatchObject({ ok: true, agent: { id: "dca-1", aiModel: "GLM-5.3" } });
    expect(ops).toEqual(["createVault", "associateTokens", "approveAllowances", "createTopic", "submitMessage", "sendHbar", "registerAgent"]);
    expect(dialogs).toHaveLength(1);
  });

  it("fleet_plan's drafts match what the host accepts: its own AI model, or null for no AI", () => {
    const ctx = { nowMs: Date.parse("2026-12-03T17:40:00Z"), takenNames: [], vaultAgents: ["dca-1"], randomHex: "abcdef" };
    const cases: Array<[string, string | null]> = [
      ["buy HBAR every hour when it's cheap, max 2 USDC a day, for a week", DEFAULT_DECISION_MODEL],
      ["buy HBAR every hour when it's cheap, max 2 USDC a day, for a week, without AI", null],
      ["Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday.", null],
      ["Watch my agents: if prices look wrong, pause them", null],
    ];
    for (const [sentence, model] of cases) {
      const out = transcribe(sentence, ctx);
      if (!out.ok) throw new Error(`${sentence}: ${out.error.message}`);
      expect(out.stored.aiModelId, sentence).toBe(model);
      const recipe = getRecipe(out.stored.templateId);
      expect(recipe, sentence).not.toBeNull();
      // A recipe without AI never gets a model; params pass the recipe's strict schema.
      if (!recipe!.usesAi) expect(out.stored.aiModelId).toBeNull();
      expect(recipe!.paramsSchema.safeParse(out.stored.params).success, sentence).toBe(true);
    }
  });
});
