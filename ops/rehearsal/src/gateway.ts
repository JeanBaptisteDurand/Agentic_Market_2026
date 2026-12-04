/**
 * The private inference gateway on the local network, and the bridge in front of it:
 *
 * 1. the gateway: a kit `Machine` (role `inference`, mock TEE serving `gatewayCompose`) with the
 *    gateway's real routes (`installGateway`: price by size, credit packs, `/model-attestation`, the
 *    provider guard, the daily budget, the large calls' front door), its provider being the mock of
 *    `mockProvider.ts` verified by `aciStandIn.ts`; admitted by route C like any machine;
 * 2. the bridge (`startBridge` of `packages/cli`, `sealcell up`), on a config folder of `out/` with
 *    the client's init wallet: every request over real HTTP to 127.0.0.1;
 * 3. what must be refused: 12 MB + 1 (bridge 413, gateway outer 413), a call over the per-call cap
 *    (I11), a 402 whose `payTo` is not the gateway (I16), the provider's attestation turned bad (I2).
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hex } from "viem";
import type { LocalAccount, Role } from "./accounts.ts";
import { OUT_DIR, REHEARSAL_ENV } from "./env.ts";
import type { FacilitatorLike } from "./facilitator.ts";
import { localClientSigner, X402_NETWORK } from "./facilitator.ts";
import { mirrorGet, sleep } from "./hedera.ts";
import { admitMachine, bootMachine, deployPkg, kit, localChainReads, localMirror, serveFetch, type LocalMachine } from "./machines.ts";
import { MOCK_API_KEY, startMockProvider, type MockProvider } from "./mockProvider.ts";
import { createRehearsalAciVerifier } from "./aciStandIn.ts";
import { record, step } from "./results.ts";

type Gw = typeof import("../../../enclave/gateway/src/index.ts");

export type GatewayContext = {
  accounts: Record<Role, LocalAccount>;
  deployments: { contracts: Record<string, { address: string; contractId: string }>; topics: Record<string, string> };
  facilitator: FacilitatorLike;
};

export type LocalGateway = LocalMachine & {
  provider: MockProvider;
  guard: InstanceType<Gw["ProviderGuard"]>;
  /** The gateway's daily provider budget (the chaos run reads what failed calls counted). */
  budget: InstanceType<Gw["ProviderBudget"]>;
  /** Sealed requests the gateway's front door received (outer), for "nothing was sent" checks. */
  sealedSeen(): number;
};

export const GATEWAY_GUARD = { refreshMs: 5_000, retryMs: 1_000 } as const;

/**
 * `options.billedErrorCoolDownMs`: the kit's cool-down after a payer's billed errors (shipped: 5 minutes); the chaos
 * run shortens it to see the payer served again within the run (docs/chaos.md § 5). Nothing else differs.
 */
export async function gatewayFlow(ctx: GatewayContext, ports: { machine: number; provider: number }, options: { billedErrorCoolDownMs?: number } = {}): Promise<LocalGateway | null> {
  const flow = "gateway";
  const gw: Gw = await import("../../../enclave/gateway/src/index.ts");
  const k = await kit();
  const d = await deployPkg();
  const enclaveRegistry = ctx.deployments.contracts["EnclaveRegistry"]!.address.toLowerCase() as `0x${string}`;
  const provider = await startMockProvider(ports.provider);
  record({ flow, step: "model provider stand-in (OpenAI and Anthropic routes, signed ACI-like attestation and receipts) on 127.0.0.1", ok: true, readback: `${provider.baseURL}, signer ${provider.signer}` });
  const url = `http://127.0.0.1:${ports.machine}`;
  const built = d.gatewayCompose({ name: "rehearsal-gateway", imageVersion: "0.1.0-rehearsal", enclaveRegistry, image: `ghcr.io/rehearsal/gateway@sha256:${"e".repeat(64)}`, publicUrl: url, port: ports.machine, redpillAcceptedComposeHashes: [`${"f".repeat(64)}`] });
  const m = await bootMachine({
    role: "inference",
    appCompose: built.appComposeJson,
    port: ports.machine,
    enclaveRegistry,
    operator: ctx.accounts.operator,
    facilitators: [ctx.facilitator as never],
    serve: false,
    config: { ...gw.GATEWAY_MACHINE_LIMITS, maxInFlightPerPayer: 20, requestTimeoutMs: gw.GATEWAY_REQUEST_TIMEOUT_MS, ...(options.billedErrorCoolDownMs === undefined ? {} : { billedErrorCoolDownMs: options.billedErrorCoolDownMs }), name: "rehearsal private inference gateway", services: [{ name: "x402", endpoint: `${url}/v1/credits` }, { name: "x402-sealed", endpoint: `${url}/sealed/v1` }] },
  });
  const guard = new gw.ProviderGuard({ verifier: createRehearsalAciVerifier(gw, { baseURL: provider.baseURL, signer: provider.signer }), ...GATEWAY_GUARD, log: m.log });
  const credits = new gw.CreditBook({ machine: m.machine.keys.address, signer: m.machine.keys.account, requireProof: true });
  const budget = new gw.ProviderBudget();
  const front = gw.installGateway({ machine: m.machine, guard, credits, costs: new k.CostMeter(), budget, log: m.log, upstream: { baseURL: provider.baseURL, apiKey: MOCK_API_KEY }, receiptAudit: "sync" });
  let sealed = 0;
  const server = await serveFetch((request) => {
    if (request.method === "POST" && new URL(request.url).pathname === "/sealed/v1") sealed++;
    return front.fetch(request);
  }, ports.machine);
  const g: LocalGateway = Object.assign(m, {
    provider,
    guard,
    budget,
    sealedSeen: () => sealed,
    close: () => {
      m.machine.stop();
      server.close();
      void provider.close();
    },
  });
  const admitted = await admitMachine(flow, m, { accounts: ctx.accounts, enclaveRegistry, machinesTopic: ctx.deployments.topics["machines"]!, expectedComposeHash: built.composeHash as Hex });
  if (!admitted) return g;
  const { afterBoot } = await import("./fleet.ts");
  await afterBoot(flow, m, ctx, enclaveRegistry);
  await step(flow, "GET /model-attestation: signed by the admitted key, ok, read by the workstation's check (verifyModelAttestation)", async () => {
    const machineCheck = await import("../../../packages/cli/src/machine.ts");
    const raw = (await (await fetch(`${url}/model-attestation`)).json()) as Record<string, unknown>;
    const checked = await machineCheck.verifyModelAttestation(raw, m.machine.keys.address, Date.now());
    if (!checked.ok) throw new Error(checked.reason);
    return { value: checked, readback: `provider ${checked.provider}, model ${checked.model}, reportHash ${checked.reportHash.slice(0, 18)}…, expires ${checked.expiresAt}; provider attestations read ${provider.attestations}` };
  });
  return g;
}

/** What one bridge call returned. */
type Call = { status: number; json: Record<string, unknown> | null; text: string; ms: number };

async function postJson(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Call> {
  const started = Date.now();
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const text = await response.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { status: response.status, json, text, ms: Date.now() - started };
}

/** A chat body of about `bytes` bytes (a long coding session: its history resent). */
function longBody(model: string, bytes: number): Record<string, unknown> {
  const chunk = "The function reads the sealed body as a stream and counts each chunk. ".repeat(14_000); // ≈ 1 MB
  const parts: Array<{ role: string; content: string }> = [];
  let size = 0;
  for (let i = 0; size < bytes; i++) {
    const content = chunk.slice(0, Math.min(chunk.length, bytes - size));
    parts.push({ role: i % 2 === 0 ? "user" : "assistant", content });
    size += content.length + 40;
  }
  parts.push({ role: "user", content: "Summarize the session in one line." });
  return { model, messages: parts };
}

type PostFn = (url: string, body: unknown, headers?: Record<string, string>) => Promise<Call>;

type CreditsFile = { credits: Array<{ model: string; remaining: number; expiresAt: string }> };

export async function bridgeFlow(ctx: GatewayContext, g: LocalGateway, readerCopyPath: string): Promise<void> {
  const flow = "bridge";
  const cfg = await import("../../../packages/cli/src/config.ts");
  const up = await import("../../../packages/cli/src/bridge/up.ts");
  const sdk = await import("@am/sdk");
  const client = ctx.accounts.client;
  mkdirSync(OUT_DIR, { recursive: true });
  const configDir = mkdtempSync(join(OUT_DIR, "bridge-config-"));
  // the init wallet as `sealcell init` writes it (0600), and the settings pointing at this machine
  writeFileSync(join(configDir, cfg.FILES.initWallet), `${JSON.stringify({ version: 1, kind: "init", keyType: "ecdsa", address: client.evmAddress, accountId: client.accountId, privateKey: client.keyHex }, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(join(configDir, cfg.FILES.settings), `${JSON.stringify({ version: 1, gatewayUrl: g.url, jsonRpcUrls: [REHEARSAL_ENV.HEDERA_JSON_RPC_URL], mirrorNodeUrl: REHEARSAL_ENV.MIRROR_NODE_URL, deploymentsPath: readerCopyPath }, null, 2)}\n`, { mode: 0o600 });
  const config = await cfg.resolveConfig({ env: { [cfg.envName("CONFIG_DIR")]: configDir, [cfg.envName("SKILLS_DIR")]: join(configDir, "skills-md") }, home: configDir });
  const c = ctx.deployments.contracts;
  const reads = await localChainReads({ enclaveRegistry: c["EnclaveRegistry"]!.address, skillRegistry: c["SkillRegistry"]!.address, receiptVotes: c["ReceiptVotes"]!.address });
  const lines: string[] = [];
  const bridge = await step(flow, "sealcell up (startBridge): 127.0.0.1 only, the gateway admitted for inference (I1), HPKE key from the chain, GPU link from /model-attestation", async () => {
    const b = await up.startBridge(config, { port: 0, reads, accountOf: async (a) => (await localMirror().getAccount(a))?.account ?? null, statusEveryMs: 0, log: (l) => lines.push(l) });
    const status = b.runtime.gateway.status();
    if (status.state !== "verified") throw new Error(`${status.state}: ${status.message}`);
    return { value: b, readback: `${b.url}; ${lines.slice(-1)[0] ?? ""}`.slice(0, 400) };
  });
  if (!bridge) return;
  const base = bridge.url;
  // the bridge requires its local token (created by `up` in the config folder, 0600): every call below sends it
  const token = await (await import("../../../packages/cli/src/wallets.ts")).readBridgeToken(configDir);
  if (token === null) {
    await bridge.close();
    throw new Error("the bridge started without a local token");
  }
  const auth = { authorization: `Bearer ${token}` };
  const post: PostFn = (url, body, headers = {}) => postJson(url, body, { ...auth, ...headers });
  const model = "deepseek/deepseek-v4.1-flash-1017";
  const facilitatorCalls = () => ctx.facilitator.calls.length;
  const creditsLeft = () => {
    try {
      return (JSON.parse(readFileSync(join(configDir, cfg.FILES.credits), "utf8")) as CreditsFile).credits.reduce((sum, e) => sum + e.remaining, 0);
    } catch {
      return null;
    }
  };
  const receiptsKept = () => {
    try {
      return readFileSync(join(configDir, cfg.FILES.receipts), "utf8").trim().split("\n").filter((l) => l.length > 0);
    } catch {
      return [];
    }
  };
  try {
    await step(flow, "GET /v1/models (OpenAI form)", async () => {
      const r = (await (await fetch(`${base}/v1/models`, { headers: auth })).json()) as { data: Array<{ id: string }> };
      return { value: r, readback: r.data.map((x) => x.id).join(", ") };
    });

    // 1. a small call: one credit pack bought in x402 (10 units, 0.15 USDC), one unit used
    const before = await usdc([client.accountId, g.machine.state.account ?? ""]);
    const first = await step(flow, "POST /v1/chat/completions (small): credit pack bought in x402 (I16 payTo check, facilitator verify + settle), sealed call, receipt checked and kept", async () => {
      const r = await post(`${base}/v1/chat/completions`, { model, messages: [{ role: "user", content: "Say hello in five words." }] });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}: ${r.text.slice(0, 300)}`);
      const content = ((r.json?.["choices"] as Array<{ message: { content: string } }>) ?? [])[0]?.message.content;
      return { value: r, readback: `200 in ${r.ms} ms: "${content}"; credits left ${creditsLeft()}; receipts kept ${receiptsKept().length}` };
    });
    if (first) {
      await step(flow, "the credit pack's payment on the mirror node: client -0.15 USDC, gateway +0.15 USDC (one transfer)", async () => {
        const settle = [...ctx.facilitator.calls].reverse().find((x) => x.op === "settle" && x.ok);
        if (!settle?.transaction) throw new Error(`no settlement; facilitator ${JSON.stringify(ctx.facilitator.calls.slice(-3))}`);
        const tx = sdk.toDashTransactionId(settle.transaction);
        const json = await mirrorGet<{ transactions: Array<{ result: string; token_transfers: Array<{ account: string; amount: number; token_id: string }> }> }>(REHEARSAL_ENV.MIRROR_NODE_URL, `/api/v1/transactions/${tx}`);
        const t = json.transactions[0]!;
        const legs = t.token_transfers.filter((x) => x.token_id === sdk.HEDERA_TESTNET_EXTERNAL.usdc.tokenId);
        const toGateway = legs.find((x) => x.account === g.machine.state.account)?.amount ?? 0;
        if (t.result !== "SUCCESS" || toGateway !== 150_000) throw new Error(`${t.result}: ${JSON.stringify(legs)}`);
        return { value: t, txs: [tx], readback: `${t.result}: ${legs.map((x) => `${x.account} ${x.amount}`).join(", ")}` };
      });
      await step(flow, "the kept receipt: signed by the admitted gateway key (sdk verifyReceipt), role inference, payer = the init wallet, 0.015 USDC (one unit)", async () => {
        const kept = receiptsKept();
        const last = sdk.signedReceiptFromJson(kept.at(-1)!);
        const v = await sdk.verifyReceipt(last, { expectedSigner: g.machine.keys.address });
        if (!v.ok) throw new Error(v.reason);
        if (v.receipt.role !== "inference" || v.receipt.payer.toLowerCase() !== client.evmAddress || v.receipt.amount !== "15000") throw new Error(JSON.stringify(v.receipt));
        return { value: v, readback: `receipt ${v.receiptHash.slice(0, 18)}…, payment ${v.receipt.payment}, gpuCheckHash ${String((v.receipt as Record<string, unknown>)["gpuCheckHash"] ?? "").slice(0, 18)}…` };
      });
    }
    const after = await usdc([client.accountId, g.machine.state.account ?? ""]);
    record({ flow, step: "balances after the first call (client, gateway)", ok: true, readback: `client ${after[client.accountId]! - before[client.accountId]!}, gateway ${after[g.machine.state.account ?? ""]! - before[g.machine.state.account ?? ""]!}` });

    await step(flow, "POST /v1/messages (Anthropic form, anthropic-version forwarded): from the same pack, no new payment", async () => {
      const calls = facilitatorCalls();
      const r = await post(`${base}/v1/messages`, { model, max_tokens: 64, messages: [{ role: "user", content: "One word." }] }, { "anthropic-version": "2023-06-01" });
      if (r.status !== 200 || r.json?.["type"] !== "message") throw new Error(`HTTP ${r.status}: ${r.text.slice(0, 300)}`);
      if (facilitatorCalls() !== calls) throw new Error("a new payment was made");
      return { value: r, readback: `200, type message, provider path ${g.provider.completions.at(-1)?.path}; credits left ${creditsLeft()}` };
    });
    await step(flow, "POST /v1/chat/completions with stream: true: the complete answer re-emitted as SSE by the bridge", async () => {
      const r = await post(`${base}/v1/chat/completions`, { model, stream: true, messages: [{ role: "user", content: "Stream please." }] });
      if (r.status !== 200 || !r.text.includes("data: ") || !r.text.includes("[DONE]")) throw new Error(`HTTP ${r.status}: ${r.text.slice(0, 200)}`);
      return { value: r, readback: `${r.text.split("\n").filter((l) => l.startsWith("data: ")).length} SSE data lines; provider got stream=false` };
    });
    await step(flow, "POST /v1/messages/count_tokens: answered by the bridge itself, nothing sent to any machine", async () => {
      const seen = g.sealedSeen();
      const providerCalls = g.provider.completions.length;
      const r = await post(`${base}/v1/messages/count_tokens`, { model, messages: [{ role: "user", content: "How many tokens is this sentence, roughly?" }] }, { "anthropic-version": "2023-06-01" });
      if (r.status !== 200 || typeof r.json?.["input_tokens"] !== "number") throw new Error(`HTTP ${r.status}: ${r.text.slice(0, 200)}`);
      if (g.sealedSeen() !== seen || g.provider.completions.length !== providerCalls) throw new Error("a request reached the gateway");
      return { value: r, readback: `input_tokens ${r.json["input_tokens"]}; gateway sealed requests unchanged (${seen})` };
    });

    // 2. a long session: several MB, priced by size from the pack
    await step(flow, "a long session of ~4.5 MB (POST /v1/chat/completions): 5 size units from the pack, the gateway counts the same units on the bytes it reads, receipt 0.075 USDC", async () => {
      const leftBefore = creditsLeft();
      const body = longBody(model, 4_500_000);
      const r = await post(`${base}/v1/chat/completions`, body);
      if (r.status !== 200) throw new Error(`HTTP ${r.status}: ${r.text.slice(0, 300)}`);
      const last = sdk.signedReceiptFromJson(receiptsKept().at(-1)!);
      if (last.receipt.amount !== "75000") throw new Error(`receipt amount ${last.receipt.amount}`);
      return { value: r, readback: `200 in ${r.ms} ms, ${Buffer.byteLength(JSON.stringify(body))} bytes; credits ${leftBefore} -> ${creditsLeft()}; provider got ${g.provider.completions.at(-1)?.bytes} bytes; receipt amount ${last.receipt.amount}` };
    });
    await step(flow, "the longest session the price allows (~11.5 MB, 12 units, 0.18 USDC): more than a pack, so one x402 payment of exactly that price (I11: under the 0.20 per-call cap)", async () => {
      const calls = facilitatorCalls();
      const body = longBody(model, 11_500_000);
      const r = await post(`${base}/v1/chat/completions`, body);
      if (r.status !== 200) throw new Error(`HTTP ${r.status}: ${r.text.slice(0, 300)}`);
      const last = sdk.signedReceiptFromJson(receiptsKept().at(-1)!);
      const settle = ctx.facilitator.calls.slice(calls).find((x) => x.op === "settle" && x.ok);
      if (!settle?.transaction) throw new Error(`no settlement for this call; facilitator ${JSON.stringify(ctx.facilitator.calls.slice(calls))}`);
      const settledTx = sdk.toDashTransactionId(settle.transaction);
      if (last.receipt.amount !== "180000") throw new Error(`receipt amount ${last.receipt.amount}, expected 180000`);
      if (last.receipt.payment.startsWith("credit:") || last.receipt.payment !== settledTx) throw new Error(`receipt payment ${last.receipt.payment}, expected the settled transaction ${settledTx} (per call, not from the pack)`);
      return { value: r, txs: [settledTx], readback: `200 in ${r.ms} ms, ${Buffer.byteLength(JSON.stringify(body))} bytes; receipt amount ${last.receipt.amount}; payment ${last.receipt.payment}` };
    });
    await step(flow, "12 MB + 1 to the bridge: 413 before anything is verified, paid or sealed", async () => {
      const seen = g.sealedSeen();
      const calls = facilitatorCalls();
      const r = await post(`${base}/v1/chat/completions`, JSON.stringify(longBody(model, 12_100_000)));
      if (r.status !== 413) throw new Error(`HTTP ${r.status}: ${r.text.slice(0, 200)}`);
      if (g.sealedSeen() !== seen || facilitatorCalls() !== calls) throw new Error("something was sent or paid");
      return { value: r, readback: `413: ${String((r.json?.["error"] as { message?: string } | undefined)?.message ?? "").slice(0, 160)}` };
    });
    await step(flow, "13 MB of sealed bytes straight to the gateway's /sealed/v1: outer 413 (its 12 MB + 64 KiB limit), nothing opened or paid", async () => {
      const calls = facilitatorCalls();
      const providerCalls = g.provider.completions.length;
      const response = await fetch(`${g.url}/sealed/v1`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(13_000_000) });
      await response.arrayBuffer().catch(() => undefined);
      if (response.status !== 413) throw new Error(`HTTP ${response.status}`);
      if (facilitatorCalls() !== calls || g.provider.completions.length !== providerCalls) throw new Error("something was paid or forwarded");
      return { value: response.status, readback: "413" };
    });

    // 3. I11, I16, I2
    await step(flow, "I11: a 4.5 MB GLM-5.3 call (5 units x 0.05 = 0.25 USDC) over the 0.20 per-call cap: 402 from the bridge, nothing signed", async () => {
      const calls = facilitatorCalls();
      const r = await post(`${base}/v1/chat/completions`, longBody("z-ai/glm-5.3", 4_500_000));
      if (r.status !== 402 || facilitatorCalls() !== calls) throw new Error(`HTTP ${r.status}, facilitator calls ${calls} -> ${facilitatorCalls()}: ${r.text.slice(0, 200)}`);
      return { value: r, readback: `402: ${String((r.json?.["error"] as { message?: string } | undefined)?.message ?? "").slice(0, 200)}` };
    });
    await impostorPayee(ctx, g, reads);
    await providerTurnsBad(g, base, model, facilitatorCalls, post);

    await step(flow, "GET /local/status: leak counter (sent in clear to unverified machines), today's spending, the gateway", async () => {
      const s = (await (await fetch(`${base}/local/status`, { headers: auth })).json()) as Record<string, unknown>;
      return { value: s, readback: JSON.stringify(s).slice(0, 500) };
    });
    await step(flow, "the gateway's ledger-<agent> on the mirror node: revenue lines of the pack and of the per-call payment", async () => {
      await sleep(5000);
      const r = await localMirror().readTopic(g.machine.state.ledgerTopic!, {});
      const kinds = r.messages.map((m) => (JSON.parse(new TextDecoder().decode(m.bytes)) as { line?: { kind?: string; amount?: string } }).line).map((l) => `${l?.kind}:${l?.amount}`);
      if (!kinds.some((x) => x.startsWith("revenue:"))) throw new Error(`no revenue line: ${kinds.join(", ")}`);
      return { value: kinds, readback: `${kinds.length} lines: ${kinds.join(", ")}` };
    });
  } finally {
    await bridge.close();
    record({ flow, step: "bridge log (terminal lines)", ok: true, readback: lines.join(" | ").slice(0, 600) });
  }
}

/** I16: a 402 that asks the init wallet to pay another account than the admitted gateway: refused before signing. */
async function impostorPayee(ctx: GatewayContext, g: LocalGateway, reads: Awaited<ReturnType<typeof localChainReads>>): Promise<void> {
  const flow = "bridge";
  const sdk = await import("@am/sdk");
  const cliPay = await import("../../../packages/cli/src/payments.ts");
  const cliSpend = await import("../../../packages/cli/src/spend.ts");
  const core = await import("../../../packages/cli/node_modules/@x402/core/dist/esm/http/index.mjs");
  const spare = ctx.accounts.spare;
  const requirements = {
    scheme: "exact",
    network: X402_NETWORK,
    asset: sdk.HEDERA_TESTNET_EXTERNAL.usdc.tokenId,
    amount: "150000",
    payTo: spare.accountId,
    maxTimeoutSeconds: 60,
    extra: { feePayer: ctx.accounts.facilitator.accountId },
  };
  const header = core.encodePaymentRequiredHeader({ x402Version: 2, error: "payment required", resource: { url: `${g.url}/v1/credits`, description: "a pack", mimeType: "application/json" }, accepts: [requirements] } as never);
  const server = await serveFetch(() => new Response(JSON.stringify({ error: "payment required" }), { status: 402, headers: { "content-type": "application/json", "payment-required": header } }), 18_111);
  try {
    await step(flow, "I16: an impostor at the gateway's place asks the init wallet to pay another account (not admitted, not the agentWallet): refused before signing", async () => {
      const calls = ctx.facilitator.calls.length;
      const payer = cliPay.createX402Payer({ signer: localClientSigner(ctx.accounts.client) as never, guard: cliSpend.createFileSpendGuard({ path: `${OUT_DIR}/spend-impostor.json`, caps: sdk.INIT_WALLET_CAPS }), payToReads: reads });
      const agentId = g.machine.state.erc8004AgentId?.toString() ?? null;
      try {
        await payer.fetchPaying("http://127.0.0.1:18111/v1/credits", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }, { role: "inference", agentId, payee: g.machine.keys.address });
      } catch (error) {
        if (error instanceof cliPay.PaymentRefusedError && ctx.facilitator.calls.length === calls) return { value: true, readback: `${error.code}: ${error.message.slice(0, 220)}` };
        throw error;
      }
      throw new Error("the payer signed a payment to the impostor");
    });
  } finally {
    server.close();
  }
}

/** I2: the provider's attestation turns bad; the gateway answers 503 and forwards nothing; then back. */
async function providerTurnsBad(g: LocalGateway, base: string, model: string, facilitatorCalls: () => number, post: PostFn): Promise<void> {
  const flow = "bridge";
  g.provider.mode = "bad-quote";
  await sleep(GATEWAY_GUARD.refreshMs + 500);
  try {
    await step(flow, "I2: the provider's hardware check fails (id-1): GET /model-attestation 503, signed ok:false", async () => {
      const r = await fetch(`${g.url}/model-attestation`);
      const body = (await r.json()) as Record<string, unknown>;
      if (r.status !== 503 || body["ok"] !== false) throw new Error(`HTTP ${r.status}: ${JSON.stringify(body).slice(0, 200)}`);
      return { value: body, readback: `503: ${String(body["reason"]).slice(0, 200)}` };
    });
    await step(flow, "I2: a chat call through the bridge meanwhile: 503 from the gateway before any payment, nothing forwarded to the provider", async () => {
      const providerCalls = g.provider.completions.length;
      const calls = facilitatorCalls();
      const r = await post(`${base}/v1/chat/completions`, { model, messages: [{ role: "user", content: "Are you there?" }] });
      if (r.status !== 503 || g.provider.completions.length !== providerCalls) throw new Error(`HTTP ${r.status}, provider calls ${providerCalls} -> ${g.provider.completions.length}: ${r.text.slice(0, 200)}`);
      if (facilitatorCalls() !== calls) throw new Error(`a payment was made: facilitator calls ${calls} -> ${facilitatorCalls()}`);
      return { value: r, readback: `503: ${String((r.json?.["error"] as { message?: string } | undefined)?.message ?? "").slice(0, 220)}` };
    });
  } finally {
    g.provider.mode = "good";
    await sleep(GATEWAY_GUARD.retryMs + 500);
  }
  await step(flow, "the provider verified again: the next call is served", async () => {
    let r: Call | null = null;
    for (let i = 0; i < 5 && (r === null || r.status !== 200); i++) {
      r = await post(`${base}/v1/chat/completions`, { model, messages: [{ role: "user", content: "Back?" }] });
      if (r.status !== 200) await sleep(1500);
    }
    if (r?.status !== 200) throw new Error(`HTTP ${r?.status}: ${r?.text.slice(0, 200)}`);
    return { value: r, readback: "200" };
  });
}

export async function usdc(ids: string[]): Promise<Record<string, bigint>> {
  const { usdcBalances } = await import("./skill.ts");
  return usdcBalances(ids.filter((x) => x !== ""));
}

