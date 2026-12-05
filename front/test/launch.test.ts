// Le lancement d'un agent depuis le wallet du navigateur (src/lib/launch.ts), hors ligne : un faux wallet EIP-1193 (une clé
// viem : ses signatures sont vraies), un faux relais et un faux hôte de la flotte (il ouvre vraiment l'enveloppe HPKE, vérifie
// la signature EIP-191 du lancement et signe un vrai certificat de naissance).
import { describe, expect, it } from "vitest";
import {
  DEFAULT_HPKE_INFO,
  HEDERA_TESTNET_EXTERNAL,
  buildBirthCertificate,
  canonicalJsonBytes,
  deriveHpkeKeyPair,
  openRequest,
  parseRulesJson,
  signBirthCertificate,
} from "@am/sdk";
import { bytesToHex, decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, keccak256, recoverMessageAddress, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  ERC20_ABI,
  FACTORY_ABI,
  QUOTE_ABI,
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
  type LaunchDeps,
  type LaunchState,
} from "@/lib/launch";
import { MIRROR_NODE, type Eip1193 } from "@/lib/wallet";

const NOW = 1_796_319_600_000;
const owner = privateKeyToAccount(keccak256(toBytes("browser launch test: owner")));
const OWNER = owner.address.toLowerCase() as `0x${string}`;
const ACCOUNT = "0.0.7020100";
const hostKey = privateKeyToAccount(keccak256(toBytes("browser launch test: host")));
const HOST = hostKey.address.toLowerCase() as `0x${string}`;
const AGENT = "0x00000000000000000000000000000000000a6e17";
const VAULT = "0x000000000000000000000000000000000000b10b";
const FACTORY = "0x00000000000000000000000000000000000fac70";
const REGISTRY = "0x00000000000000000000000000000000006b1a01";
const TOPIC = "0.0.9000";

type Sent = { to: string; data?: string; value?: string; gas?: string };

async function world(options: { rejectSign?: number; revertTo?: string; hostModel?: string } = {}) {
  const hpke = await deriveHpkeKeyPair(toBytes(keccak256(toBytes("browser launch test: hpke"))));
  const sent: Sent[] = [];
  const receipts = new Map<string, unknown>();
  const signed: string[] = [];
  const orders: Array<Record<string, unknown>> = [];
  const hostCalls: Array<{ path: string; body: Record<string, unknown> | undefined }> = [];
  let signCount = 0;

  const wallet: Eip1193 = {
    async request({ method, params }) {
      switch (method) {
        case "eth_requestAccounts":
        case "eth_accounts":
          return [owner.address];
        case "eth_chainId":
          return "0x128";
        case "personal_sign": {
          signCount += 1;
          if (options.rejectSign === signCount) throw Object.assign(new Error("User rejected"), { code: 4001 });
          const [message] = params as [Hex, string];
          signed.push(message);
          return owner.signMessage({ message: { raw: message } });
        }
        case "eth_sendTransaction": {
          const [tx] = params as [Sent];
          sent.push(tx);
          const hash = keccak256(toBytes(`tx ${sent.length}`));
          const logs =
            tx.to === FACTORY
              ? [{ address: FACTORY, topics: encodeEventTopics({ abi: FACTORY_ABI, eventName: "VaultCreated", args: { owner: OWNER, vault: VAULT } }), data: encodeAbiParameters([{ type: "bytes32" }], [`0x${"00".repeat(32)}`]) }]
              : [];
          receipts.set(hash, { status: tx.to === options.revertTo ? "0x0" : "0x1", logs });
          return hash;
        }
        case "eth_getTransactionReceipt":
          return receipts.get((params as [string])[0]) ?? null;
        case "eth_call": {
          const [call] = params as [{ to: string; data: Hex }];
          if (call.to === HEDERA_TESTNET_EXTERNAL.saucerswap.quoterV2.address) {
            const { args } = decodeFunctionData({ abi: QUOTE_ABI, data: call.data });
            return encodeFunctionResult({ abi: QUOTE_ABI, functionName: "quoteExactInput", result: [(args[1] as bigint) * 20n, [], [], 0n] });
          }
          if (call.to === HEDERA_TESTNET_EXTERNAL.saucerswap.routerV1.address) {
            const { args } = decodeFunctionData({ abi: QUOTE_ABI, data: call.data });
            return encodeFunctionResult({ abi: QUOTE_ABI, functionName: "getAmountsOut", result: [args[0] as bigint, (args[0] as bigint) * 16n] as never });
          }
          return "0x";
        }
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
  };

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
    if (url === `${MIRROR_NODE}/api/v1/accounts/${OWNER}?transactions=false`) return json({ account: ACCOUNT, key: { _type: "ECDSA_SECP256K1", key: "02aa" } });
    if (url === "/demo-runner/launch/health") return json({ ok: true, configured: { topics: true, host: true }, host: { address: HOST, role: "fleet-host", aiModel: options.hostModel ?? "deepseek/deepseek-v4.1-flash-1017" } });
    if (url === "/demo-runner/launch/topic") {
      const b = JSON.parse(String(init!.body)) as { ownerAccount: string; expiresAt: number; signature: Hex };
      const who = await recoverMessageAddress({ message: { raw: topicRequestMessage(b.ownerAccount, b.expiresAt) }, signature: b.signature });
      if (who.toLowerCase() !== OWNER || b.ownerAccount !== ACCOUNT) return json({ error: "not the owner" }, 401);
      return json({ topicId: TOPIC, txId: "0.0.6001-1796319600-000000001" }, 201);
    }
    if (url === "/demo-runner/launch/order") {
      const b = JSON.parse(String(init!.body)) as { ordersTopic: string; message: Record<string, unknown> };
      const { ownerSig, ...order } = b.message as { ownerSig: { nonce: string; expiresAt: number; signature: Hex } };
      const who = await recoverMessageAddress({ message: { raw: orderAuthMessage(b.ordersTopic, ownerSig.nonce, ownerSig.expiresAt, order) }, signature: ownerSig.signature });
      if (who.toLowerCase() !== OWNER) return json({ error: "not the owner" }, 401);
      orders.push(b.message);
      return json({ ordersTopic: b.ordersTopic, txId: "0.0.6001-1796319600-000000002" });
    }
    if (url === "/demo-runner/launch/sealed") {
      // The fleet host, behind the relay: opens the envelope, checks the owner's signature, answers sealed.
      const opened = await openRequest(hpke, new Uint8Array(init!.body as Uint8Array), { info: DEFAULT_HPKE_INFO, aad: new TextEncoder().encode("POST /sealed/v1") });
      const inner = JSON.parse(new TextDecoder().decode(opened.plaintext)) as { path: string; body?: Record<string, unknown> };
      hostCalls.push({ path: inner.path, body: inner.body });
      let answer: unknown;
      if (inner.path === "/agents") {
        const { auth, ...body } = inner.body as { auth: { scheme: string; host: string; expiresAt: number; signature: Hex } } & Record<string, unknown>;
        const who = await recoverMessageAddress({ message: { raw: launchAuthMessage(body, auth.host, auth.expiresAt) }, signature: auth.signature });
        if (auth.scheme !== "eip191" || who.toLowerCase() !== OWNER || auth.host !== HOST || body.ordersSigned !== true) {
          answer = { v: 1, status: 401, headers: {}, body: { v: 1, error: { code: "unauthorized", message: "not signed by the owner" } }, receipt: null };
        } else {
          const certificate = await signBirthCertificate(
            buildBirthCertificate({ agent: AGENT, owner: OWNER, templateId: String(body.template), rulesHash: keccak256(toBytes(String(body.rulesJson))), vault: VAULT, bornAt: NOW / 1000 }),
            hostKey,
          );
          answer = { v: 1, status: 201, headers: {}, body: { v: 1, agent: { name: body.name, address: AGENT, phase: "born", certificate, activateBefore: "2026-12-05T23:30:00Z" } }, receipt: null };
        }
      } else {
        answer = { v: 1, status: 200, headers: {}, body: { v: 1, agent: { name: "dca-1", address: AGENT, account: "0.0.7020300", journalTopic: "0.0.9001", ledgerTopic: "0.0.9002", erc8004AgentId: "212" } }, receipt: null };
      }
      return new Response(await opened.sealResponse(canonicalJsonBytes(answer as never)) as Uint8Array<ArrayBuffer>, { status: 200 });
    }
    return json({ error: "not found" }, 404);
  };

  const deps: LaunchDeps = {
    wallet,
    fetch: fetchFn,
    readAdmission: async (registry, address, role) => {
      expect([registry, address, role]).toEqual([REGISTRY, HOST, "fleet-host"]);
      return { admitted: true, hpkeKey: bytesToHex(hpke.publicKey), expiresAt: NOW / 1000 + 86_400 };
    },
    registry: REGISTRY,
    factory: FACTORY,
    now: () => NOW,
    sleep: async () => undefined,
    nonce: (() => {
      let n = 0;
      return () => `0x${(++n).toString(16).padStart(32, "0")}`;
    })(),
    receiptTries: 2,
  };
  return { deps, sent, signed, orders, hostCalls };
}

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
    expect(w.hostCalls.map((c) => c.path)).toEqual(["/agents", `/agents/${AGENT}/activate`]);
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
    expect(state.done).toEqual(["host", "rules", "vault", "associate", "allowances", "topic"]);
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
