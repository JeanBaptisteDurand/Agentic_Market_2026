/**
 * The chaos rehearsal (`node ops/rehearsal/src/run.ts chaos [provider facilitator relay mirror consensus]`, after
 * `setup`; report: docs/chaos.md). The product's real code runs on the local network as in the other flows
 * (the gateway and its bridge, a sealed skill paid in x402, the fleet host with a Smart DCA+ agent that buys its
 * AI decisions and a Sentinel, the indexer and its settlement audit, the faucet), then the infrastructure it does
 * not control fails on purpose, one fault at a time:
 *
 * 5. the model provider answers 5xx, slowly, or not at all;
 * 4. the x402 facilitator is down (verify and settle), down at settle only, or loses its answer after settling;
 * 1. the JSON-RPC relay is paused 60 s (an agent's turns, a skill payment, a launch, the Sentinel's pause);
 * 2. the mirror node's read side is paused, then its importer (the indexer, the settlement audit, the fleet
 *    host's reads, the bridge's admission check, the faucet);
 * 3. the consensus node is restarted in the middle of a payment.
 *
 * For each: what the user is told, whether money moved wrongly (a charge without delivery, a double charge,
 * revenue without a settlement), whether each piece came back by itself, and how long it took. Only the
 * containers of this lane's local network are touched (`faults.ts`), and every paused one is unpaused at the end.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hexToBytes } from "viem";
import { localAccounts, type LocalAccount } from "./accounts.ts";
import { OUT_DIR, REHEARSAL_ENV } from "./env.ts";
import { createLocalFacilitator, localClientSigner, pointX402SdkAtLocalNode } from "./facilitator.ts";
import { createNetworkFaults, switchableFacilitator, waitUntil, type FaultTarget, type NetworkFaults } from "./faults.ts";
import { localClient, sleep } from "./hedera.ts";
import { localChainReads, localMirror, localRpc, type LocalMachine } from "./machines.ts";
import { applyLocalProfile, refusedUrls } from "./profile.ts";
import { record, step } from "./results.ts";
import type { LocalStandIns } from "./setup.ts";

const FLOW = "chaos";
export const CHAOS_FAULTS = ["provider", "facilitator", "relay", "mirror", "consensus"] as const;
export type ChaosFault = (typeof CHAOS_FAULTS)[number];

/** The kit's cool-down after a payer's billed errors, shortened for the run (shipped: 5 minutes). */
export const CHAOS_BILLED_COOL_DOWN_MS = 60_000;
const MODEL = "deepseek/deepseek-v4.1-flash-1017";

type Call = { status: number; text: string; ms: number; json: Record<string, unknown> | null };

/** A short JSON POST (or the network error, as status 0). */
async function postJson(url: string, body: unknown, headers: Record<string, string> = {}, timeoutMs = 200_000): Promise<Call> {
  const started = Date.now();
  try {
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: response.status, text, ms: Date.now() - started, json };
  } catch (error) {
    return { status: 0, text: error instanceof Error ? `${error.name}: ${error.message}` : String(error), ms: Date.now() - started, json: null };
  }
}

function errorText(call: Call): string {
  const e = call.json?.["error"];
  const message = typeof e === "object" && e !== null ? (e as { message?: unknown }).message : e;
  return `${call.status}: ${String(message ?? call.text).slice(0, 220)}`;
}

/** The relay answers chain 298 within 3 s. */
async function relayUp(): Promise<boolean> {
  const r = await postJson(REHEARSAL_ENV.HEDERA_JSON_RPC_URL, { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }, { connection: "close" }, 3000);
  return r.json?.["result"] === "0x12a";
}

/** The mirror node's REST API answers within 3 s. */
async function mirrorUp(): Promise<boolean> {
  const r = await fetch(`${REHEARSAL_ENV.MIRROR_NODE_URL}/api/v1/network/nodes?limit=1`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
  return r !== null && r.ok;
}

/** The mirror node's newest transaction, as its REST API shows it (consensus seconds), or null. */
async function mirrorHead(): Promise<number | null> {
  const r = await fetch(`${REHEARSAL_ENV.MIRROR_NODE_URL}/api/v1/transactions?limit=1&order=desc`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
  if (r === null || !r.ok) return null;
  const json = (await r.json()) as { transactions?: Array<{ consensus_timestamp?: string }> };
  const ts = json.transactions?.[0]?.consensus_timestamp;
  return ts === undefined ? null : Number(ts.split(".")[0]);
}

async function usdcOf(ids: string[]): Promise<Record<string, bigint>> {
  const { usdcBalances } = await import("./skill.ts");
  return usdcBalances(ids);
}

/** Sends Circle USDC from the treasury (setup's stand-in) to an account. */
async function fundUsdc(from: LocalAccount, tokenId: string, to: string, amount: bigint): Promise<string> {
  const { TransferTransaction, TokenId, AccountId } = await import("@hiero-ledger/sdk");
  const client = localClient(from.accountId, from.key);
  try {
    const tx = await new TransferTransaction()
      .addTokenTransfer(TokenId.fromString(tokenId), AccountId.fromString(from.accountId), -Number(amount))
      .addTokenTransfer(TokenId.fromString(tokenId), AccountId.fromString(to), Number(amount))
      .execute(client);
    await tx.getReceipt(client);
    return tx.transactionId.toString();
  } finally {
    client.close();
  }
}

type World = Awaited<ReturnType<typeof buildWorld>>;

/** Everything the faults act on, booted with the other flows' own code. */
async function buildWorld() {
  const standIns = JSON.parse(readFileSync(`${OUT_DIR}/stand-ins.json`, "utf8")) as LocalStandIns;
  await applyLocalProfile(standIns);
  pointX402SdkAtLocalNode();
  const accounts = await localAccounts(REHEARSAL_ENV.MIRROR_NODE_URL);
  const { readerCopy } = await import("./flows.ts");
  const reader = readerCopy();
  const deployments = reader.deployments;
  const contracts = deployments.contracts;
  const closers: Array<() => void | Promise<void>> = [];
  const faults = createNetworkFaults();
  const listed = faults.list();
  record({ flow: FLOW, step: "the fault targets of THIS lane's local network (compose project hedera-local, started from this checkout's tool), listed once", ok: ["relay", "rest", "web3", "importer", "network-node"].every((s) => listed[s] !== undefined), readback: Object.entries(listed).map(([s, n]) => `${s}=${n}`).join(", ") });
  const facilitator = switchableFacilitator(createLocalFacilitator(accounts.facilitator));
  const ctx = { accounts, deployments: deployments as never, facilitator };

  // the gateway (the provider stand-in behind it) and the template skill machine
  const { gatewayFlow } = await import("./gateway.ts");
  const gw = await gatewayFlow(ctx, { machine: 18_203, provider: 18_210 }, { billedErrorCoolDownMs: CHAOS_BILLED_COOL_DOWN_MS });
  if (gw === null || gw.machine.state.erc8004AgentId === null) throw new Error("the gateway did not come up");
  closers.push(gw.close);
  const { skillFlow } = await import("./skill.ts");
  const skill = await skillFlow(ctx, 18_201);
  if (skill === null) throw new Error("the skill machine did not come up");
  closers.push(skill.close);
  // the machine sees its admission at its next poll, then registers its identity
  const deadline = Date.now() + 120_000;
  while ((!skill.machine.admitted || skill.machine.state.erc8004AgentId === null) && Date.now() < deadline) await sleep(1000);
  if (!skill.machine.admitted) throw new Error("the skill machine is not admitted (run `run.ts setup` first: a skill version is published once per network)");

  // the indexer (fleet names, the ledgers and their settlement audit)
  const { startIndexerHttp } = await import("./indexer.ts");
  const api = await startIndexerHttp({ readerCopy: reader.path, accounts, manifestDirs: [`${OUT_DIR}/skill`], port: 18_221 });
  closers.push(api.close);

  // the fleet host with the gateway, the owner's tools
  const chain = await localChainReads({ enclaveRegistry: contracts["EnclaveRegistry"]!.address, skillRegistry: contracts["SkillRegistry"]?.address ?? null, receiptVotes: contracts["ReceiptVotes"]?.address ?? null });
  const fleet = await import("./fleet.ts");
  const fctx = { accounts, deployments, standIns, facilitators: [facilitator as never], apiBaseUrl: api.url };
  const host = await fleet.fleetHostFlow(fctx, 18_202, { url: gw.url, chain });
  if (host === null) throw new Error("the fleet host did not come up");
  closers.push(host.close);
  const { tools, dialogs } = await fleet.ownerTools(fctx, host);

  // the bridge (sealcell up) on the client's init wallet
  const bridge = await startChaosBridge(accounts.client, gw.url, reader.path, contracts);
  closers.push(bridge.close);

  return { accounts, deployments, contracts, standIns, faults, facilitator, gw, skill, api, host, tools, dialogs, bridge, closers, chain };
}

/** `sealcell up` on a throwaway config folder of out/ with the client's init wallet, its clock movable (`skewMs`). */
async function startChaosBridge(client: LocalAccount, gatewayUrl: string, readerPath: string, contracts: Record<string, { address: string }>) {
  const cfg = await import("../../../packages/cli/src/config.ts");
  const up = await import("../../../packages/cli/src/bridge/up.ts");
  mkdirSync(OUT_DIR, { recursive: true });
  const configDir = mkdtempSync(join(OUT_DIR, "chaos-bridge-"));
  writeFileSync(join(configDir, cfg.FILES.initWallet), `${JSON.stringify({ version: 1, kind: "init", keyType: "ecdsa", address: client.evmAddress, accountId: client.accountId, privateKey: client.keyHex }, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(join(configDir, cfg.FILES.settings), `${JSON.stringify({ version: 1, gatewayUrl, jsonRpcUrls: [REHEARSAL_ENV.HEDERA_JSON_RPC_URL], mirrorNodeUrl: REHEARSAL_ENV.MIRROR_NODE_URL, deploymentsPath: readerPath }, null, 2)}\n`, { mode: 0o600 });
  const config = await cfg.resolveConfig({ env: { [cfg.envName("CONFIG_DIR")]: configDir, [cfg.envName("SKILLS_DIR")]: join(configDir, "skills-md") }, home: configDir });
  const reads = await localChainReads({ enclaveRegistry: contracts["EnclaveRegistry"]!.address, skillRegistry: contracts["SkillRegistry"]!.address, receiptVotes: contracts["ReceiptVotes"]!.address });
  const clock = { skewMs: 0 };
  const lines: string[] = [];
  const b = await up.startBridge(config, { port: 0, reads, accountOf: async (a) => (await localMirror().getAccount(a))?.account ?? null, statusEveryMs: 0, log: (l) => lines.push(l), now: () => Date.now() + clock.skewMs });
  const token = await (await import("../../../packages/cli/src/wallets.ts")).readBridgeToken(configDir);
  if (token === null) throw new Error("the bridge started without a local token");
  const auth = { authorization: `Bearer ${token}` };
  const credits = () => {
    try {
      return (JSON.parse(readFileSync(join(configDir, cfg.FILES.credits), "utf8")) as { credits: Array<{ remaining: number }> }).credits.reduce((s, e) => s + e.remaining, 0);
    } catch {
      return 0;
    }
  };
  const receipts = () => {
    try {
      return readFileSync(join(configDir, cfg.FILES.receipts), "utf8").trim().split("\n").filter((l) => l.length > 0).length;
    } catch {
      return 0;
    }
  };
  return {
    clock,
    lines,
    credits,
    receipts,
    chat: (content: string, timeoutMs?: number) => postJson(`${b.url}/v1/chat/completions`, { model: MODEL, messages: [{ role: "user", content }] }, auth, timeoutMs),
    status: async () => (await (await fetch(`${b.url}/local/status`, { headers: auth })).json()) as Record<string, unknown>,
    gatewayState: () => b.runtime.gateway.status(),
    close: () => b.close(),
  };
}

/** One paid sealed call of the template skill, as the CLI's payer makes it (I16 then x402); never throws. */
async function skillCall(w: World): Promise<{ ok: boolean; ms: number; outcome: string; tx: string | null; signed: boolean }> {
  const sdk = await import("@am/sdk");
  const cliChain = await import("../../../packages/cli/src/chain.ts");
  const cliPay = await import("../../../packages/cli/src/payments.ts");
  const cliSpend = await import("../../../packages/cli/src/spend.ts");
  const cliSealed = await import("../../../packages/cli/src/sealed.ts");
  const { SKILL_PRICE } = await import("./skill.ts");
  const m = w.skill;
  const started = Date.now();
  const reads = cliChain.chainReadsFrom({ rpc: localRpc(), mirror: localMirror(), contracts: { enclaveRegistry: w.contracts["EnclaveRegistry"]!.address, skillRegistry: w.contracts["SkillRegistry"]!.address, receiptVotes: w.contracts["ReceiptVotes"]!.address }, identityRegistry: sdk.HEDERA_TESTNET_EXTERNAL.erc8004.identity });
  // a payment was signed and sent when the facilitator was asked to verify it (or the payer says so)
  const verifiesBefore = w.facilitator.calls.filter((c) => c.op === "verify").length;
  const sent = () => w.facilitator.calls.filter((c) => c.op === "verify").length > verifiesBefore;
  try {
    const admission = await reads.admissionOf(m.machine.keys.address, m.role);
    if (!admission) return { ok: false, ms: Date.now() - started, outcome: "the machine's admission could not be read (nothing signed)", tx: null, signed: false };
    const payer = cliPay.createX402Payer({ signer: localClientSigner(w.accounts.client) as never, guard: cliSpend.createFileSpendGuard({ path: `${OUT_DIR}/spend-chaos.json`, caps: sdk.INIT_WALLET_CAPS }), payToReads: reads });
    const sealed = await cliSealed.sealInner(hexToBytes(admission.hpkeKey), { v: 1, method: "POST", path: "/run", headers: {}, body: { document: `chaos ${Date.now()}` } } as never);
    const r = await payer.fetchPaying(`${m.url}/sealed/v1`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: sealed.sealed.message as unknown as RequestInit["body"] }, { role: m.role, agentId: m.machine.state.erc8004AgentId?.toString() ?? null, payee: m.machine.keys.address, exactAmount: SKILL_PRICE });
    const bytes = new Uint8Array(await r.response.arrayBuffer());
    if (r.response.status !== 200) return { ok: false, ms: Date.now() - started, outcome: `outer ${r.response.status}: ${new TextDecoder().decode(bytes).slice(0, 200)}`, tx: null, signed: true };
    const inner = await cliSealed.openInner(sealed, bytes);
    return { ok: inner.status === 200 && inner.receipt !== null, ms: Date.now() - started, outcome: `inner ${inner.status}, receipt ${inner.receipt ? "signed" : "none"}`, tx: r.payment?.transactionId ?? null, signed: true };
  } catch (error) {
    const signed = sent() || (error instanceof cliPay.PaymentRefusedError && !error.nothingSigned);
    return { ok: false, ms: Date.now() - started, outcome: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 300) : String(error), tx: null, signed };
  }
}

type JournalRow = { type?: string; decision: string; reason: string | null; link: string | null; isRefusal?: boolean; at?: number | string };

async function journal(w: World, agent: string): Promise<JournalRow[]> {
  const out = (await w.tools.call("fleet_logs", { agent, limit: 50 }).catch(() => ({ ok: false }))) as { ok: boolean; lines?: JournalRow[] };
  return out.lines ?? [];
}

const swaps = (rows: JournalRow[]) => rows.filter((r) => r.type === "action" && r.link !== null && !r.isRefusal && /^Bought /.test(r.decision)).length;
const rowText = (rows: JournalRow[], n = 5) => rows.slice(0, n).map((r) => `${r.type ?? "?"}: ${r.decision}${r.reason ? ` (${r.reason})` : ""}`).join(" | ").slice(0, 600);

/** The revenue lines of the indexer, counted by settlement verdict. */
async function auditCounts(w: World): Promise<{ counts: Record<string, number>; refused: string[]; status: number }> {
  const r = await fetch(`${w.api.url}/api/ledger?kind=revenue&limit=500`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (r === null) return { counts: {}, refused: [], status: 0 };
  if (!r.ok) return { counts: {}, refused: [], status: r.status };
  const rows = (((await r.json()) as { lines?: Array<{ ledgerTopic: string; sequence: number; amount: string; settlement?: { status: string; reason: string | null } | null }> }).lines ?? []);
  const counts: Record<string, number> = { verified: 0, pending: 0, refused: 0, none: 0 };
  for (const row of rows) counts[row.settlement?.status ?? "none"] = (counts[row.settlement?.status ?? "none"] ?? 0) + 1;
  return { counts, refused: rows.filter((x) => x.settlement?.status === "refused").map((x) => `${x.ledgerTopic}#${x.sequence} ${x.amount}: ${x.settlement?.reason}`), status: 200 };
}

/** The revenue lines a machine wrote on its ledger (read on the mirror node). */
async function revenueLines(m: LocalMachine): Promise<number> {
  if (m.machine.state.ledgerTopic === null) return 0;
  const r = await localMirror().readTopic(m.machine.state.ledgerTopic, {});
  return r.messages.filter((x) => (JSON.parse(new TextDecoder().decode(x.bytes)) as { line?: { kind?: string } }).line?.kind === "revenue").length;
}

/** Waits for the machine's ledger lines to reach the mirror node (its writes are queued). */
async function revenueSettled(m: LocalMachine): Promise<number> {
  await m.machine.ledger.flush().catch(() => undefined);
  await sleep(4000);
  return revenueLines(m);
}

/** The gateway's last log events about sealed calls and its provider (no content: events and statuses only). */
const gatewayLog = (w: World) => w.gw.logs.filter((l) => /sealed\.|upstream\.|guard|billed/.test(l)).slice(-8).join(" | ").slice(0, 1200);
/** The skill machine's last log events about payments. */
const skillLog = (w: World) => w.skill.logs.filter((l) => /x402|sealed\.|settle/.test(l)).slice(-6).join(" | ").slice(0, 1200);

/** The vaults the owner created on the factory (under its EVM alias and its long-zero address), or null when unreadable. */
async function ownerVaults(w: World): Promise<number | null> {
  const { decodeFunctionResult, encodeFunctionData } = await import("viem");
  const sdk = await import("@am/sdk");
  const abi = [{ type: "function", name: "vaultsOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ name: "", type: "address[]" }] }] as const;
  const factory = w.contracts["AgentVaultFactory"]?.address;
  if (!factory) return null;
  try {
    let n = 0;
    for (const owner of [w.accounts.owner.evmAddress, sdk.toLongZeroAddress(w.accounts.owner.accountId)]) {
      const raw = await localRpc().ethCall({ to: factory, data: encodeFunctionData({ abi, functionName: "vaultsOf", args: [owner] }) });
      n += decodeFunctionResult({ abi, functionName: "vaultsOf", data: raw }).length;
    }
    return n;
  } catch {
    return null;
  }
}

/** The client's own settlements (the facilitator is shared: the AI agent pays the gateway through it too). */
const clientSettles = (w: World): number => w.facilitator.calls.filter((c) => c.op === "settle" && c.ok && c.payer === w.accounts.client.accountId).length;

/** A fault window: the action, then the release in `finally`, so a failure never leaves a container paused. */
async function withPaused<T>(faults: NetworkFaults, target: FaultTarget, run: () => Promise<T>): Promise<T> {
  const names = faults.pause(target);
  record({ flow: FLOW, step: `docker pause ${names.join(", ")} (${target})`, ok: names.length > 0, readback: new Date().toISOString() });
  try {
    return await run();
  } finally {
    const back = faults.unpause(target);
    record({ flow: FLOW, step: `docker unpause ${back.join(", ")} (${target})`, ok: true, readback: new Date().toISOString() });
  }
}

const seconds = (ms: number | null) => (ms === null ? "never (within the limit)" : `${(ms / 1000).toFixed(1)} s`);

// ---------------------------------------------------------------- the agents of the run

/** A Smart DCA+ agent WITH AI that buys every 2 minutes (its turns run through the faults), and a Sentinel on its vault. */
async function launchAgents(w: World): Promise<{ agent: { id: string; vault: string; vaultAddress: string; account: string }; sentinel: { id: string } | null }> {
  const plan = await step(FLOW, "fleet_plan: Smart DCA+ with AI, every 2 minutes (a turn inside most fault windows; every minute is over the 20 USDC AI cap for a day)", async () => {
    const out = (await w.tools.call("fleet_plan", { instruction: "Buy HBAR every 2 minutes when it's cheap, max 50 USDC a day, 0.5 USDC per trade, for 1 day" })) as { ok: boolean; draft?: { draftId: string; summary: string }; error?: { message: string } };
    if (!out.ok || !out.draft) throw new Error(out.error?.message ?? "no draft");
    return { value: out.draft, readback: out.draft.summary };
  });
  if (!plan) throw new Error("no draft");
  const agent = await step(FLOW, "fleet_launch: the AI agent", async () => {
    const out = (await w.tools.call("fleet_launch", { draftId: plan.draftId })) as { ok: boolean; agent?: { id: string; vault: string; vaultAddress: string; account: string }; message?: string; error?: { code: string; message: string } };
    if (!out.ok || !out.agent) throw new Error(`${out.error?.code}: ${out.error?.message}`);
    return { value: out.agent, readback: out.message ?? "" };
  });
  if (!agent) throw new Error("no agent");
  const first = await waitUntil(async () => swaps(await journal(w, agent.id)) > 0, { timeoutMs: 300_000, everyMs: 4000 });
  record({ flow: FLOW, step: "baseline: the AI agent's first swap (decision bought from the gateway, then the swap)", ok: first !== null, readback: `after ${seconds(first)}; ${rowText(await journal(w, agent.id))}` });
  const sPlan = await step(FLOW, "fleet_plan: a Sentinel on the AI agent's vault", async () => {
    const out = (await w.tools.call("fleet_plan", { instruction: `Watch ${agent.id} and pause it if the oracles disagree, for 3 days` })) as { ok: boolean; draft?: { draftId: string; summary: string }; error?: { message: string } };
    if (!out.ok || !out.draft) throw new Error(out.error?.message ?? "no draft");
    return { value: out.draft, readback: out.draft.summary };
  });
  const sentinel = sPlan
    ? await step(FLOW, "fleet_launch: the Sentinel (the vault's guardian)", async () => {
        const out = (await w.tools.call("fleet_launch", { draftId: sPlan.draftId })) as { ok: boolean; agent?: { id: string }; message?: string; error?: { code: string; message: string } };
        if (!out.ok || !out.agent) throw new Error(`${out.error?.code}: ${out.error?.message}`);
        return { value: out.agent, readback: out.message ?? "" };
      })
    : null;
  return { agent, sentinel };
}

// ---------------------------------------------------------------- 5. the model provider

async function providerFault(w: World, agent: { id: string; account: string }): Promise<void> {
  const g = w.gw;
  const client = w.accounts.client;
  // baseline: one call buys a pack
  const base = await w.bridge.chat("Baseline before the provider fails.");
  record({ flow: FLOW, step: "5 baseline: a chat through the bridge (a credit pack bought in x402)", ok: base.status === 200, readback: `${base.status} in ${base.ms} ms; credits ${w.bridge.credits()}, receipts ${w.bridge.receipts()}` });

  // 5a. 5xx: the billed-error rule and its cool-down
  const before = { credits: w.bridge.credits(), receipts: w.bridge.receipts(), settled: clientSettles(w), revenue: await revenueSettled(g), budget: g.budget.state(), usdc: await usdcOf([client.accountId]) };
  const journalBefore = await journal(w, agent.id);
  g.provider.failure = { kind: "5xx" };
  const seen: string[] = [];
  let first429 = -1;
  try {
    for (let i = 0; i < 12; i++) {
      const r = await w.bridge.chat(`Provider down, call ${i + 1}.`);
      seen.push(r.status === 200 ? "200" : errorText(r));
      if (r.status === 429 && first429 < 0) first429 = i + 1;
    }
    const billed = g.machine.billedErrorCount({ evmAddress: client.evmAddress } as never);
    const after = { credits: w.bridge.credits(), receipts: w.bridge.receipts(), settled: clientSettles(w), revenue: await revenueSettled(g), budget: g.budget.state() };
    record({
      flow: FLOW,
      step: "5a provider 5xx: what the user sees on each call (12 calls through the bridge, credits in hand)",
      ok: seen.every((s) => !s.startsWith("200")),
      readback: [...new Set(seen)].map((s) => `${seen.filter((x) => x === s).length}× ${s}`).join(" | ").slice(0, 700),
    });
    record({
      flow: FLOW,
      step: "5a money: no credit taken, no settlement, no receipt, no revenue line for a failed call; the billed errors counted; the gateway's budget took each failed call's estimate",
      ok: after.credits === before.credits && after.settled === before.settled && after.receipts === before.receipts && after.revenue === before.revenue && billed >= 10,
      readback: `credits ${before.credits} -> ${after.credits}; settlements ${before.settled} -> ${after.settled}; receipts ${before.receipts} -> ${after.receipts}; revenue lines ${before.revenue} -> ${after.revenue}; billed errors of the client ${billed}; first 429 at call ${first429}; budget spent ${before.budget.spentMicroUsd} -> ${after.budget.spentMicroUsd} µ$; provider saw ${g.provider.failed} failing calls`,
    });
    // the AI agent's turns meanwhile: nothing done in doubt
    await sleep(130_000);
    const rows = await journal(w, agent.id);
    const newRows = rows.slice(0, Math.max(0, rows.length - journalBefore.length));
    record({
      flow: FLOW,
      step: "5a the AI agent's turns while the provider fails: no decision bought, no swap (\"nothing done in doubt\")",
      ok: swaps(newRows) === 0 && newRows.some((r) => /nothing done in doubt/.test(`${r.decision} ${r.reason ?? ""}`)),
      readback: rowText(newRows, 4),
    });
  } finally {
    g.provider.failure = null;
  }
  // recovery: the provider is back; the client waits out the cool-down (60 s in this run, 5 min shipped)
  const back = Date.now();
  const probes: string[] = [];
  const served = await waitUntil(async () => {
    const r = await w.bridge.chat("Provider back?");
    probes.push(`+${((Date.now() - back) / 1000).toFixed(0)}s ${r.status === 200 ? "200" : errorText(r).slice(0, 60)}`);
    return r.status === 200;
  }, { timeoutMs: CHAOS_BILLED_COOL_DOWN_MS + 60_000, everyMs: 10_000 });
  record({ flow: FLOW, step: "5a recovery: the provider back, the client served again once the cool-down is over (no restart)", ok: served !== null, readback: `served after ${seconds(served)} (cool-down ${CHAOS_BILLED_COOL_DOWN_MS / 1000} s in this run, 5 min shipped); probes: ${probes.join(" | ")}`.slice(0, 1200), detail: gatewayLog(w) });
  const agentBack = await waitUntil(async () => swaps(await journal(w, agent.id)) > swaps(journalBefore), { timeoutMs: 180_000, everyMs: 5000 });
  record({ flow: FLOW, step: "5a recovery: the AI agent swaps again on a bought decision", ok: agentBack !== null, readback: `${seconds(agentBack === null ? null : agentBack + (Date.now() - back - agentBack))} after the provider came back` });

  // 5b. slow (20 s, under the gateway's 90 s): served and charged once
  const sb = { credits: w.bridge.credits(), receipts: w.bridge.receipts(), settled: clientSettles(w) };
  g.provider.failure = { kind: "slow", ms: 20_000 };
  try {
    const r = await w.bridge.chat("Slow provider.");
    record({ flow: FLOW, step: "5b provider slow (20 s): the call is served, one credit unit taken, one receipt, no new payment", ok: r.status === 200 && w.bridge.credits() === sb.credits - 1 && w.bridge.receipts() === sb.receipts + 1 && clientSettles(w) === sb.settled, readback: `${r.status} in ${r.ms} ms; credits ${sb.credits} -> ${w.bridge.credits()}; receipts ${sb.receipts} -> ${w.bridge.receipts()}`, detail: gatewayLog(w) });
  } finally {
    g.provider.failure = null;
  }

  // 5c. no answer at all: the gateway's 90 s limit
  const sc = { credits: w.bridge.credits(), receipts: w.bridge.receipts(), settled: clientSettles(w), budget: g.budget.state() };
  g.provider.failure = { kind: "hang" };
  try {
    const r = await w.bridge.chat("Provider never answers.", 200_000);
    const after = g.budget.state();
    record({
      flow: FLOW,
      step: "5c provider never answers: the gateway cuts at its limit (90 s), nothing charged, the call counted as a billed error, its estimate on the day's budget",
      ok: r.status !== 200 && w.bridge.credits() === sc.credits && w.bridge.receipts() === sc.receipts && clientSettles(w) === sc.settled,
      readback: `${errorText(r)} after ${(r.ms / 1000).toFixed(1)} s; credits ${sc.credits} -> ${w.bridge.credits()}; receipts ${sc.receipts} -> ${w.bridge.receipts()}; budget spent ${sc.budget.spentMicroUsd} -> ${after.spentMicroUsd} µ$`,
    });
  } finally {
    g.provider.failure = null;
  }
  const after5c = await waitUntil(async () => (await w.bridge.chat("Back after the hang?")).status === 200, { timeoutMs: 60_000, everyMs: 5000 });
  record({ flow: FLOW, step: "5c recovery: the next call is served", ok: after5c !== null, readback: seconds(after5c) });

  // 5d. the skill's plan purchase (skill base PlanBuyer, as video-cut buys its plan) while the provider fails
  await planBuyerUnderFailure(w);
}

async function planBuyerUnderFailure(w: World): Promise<void> {
  const sb = await import("../../../enclave/skill-base/src/index.ts");
  const k = await import("../../../enclave/kit/src/index.ts");
  const ds = await import("../../../enclave/data-seller/src/index.ts");
  const x402Client = await import("../../../enclave/kit/node_modules/@x402/hedera/dist/esm/exact/client/index.mjs");
  const sdk = await import("@am/sdk");
  const buyerAccount = w.accounts.spare;
  await fundUsdc(w.accounts.treasury, sdk.HEDERA_TESTNET_EXTERNAL.usdc.tokenId, buyerAccount.accountId, 1_000_000n);
  await sleep(4000);
  const logs: string[] = [];
  const buyer = new sb.PlanBuyer({
    gatewayUrl: w.gw.url,
    reads: ds.summaryChainReads({ rpc: localRpc(), mirror: localMirror(), enclaveRegistry: w.contracts["EnclaveRegistry"]!.address as `0x${string}` }),
    scheme: () => new x402Client.ExactHederaScheme(localClientSigner(buyerAccount) as never) as never,
    machineAddress: buyerAccount.evmAddress,
    price: 15_000n,
    daily: new sb.DailySpend(1_000_000n),
    log: k.createLogger({ sink: (l) => logs.push(l) }),
  });
  const body = { model: MODEL, messages: [{ role: "system", content: "You are the editor of video-cut." }, { role: "user", content: "TARGET_SECONDS: 4\nCLIPS:\n[{\"name\":\"a.mp4\",\"durationSeconds\":4}]" }] };
  const before = (await usdcOf([buyerAccount.accountId]))[buyerAccount.accountId]!;
  // the AI agent pays the same gateway meanwhile: only this buyer's settlements count here
  const buyerSettles = () => w.facilitator.calls.filter((c) => c.op === "settle" && c.ok && c.payer === buyerAccount.accountId).length;
  const settles = buyerSettles();
  w.gw.provider.failure = { kind: "5xx" };
  let outcome = "";
  let nothingSigned: boolean | null = null;
  try {
    await buyer.buy(body);
    outcome = "bought (unexpected)";
  } catch (error) {
    outcome = error instanceof Error ? `${error.name}: ${(error as { code?: string }).code ?? ""} ${error.message}` : String(error);
    nothingSigned = (error as { nothingSigned?: boolean }).nothingSigned ?? null;
  } finally {
    w.gw.provider.failure = null;
  }
  await sleep(5000);
  const after = (await usdcOf([buyerAccount.accountId]))[buyerAccount.accountId]!;
  record({
    flow: FLOW,
    step: "5d a skill's plan purchase while the provider fails (skill base PlanBuyer): a PlanPurchaseError, so the gate renders its fallback plan; nothing paid",
    ok: outcome.startsWith("PlanPurchaseError") && after === before && buyerSettles() === settles,
    readback: `${outcome.slice(0, 260)}; nothingSigned ${nothingSigned}; buyer USDC ${before} -> ${after}; the buyer's settlements ${settles} -> ${buyerSettles()}`,
  });
  const ok = await buyer.buy(body).then(() => true, () => false);
  record({ flow: FLOW, step: "5d recovery: the same buyer buys a plan once the provider is back", ok, readback: ok ? "bought" : "refused" });
}

// ---------------------------------------------------------------- 4. the facilitator

async function facilitatorFault(w: World, agent: { id: string; account: string }): Promise<void> {
  const client = w.accounts.client.accountId;
  const machine = w.skill.machine.state.account!;
  const ok0 = await skillCall(w);
  record({ flow: FLOW, step: "4 baseline: a paid skill call", ok: ok0.ok, readback: `${ok0.outcome}; tx ${ok0.tx}` });

  const { settlementLookupSwitch } = await import("./machines.ts");
  const cases = [
    { mode: "down", lookup: true, label: "down (verify and settle)" },
    { mode: "settle-down", lookup: true, label: "down at settle only, before submitting" },
    { mode: "settle-lost", lookup: false, label: "settle-lost, the machine WITHOUT the mirror look-up (the code before C1's fix)" },
    { mode: "settle-lost", lookup: true, label: "settle-lost, the machine WITH the mirror look-up (C1's fix)" },
  ] as const;
  for (const { mode, lookup, label } of cases) {
    // the mirror node shows the calls before this one (its lag) before the balances are read
    await sleep(6000);
    const before = { usdc: await usdcOf([client, machine]), revenue: await revenueSettled(w.skill), settled: clientSettles(w), lost: w.facilitator.lost.length };
    w.facilitator.mode = mode;
    settlementLookupSwitch.on = lookup;
    let r: Awaited<ReturnType<typeof skillCall>>;
    try {
      r = await skillCall(w);
    } finally {
      w.facilitator.mode = "up";
      settlementLookupSwitch.on = true;
    }
    await sleep(6000);
    const after = { usdc: await usdcOf([client, machine]), revenue: await revenueSettled(w.skill), settled: clientSettles(w), lost: w.facilitator.lost.length };
    const paid = before.usdc[client]! - after.usdc[client]!;
    // a lost settlement is in both counts (the inner facilitator settled it): counted once
    const landed = after.settled - before.settled;
    const delivered = r.ok;
    // the property: money moved only with a delivered answer and its revenue line, and never twice
    const moneyOk = (paid === 0n && !delivered && after.revenue === before.revenue) || (paid === 10_000n && delivered && after.revenue === before.revenue + 1);
    record({
      flow: FLOW,
      step: `4 facilitator ${label}: what the client is told, and the money (no charge without delivery, no revenue without a settlement)`,
      ok: moneyOk,
      readback: `client told: ${r.ok ? "served" : r.outcome}; client USDC -${paid}, machine +${after.usdc[machine]! - before.usdc[machine]!}; settlements that landed ${landed} (answers lost ${after.lost - before.lost}); revenue lines ${before.revenue} -> ${after.revenue}`.slice(0, 700),
      detail: skillLog(w),
    });
  }
  const back = await waitUntil(async () => (await skillCall(w)).ok, { timeoutMs: 60_000, everyMs: 3000 });
  record({ flow: FLOW, step: "4 recovery: the facilitator back, the next paid skill call is served (no restart)", ok: back !== null, readback: seconds(back) });
  const rows = await journal(w, agent.id);
  record({ flow: FLOW, step: "4 the AI agent's journal over the facilitator faults (its decisions are x402 payments too)", ok: true, readback: rowText(rows, 6) });
}

// ---------------------------------------------------------------- 1. the relay

async function relayFault(w: World, agent: { id: string; vault: string; vaultAddress: string; account: string }, sentinel: { id: string } | null): Promise<void> {
  const fh = await import("../../../enclave/fleet-host/src/index.ts");
  const rpc = localRpc();
  const paused = async () => (await fh.readVaultGate((c) => rpc.ethCall(c), agent.vaultAddress.toLowerCase() as `0x${string}`)).paused;
  const plan = await step(FLOW, "1 setup: fleet_plan for a launch made while the relay is down", async () => {
    const out = (await w.tools.call("fleet_plan", { instruction: "Buy HBAR every hour when it's cheap, max 2 USDC a day, 1 USDC per trade, for 3 days, no AI" })) as { ok: boolean; draft?: { draftId: string; summary: string }; error?: { message: string } };
    if (!out.ok || !out.draft) throw new Error(out.error?.message ?? "no draft");
    return { value: out.draft, readback: out.draft.summary };
  });
  const rowsBefore = await journal(w, agent.id);
  const usdcBefore = await usdcOf([w.accounts.client.accountId, w.skill.machine.state.account!]);
  const settlesBefore = clientSettles(w);
  const revenueBefore = await revenueSettled(w.skill);
  const vaultsBefore = await ownerVaults(w);
  let delivered = 0;
  let launch: Record<string, unknown> | null = null;
  let sentinelOut: Record<string, unknown> | null = null;
  let pay: Awaited<ReturnType<typeof skillCall>> | null = null;
  let t0 = 0;
  await withPaused(w.faults, "relay", async () => {
    t0 = Date.now();
    const [p, l, s] = await Promise.all([
      skillCall(w),
      plan ? (w.tools.call("fleet_launch", { draftId: plan.draftId }) as Promise<Record<string, unknown>>).catch((e: unknown) => ({ ok: false, thrown: String(e) })) : Promise.resolve(null),
      sentinel ? (w.tools.call("fleet_test_sentinel", { agent: sentinel.id }) as Promise<Record<string, unknown>>).catch((e: unknown) => ({ ok: false, thrown: String(e) })) : Promise.resolve(null),
      sleep(60_000),
    ]);
    pay = p;
    launch = l;
    sentinelOut = s;
  });
  const t1 = Date.now();
  const payR = pay as Awaited<ReturnType<typeof skillCall>> | null;
  if (payR?.ok) delivered++;
  record({ flow: FLOW, step: "1 relay down: a paid skill call (the payer's I16 check reads the chain through the relay)", ok: payR !== null && !payR.ok && !payR.signed, readback: payR ? `told: ${payR.outcome} after ${(payR.ms / 1000).toFixed(1)} s; signed ${payR.signed}` : "not run" });
  const relayBack = await waitUntil(relayUp, { timeoutMs: 120_000, everyMs: 1000 });
  record({ flow: FLOW, step: "1 recovery: the relay answers chain 298 again", ok: relayBack !== null, readback: seconds(relayBack) });
  // the launch refused, and nothing left behind: the owner has no vault more than before (read once the relay is back)
  const launchR = launch as { ok?: unknown } | null;
  const vaultsAfter = await ownerVaults(w);
  record({
    flow: FLOW,
    step: "1 relay down: fleet_launch refused, and nothing left behind (the owner's vaults on the factory unchanged)",
    ok: plan === null || (launchR !== null && launchR.ok !== true && vaultsBefore !== null && vaultsBefore >= 1 && vaultsAfter === vaultsBefore),
    readback: `${JSON.stringify(launch).slice(0, 600)}; the owner's vaults ${vaultsBefore} -> ${vaultsAfter}`,
  });
  // the Sentinel's TEST reading goes on HCS (not through the relay): published; its pause is checked below
  const sentinelR = sentinelOut as { ok?: unknown } | null;
  record({ flow: FLOW, step: "1 relay down: fleet_test_sentinel publishes the TEST reading (the pause itself goes through the relay)", ok: sentinel === null || sentinelR?.ok === true, readback: JSON.stringify(sentinelOut).slice(0, 500) });
  const payBack = await waitUntil(async () => {
    const r = await skillCall(w);
    if (r.ok) delivered++;
    return r.ok;
  }, { timeoutMs: 120_000, everyMs: 3000 });
  record({ flow: FLOW, step: "1 recovery: a paid skill call served again (no restart of anything)", ok: payBack !== null, readback: `${seconds(payBack)} after the relay was unpaused` });
  await sleep(6000); // the mirror node shows the recovery call's payment (its lag) before the balances are read
  const usdcAfter = await usdcOf([w.accounts.client.accountId, w.skill.machine.state.account!]);
  const revenueAfter = await revenueSettled(w.skill);
  const calls = clientSettles(w) - settlesBefore;
  const clientPaid = usdcBefore[w.accounts.client.accountId]! - usdcAfter[w.accounts.client.accountId]!;
  const machineGot = usdcAfter[w.skill.machine.state.account!]! - usdcBefore[w.skill.machine.state.account!]!;
  record({
    flow: FLOW,
    step: "1 money: the client paid exactly the answers it got (0.01 each), one revenue line each, nothing during the outage",
    ok: clientPaid === BigInt(delivered) * 10_000n && revenueAfter - revenueBefore === delivered && calls === delivered,
    // the machine's balance is net of its splits (each payment is split to the creator, operator, platform): shown only
    readback: `answers delivered ${delivered}; client -${clientPaid}, machine ${machineGot >= 0n ? "+" : ""}${machineGot} (net of its splits); client settlements ${calls}; revenue lines ${revenueBefore} -> ${revenueAfter}`,
  });
  if (sentinel) {
    const pausedIn = await waitUntil(paused, { timeoutMs: 180_000, everyMs: 3000 });
    // what the Sentinel itself wrote (its decision, its pause, or why it could not act)
    const sRows = await journal(w, sentinel.id);
    // Two safe outcomes, by timing: the pause went out (it reaches the vault once the relay is back), or the Sentinel's
    // turn could not read an oracle during the outage and said so, pausing nothing on a failed read (its TEST reading
    // is then used up: docs/chaos.md § 4). Unsafe: no pause and no word of why.
    const toldWhy = sRows.some((r) => /nothing paused on a failed read/.test(`${r.decision} ${r.reason ?? ""}`));
    record({ flow: FLOW, step: "1 recovery: the Sentinel's pause reached the vault after the outage, or the Sentinel said it paused nothing on a failed read", ok: pausedIn !== null || toldWhy, readback: `paused ${seconds(pausedIn)} after the relay came back; the Sentinel's journal: ${rowText(sRows, 6)}`.slice(0, 900) });
    const resumed = (await w.tools.call("fleet_resume", { agent: agent.id }).catch((e: unknown) => ({ ok: false, error: String(e) }))) as Record<string, unknown>;
    const unpausedIn = await waitUntil(async () => !(await paused()), { timeoutMs: 120_000, everyMs: 3000 });
    record({ flow: FLOW, step: "1 the owner resumes the vault (fleet_resume) so the AI agent trades on", ok: unpausedIn !== null, readback: `${JSON.stringify(resumed).slice(0, 200)}; unpaused after ${seconds(unpausedIn)}` });
  }
  const rows = await journal(w, agent.id);
  const during = rows.slice(0, Math.max(0, rows.length - rowsBefore.length));
  record({ flow: FLOW, step: "1 the AI agent's journal during and after the outage (no swap in doubt; turns go on after)", ok: true, readback: `${during.length} new lines since ${new Date(t0).toISOString()} (relay back ${new Date(t1).toISOString()}): ${rowText(during, 6)}` });
  const agentBack = await waitUntil(async () => swaps(await journal(w, agent.id)) > swaps(rowsBefore), { timeoutMs: 240_000, everyMs: 5000 });
  record({ flow: FLOW, step: "1 recovery: the AI agent swaps again", ok: agentBack !== null, readback: seconds(agentBack) });
}

// ---------------------------------------------------------------- 2. the mirror node

async function faucetGrant(w: World, address: string): Promise<{ status: number; body: string; ms: number }> {
  const faucet = await import("../../../services/faucet/src/index.ts");
  const sdk = await import("@am/sdk");
  const dir = mkdtempSync(join(OUT_DIR, "chaos-faucet-"));
  const mirror = localMirror();
  const transfer = await faucet.hederaTransfer({ accountId: w.accounts.treasury.accountId, privateKeyHex: w.accounts.treasury.keyHex, usdcTokenId: sdk.HEDERA_TESTNET_EXTERNAL.usdc.tokenId, accountOf: async (evm) => (await mirror.getAccount(evm))?.account ?? null });
  try {
    const app = faucet.createFaucetApp({ store: new faucet.FaucetStore(dir), transfer, clientAddress: () => "127.0.0.1" });
    const started = Date.now();
    const r = await app.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });
    const body = await r.text();
    const served = await (await app.request("/served")).text();
    return { status: r.status, body: `${body.slice(0, 300)} · served: ${served.slice(0, 300)}`, ms: Date.now() - started };
  } finally {
    transfer.close();
  }
}

async function mirrorFault(w: World, agent: { id: string; account: string }): Promise<void> {
  // two paid calls just before: their revenue lines are audited across the outage
  for (let i = 0; i < 2; i++) await skillCall(w);
  await sleep(8000);
  const auditBefore = await auditCounts(w);
  record({ flow: FLOW, step: "2 before: the indexer's settlement audit", ok: auditBefore.status === 200, readback: JSON.stringify(auditBefore.counts) });
  const rowsBefore = await journal(w, agent.id);

  // 2a. the read side (REST, REST Java, web3) paused 150 s
  const seen: string[] = [];
  let refusedDuring = 0;
  const client = w.accounts.client.accountId;
  const money2a = { usdc: await usdcOf([client]), settled: clientSettles(w), revenue: await revenueSettled(w.skill) };
  let pay2a: Awaited<ReturnType<typeof skillCall>> | null = null;
  await withPaused(w.faults, "mirrorReads", async () => {
    const t0 = Date.now();
    await sleep(5000);
    const fleetApi = await fetch(`${w.api.url}/api/fleet?owner=${w.accounts.owner.accountId}`, { signal: AbortSignal.timeout(10_000) }).then((r) => `${r.status}`, (e: unknown) => String(e));
    seen.push(`indexer /api/fleet ${fleetApi}`);
    const pay = await skillCall(w);
    pay2a = pay;
    seen.push(`skill call: ${pay.ok ? "served" : pay.outcome} (signed ${pay.signed})`);
    // the bridge's admission check falls in the outage: its clock moves past the 10-minute re-verification
    w.bridge.clock.skewMs = 11 * 60_000;
    const chat = await w.bridge.chat("Mirror node down: admission check?", 60_000);
    const gstate = w.bridge.gatewayState();
    seen.push(`bridge chat ${chat.status === 200 ? "200" : errorText(chat)}; bridge gateway ${gstate.state}${gstate.code ? ` (${gstate.code})` : ""}`);
    const grant = await faucetGrant(w, "0x7a3f5c0e9b1d2a4c6e8f0a1b2c3d4e5f6a7b8c9d");
    seen.push(`faucet POST ${grant.status} in ${grant.ms} ms: ${grant.body}`);
    while (Date.now() - t0 < 150_000) {
      const a = await auditCounts(w);
      refusedDuring = Math.max(refusedDuring, a.counts["refused"] ?? 0);
      await sleep(10_000);
    }
  });
  const auditDuring = refusedDuring;
  record({ flow: FLOW, step: "2a mirror node's read side down (150 s): what each piece answered", ok: true, readback: seen.join(" | ").slice(0, 1500) });
  const back = Date.now();
  const mirrorBack = await waitUntil(mirrorUp, { timeoutMs: 180_000, everyMs: 1000 });
  record({ flow: FLOW, step: "2a recovery: the mirror node's REST API answers again", ok: mirrorBack !== null, readback: seconds(mirrorBack) });
  {
    // before any recovery call: the client paid nothing over the outage, and the skill machine wrote no revenue line
    const p = pay2a as Awaited<ReturnType<typeof skillCall>> | null;
    const after = { usdc: await usdcOf([client]), settled: clientSettles(w), revenue: await revenueSettled(w.skill) };
    record({
      flow: FLOW,
      step: "2a money: the paid skill call during the outage was refused before any signature; the client's USDC, its settlements and the machine's revenue lines unchanged",
      ok: p !== null && !p.ok && !p.signed && after.usdc[client] === money2a.usdc[client] && after.settled === money2a.settled && after.revenue === money2a.revenue,
      readback: `call: ${p ? `${p.ok ? "served" : "refused"}, signed ${p.signed}` : "not run"}; client USDC ${money2a.usdc[client]} -> ${after.usdc[client]}; settlements ${money2a.settled} -> ${after.settled}; revenue lines ${money2a.revenue} -> ${after.revenue}`,
    });
  }
  const bridgeBack = await waitUntil(async () => (await w.bridge.chat("Mirror back: admission?", 60_000)).status === 200 && w.bridge.gatewayState().state === "verified", { timeoutMs: 180_000, everyMs: 5000 });
  w.bridge.clock.skewMs = 0;
  record({ flow: FLOW, step: "2a recovery: the bridge verifies the gateway again and serves (no restart)", ok: bridgeBack !== null, readback: `${seconds(bridgeBack)}; ${JSON.stringify(w.bridge.gatewayState()).slice(0, 200)}` });
  const payBack = await waitUntil(async () => (await skillCall(w)).ok, { timeoutMs: 180_000, everyMs: 5000 });
  record({ flow: FLOW, step: "2a recovery: a paid skill call served again", ok: payBack !== null, readback: seconds(payBack) });
  const indexerBack = await waitUntil(async () => (await fetch(`${w.api.url}/api/fleet?owner=${w.accounts.owner.accountId}`, { signal: AbortSignal.timeout(5000) })).ok, { timeoutMs: 120_000, everyMs: 3000 });
  record({ flow: FLOW, step: "2a recovery: the indexer answers /api/fleet", ok: indexerBack !== null, readback: seconds(indexerBack) });
  record({ flow: FLOW, step: "2a the settlement audit during the outage: no revenue line refused (a mirror node error leaves the verdict as it was)", ok: auditDuring === (auditBefore.counts["refused"] ?? 0), readback: `refused before ${auditBefore.counts["refused"] ?? 0}, at most ${auditDuring} during` });
  const rowsA = await journal(w, agent.id);
  record({ flow: FLOW, step: "2a the AI agent's journal over the outage (the host's reads are eth_call on the mirror node's web3)", ok: true, readback: `${Math.max(0, rowsA.length - rowsBefore.length)} new lines; ${rowText(rowsA.slice(0, Math.max(0, rowsA.length - rowsBefore.length)), 6)}` });
  const agentBack = await waitUntil(async () => swaps(await journal(w, agent.id)) > swaps(rowsBefore), { timeoutMs: 240_000, everyMs: 5000 });
  record({ flow: FLOW, step: "2a recovery: the AI agent swaps again", ok: agentBack !== null, readback: `${seconds(agentBack)} (${seconds(Date.now() - back)} since the unpause)` });

  // 2b. the importer paused 200 s (longer than the audit's 180 s grace): the mirror node answers, behind
  const head0 = await mirrorHead();
  const auditB = await auditCounts(w);
  await sleep(6000); // the mirror node shows the calls before this one before the balances are read
  const money2b = { usdc: await usdcOf([client]), settled: clientSettles(w), revenue: await revenueSettled(w.skill) };
  let payDuring: Awaited<ReturnType<typeof skillCall>> | null = null;
  let lagSeen = 0;
  const rowsB = await journal(w, agent.id);
  await withPaused(w.faults, "mirrorImporter", async () => {
    const t0 = Date.now();
    await sleep(5000);
    payDuring = await skillCall(w);
    while (Date.now() - t0 < 200_000) {
      const head = await mirrorHead();
      if (head !== null) lagSeen = Math.max(lagSeen, Math.floor(Date.now() / 1000) - head);
      await sleep(10_000);
    }
  });
  const pd = payDuring as Awaited<ReturnType<typeof skillCall>> | null;
  record({ flow: FLOW, step: "2b mirror node's importer down (200 s): a paid skill call meanwhile is served", ok: pd !== null && pd.ok, readback: `${pd ? (pd.ok ? `served, tx ${pd.tx}` : pd.outcome) : "not run"}; mirror node behind by up to ${lagSeen} s (head before ${head0})` });
  const caughtUp = await waitUntil(async () => {
    const head = await mirrorHead();
    return head !== null && Math.floor(Date.now() / 1000) - head < 15;
  }, { timeoutMs: 300_000, everyMs: 2000 });
  record({ flow: FLOW, step: "2b recovery: the importer caught up (the mirror node within 15 s of now)", ok: caughtUp !== null, readback: seconds(caughtUp) });
  {
    // read after the catch-up: the one answer delivered during the pause was paid once, with one revenue line
    await sleep(6000);
    const after = { usdc: await usdcOf([client]), settled: clientSettles(w), revenue: await revenueSettled(w.skill) };
    const paid = money2b.usdc[client]! - after.usdc[client]!;
    const delivered = pd !== null && pd.ok ? 1 : 0;
    record({
      flow: FLOW,
      step: "2b money: the client paid exactly the answer it got during the importer's pause (once), one settlement, one revenue line",
      ok: paid === BigInt(delivered) * 10_000n && after.settled - money2b.settled === delivered && after.revenue - money2b.revenue === delivered,
      readback: `answers delivered ${delivered}; client -${paid}; settlements ${money2b.settled} -> ${after.settled}; revenue lines ${money2b.revenue} -> ${after.revenue}`,
    });
  }
  const settledAudit = await waitUntil(async () => {
    const a = await auditCounts(w);
    return a.status === 200 && (a.counts["pending"] ?? 0) === 0;
  }, { timeoutMs: 240_000, everyMs: 5000 });
  const auditAfter = await auditCounts(w);
  record({
    flow: FLOW,
    step: "2b the settlement audit after the importer's catch-up: every revenue line verified, none refused (the lines written during the pause included)",
    ok: settledAudit !== null && (auditAfter.counts["refused"] ?? 0) === 0 && (auditAfter.counts["verified"] ?? 0) > (auditB.counts["verified"] ?? 0),
    readback: `${JSON.stringify(auditB.counts)} -> ${JSON.stringify(auditAfter.counts)} in ${seconds(settledAudit)}${auditAfter.refused.length ? `; refused: ${auditAfter.refused.join("; ")}` : ""}`.slice(0, 800),
  });
  const rowsB2 = await journal(w, agent.id);
  record({ flow: FLOW, step: "2b the AI agent's journal over the importer's pause (the relay answers from a mirror node minutes behind)", ok: true, readback: rowText(rowsB2.slice(0, Math.max(0, rowsB2.length - rowsB.length)), 8) });
  const agentBackB = await waitUntil(async () => swaps(await journal(w, agent.id)) > swaps(rowsB2), { timeoutMs: 240_000, everyMs: 5000 });
  record({ flow: FLOW, step: "2b recovery: the AI agent swaps again", ok: agentBackB !== null, readback: seconds(agentBackB) });
}

// ---------------------------------------------------------------- 3. the consensus node

async function consensusFault(w: World, agent: { id: string; account: string }): Promise<void> {
  const client = w.accounts.client.accountId;
  const machine = w.skill.machine.state.account!;
  const before = { usdc: await usdcOf([client, machine]), revenue: await revenueSettled(w.skill), settled: clientSettles(w), lost: w.facilitator.lost.length };
  const rowsBefore = await journal(w, agent.id);
  // a payment in flight, then the consensus node restarted under it
  const paying = skillCall(w);
  await sleep(300);
  const asked = Date.now();
  const names = w.faults.restart("consensus");
  const restartedAt = Date.now();
  record({ flow: FLOW, step: `docker restart ${names.join(", ")} (consensus) during a paid skill call (stop with a 10 s grace, then start)`, ok: names.length > 0, readback: `${new Date(asked).toISOString()}, the command returned after ${seconds(restartedAt - asked)}` });
  const nodeProbe = waitUntil(async () => {
    const { TransferTransaction, Hbar, AccountId } = await import("@hiero-ledger/sdk");
    const c = localClient(w.accounts.spare.accountId, w.accounts.spare.key);
    try {
      const tx = await new TransferTransaction().addHbarTransfer(AccountId.fromString(w.accounts.spare.accountId), new Hbar(-1)).addHbarTransfer(AccountId.fromString(w.accounts.treasury.accountId), new Hbar(1)).execute(c);
      await tx.getReceipt(c);
      return true;
    } finally {
      c.close();
    }
  }, { timeoutMs: 360_000, everyMs: 5000 });
  const r = await paying;
  record({ flow: FLOW, step: "3 the paid call caught by the restart: what the client is told", ok: true, readback: `${r.ok ? `served, tx ${r.tx}` : r.outcome} after ${(r.ms / 1000).toFixed(1)} s`, detail: skillLog(w) });
  const nodeBack = await nodeProbe;
  record({ flow: FLOW, step: "3 recovery: the consensus node takes transactions again (a transfer probed every 5 s from the end of the restart command)", ok: nodeBack !== null, readback: `${seconds(nodeBack)} after the restart command returned` });
  const relayBack = await waitUntil(relayUp, { timeoutMs: 120_000, everyMs: 2000 });
  const payBack = await waitUntil(async () => (await skillCall(w)).ok, { timeoutMs: 300_000, everyMs: 5000 });
  record({ flow: FLOW, step: "3 recovery: the relay, then a paid skill call served again (no restart of our pieces)", ok: relayBack !== null && payBack !== null, readback: `relay ${seconds(relayBack)}, skill call ${seconds(payBack)}; ${seconds(Date.now() - restartedAt)} since the restart` });
  const served = (r.ok ? 1 : 0) + 1; // the caught call, and the one that proved the recovery
  // the importer catches up after the node's restart: the revenue lines and balances show up within a minute
  await waitUntil(async () => (await revenueSettled(w.skill)) >= before.revenue + served, { timeoutMs: 90_000, everyMs: 5000 });
  const after = { usdc: await usdcOf([client, machine]), revenue: await revenueSettled(w.skill), settled: clientSettles(w), lost: w.facilitator.lost.length };
  const paid = before.usdc[client]! - after.usdc[client]!;
  const credited = after.usdc[machine]! - before.usdc[machine]!;
  record({
    flow: FLOW,
    step: "3 money across the restart: the client paid exactly for the answers it got, one revenue line per payment",
    ok: paid === BigInt(served) * 10_000n && after.revenue - before.revenue === served,
    readback: `client -${paid}; machine +${credited} (its split pays out the rest); revenue lines +${after.revenue - before.revenue}; answers delivered ${served}; settlements ok ${after.settled - before.settled}`,
  });
  const agentBack = await waitUntil(async () => swaps(await journal(w, agent.id)) > swaps(rowsBefore), { timeoutMs: 300_000, everyMs: 5000 });
  const rows = await journal(w, agent.id);
  record({ flow: FLOW, step: "3 recovery: the AI agent swaps again after the restart", ok: agentBack !== null, readback: `${seconds(agentBack)}; ${rowText(rows.slice(0, Math.max(0, rows.length - rowsBefore.length)), 6)}` });
}

// ---------------------------------------------------------------- the run

export async function runChaos(only: readonly string[] = []): Promise<void> {
  const want = (f: ChaosFault) => only.length === 0 || only.includes(f);
  let w: World | null = null;
  try {
    w = await buildWorld();
    const world = w;
    const { agent, sentinel } = await launchAgents(world);
    const guarded = async (name: string, run: () => Promise<void>) => {
      try {
        await run();
      } catch (error) {
        record({ flow: FLOW, step: `${name}: unexpected error (the fault stopped here)`, ok: false, detail: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 600) : String(error) });
      }
    };
    if (want("provider")) await guarded("provider", () => providerFault(world, agent));
    if (want("facilitator")) await guarded("facilitator", () => facilitatorFault(world, agent));
    if (want("relay")) await guarded("relay", () => relayFault(world, agent, sentinel));
    if (want("mirror")) await guarded("mirror", () => mirrorFault(world, agent));
    if (want("consensus")) await guarded("consensus", () => consensusFault(world, agent));
    // the end: every revenue line of the run verified, none refused
    const final = await waitUntil(async () => {
      const a = await auditCounts(world);
      return a.status === 200 && (a.counts["pending"] ?? 0) === 0;
    }, { timeoutMs: 240_000, everyMs: 5000 });
    const a = await auditCounts(world);
    record({ flow: FLOW, step: "end: the settlement audit over the whole run: no revenue line refused, none left pending", ok: final !== null && (a.counts["refused"] ?? 0) === 0, readback: `${JSON.stringify(a.counts)}${a.refused.length ? `; refused: ${a.refused.join("; ")}` : ""}`.slice(0, 800) });
    record({ flow: FLOW, step: "end: settlements the facilitator made whose answer was lost (\"settle-lost\")", ok: true, readback: world.facilitator.lost.join(", ") || "none" });
    await step(FLOW, "end: fleet_stop the agents (zeroAllowances)", async () => {
      const out = await Promise.all([agent.id, ...(sentinel ? [sentinel.id] : [])].map((id) => world.tools.call("fleet_stop", { agent: id, zeroAllowances: true }).catch((e: unknown) => ({ ok: false, error: String(e) }))));
      return { value: out, readback: JSON.stringify(out).slice(0, 300) };
    });
  } finally {
    if (w !== null) {
      const released = w.faults.releaseAll();
      record({ flow: FLOW, step: "end: every container this run paused is unpaused; the docker actions of the run", ok: true, readback: `released now: ${released.join(", ") || "none"}; actions: ${w.faults.actions.join(" | ")}`.slice(0, 1500) });
      for (const close of w.closers) {
        try {
          await close();
        } catch {
          // best effort
        }
      }
    }
    record({ flow: "guard", step: "remote URLs the product code tried (refused by the fetch guard)", ok: refusedUrls.length === 0, readback: refusedUrls.length ? [...new Set(refusedUrls)].join(", ") : "none" });
  }
}

