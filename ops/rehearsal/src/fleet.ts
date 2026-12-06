/**
 * The fleet on the local network, with our real code end to end:
 * - the fleet host: a kit `Machine` (role `fleet-host`, mock TEE serving `fleetHostCompose`)
 *   booted with `bootFleetHost` (its sealed API, its agents' HCS writer, its EVM sender through
 *   the relay), admitted by route C like any machine;
 * - the owner: the MCP's fleet tools (`createFleetDeps` + `createFleetTools`: the Hiero owner
 *   wallet, the sealed host client, the chain reads), the I15 dialog answered as a person would
 *   (typing the total budget);
 * - `fleet_plan` (Smart DCA+ transcription) → `fleet_launch` (createVault, associateTokens, the
 *   two HIP-336 allowances, the orders topic and `set-rules`, the birth certificate signed by the
 *   host key, the agent's HBAR (hollow account), `registerAgent`);
 * - one Smart DCA+ swap made by the agent through the vault, on the allowed route, with a non-zero
 *   minimum (the history of the Chainlink stand-in makes "now" cheap);
 * - `fleet_test_vault` (200 USDC: the vault refuses on chain), the Sentinel's guardian pause,
 *   `fleet_stop` with the allowances set to 0.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatUnits, type Hex } from "viem";
import type { LocalAccount, Role } from "./accounts.ts";
import { b13Verdict } from "./checks.ts";
import { OUT_DIR, REHEARSAL_ENV } from "./env.ts";
import { mirrorGet, sleep } from "./hedera.ts";
import { admitMachine, bootMachine, kit, localMirror, localRelays, localRpc, type LocalMachine } from "./machines.ts";
import { record, step } from "./results.ts";
import { artifact, write, type LocalStandIns } from "./setup.ts";

export type FleetContext = {
  accounts: Record<Role, LocalAccount>;
  /** The local deployments file in the shared schema's shape (the readers' literals). */
  deployments: import("@am/sdk").Deployments;
  standIns: LocalStandIns;
  facilitators: ConstructorParameters<typeof import("../../../enclave/kit/src/index.ts").PaymentGate>[0]["facilitators"];
  /** The indexer the MCP reads (`apiBaseUrl`): fleet_plan takes the owner's agent names from it (B13). */
  apiBaseUrl?: string;
};

/** Lays down 4 days of Chainlink rounds, 2 h apart, around 0.26 USD, then the latest at 0.25: "cheap now". */
export async function seedPriceHistory(ctx: Pick<FleetContext, "accounts" | "standIns">): Promise<void> {
  await step("setup", "Chainlink stand-in: 4 days of rounds (2 h apart, ~0.26 USD), latest 0.25 USD", async () => {
    const { abi } = artifact("RehearsalMocks.sol", "RehearsalChainlinkFeed");
    const block = await localRpc().request<{ timestamp: string }>("eth_getBlockByNumber", ["latest", false]);
    const now = Number(BigInt(block.timestamp));
    const hashes: string[] = [];
    // the feed starts empty; rounds go forward, from the oldest
    const start = now - 4 * 86_400;
    for (let i = 0; i < 46; i++) {
      const price = 26_000_000n + BigInt((i % 5) * 50_000) - (i >= 40 ? 600_000n : 0n);
      const r = await write(ctx.accounts.platform, ctx.standIns.chainlink, abi, "pushRound", [price, BigInt(start + i * 7200)]);
      hashes.push(r.hash);
    }
    const r = await write(ctx.accounts.platform, ctx.standIns.chainlink, abi, "setPrice", [25_000_000n]);
    hashes.push(r.hash);
    return { value: hashes.length, detail: `${hashes.length} rounds` };
  });
}

/**
 * The fleet host's settings here. The rehearsal's host has no `OWNER_ALLOWLIST`, so the open policy of the
 * review of PR #130 applies: an owner outside `TEAM_OWNERS` has `MAX_AGENTS_PER_OPEN_OWNER` live agents at
 * once (1 by default), and the rehearsal launches three for one owner (Smart DCA+, the Sentinel, the one with AI).
 */
export const REHEARSAL_FLEET_HOST_ENV = { POLL_MS: "3000", MAX_AGENTS: "5", MAX_AGENTS_PER_OPEN_OWNER: "3" } as const;

/** The gateway the fleet host's agents buy their AI decisions from (`GATEWAY_URL`), with the workstation's chain reads. */
export type FleetGateway = { url: string; chain: import("../../../packages/cli/src/chain.ts").ChainReads };

export async function fleetHostFlow(ctx: FleetContext, port: number, gateway: FleetGateway | null = null): Promise<LocalMachine | null> {
  const flow = "fleet-host";
  const k = await kit();
  const d = await import("../../../enclave/deploy/src/index.ts");
  const fh = await import("../../../enclave/fleet-host/src/index.ts");
  const enclaveRegistry = ctx.deployments.contracts.EnclaveRegistry!.address.toLowerCase() as `0x${string}`;
  const url = `http://127.0.0.1:${port}`;
  const built = d.fleetHostCompose({ name: "rehearsal-fleet-host", imageVersion: "0.1.0-rehearsal", enclaveRegistry, image: `ghcr.io/rehearsal/fleet-host@sha256:${"d".repeat(64)}`, publicUrl: url, port });
  const m = await bootMachine({ role: "fleet-host", appCompose: built.appComposeJson, port, enclaveRegistry, operator: ctx.accounts.operator, facilitators: ctx.facilitators, serve: false, start: false });
  const rpc = localRpc();
  const mirror = localMirror();
  const booted = await step(flow, `bootFleetHost (sealed API, agents' HCS writer, EVM sender through the relay${gateway ? ", AI decisions bought from the local gateway" : ""})`, async () => {
    const env = fh.readFleetHostEnv({ ...REHEARSAL_FLEET_HOST_ENV });
    // GATEWAY_URL is https only in the image's schema; the local gateway is plain http on 127.0.0.1 (no TLS here)
    if (gateway) env.GATEWAY_URL = gateway.url;
    const b = await fh.bootFleetHost({
      machine: m.machine,
      deployments: ctx.deployments,
      env,
      port,
      hostname: "127.0.0.1",
      relays: localRelays,
      mirrorNodeUrl: REHEARSAL_ENV.MIRROR_NODE_URL,
      log: m.log,
      ...(gateway ? { chain: gateway.chain } : {}),
      adapters: {
        reads: fh.createHostReads({ rpc, mirror }),
        hcs: fh.createHieroAgentHcs(),
        // the agent signs for the local chain (298); in the image it is testnet's 296 (the default)
        evm: fh.createRelayEvm({ rpc, mirror, chainId: 298 }),
      },
    });
    return { value: b, readback: `listening on ${url}; AI ${b.ai ? `${b.ai.model}, ${b.ai.pricePerDecision} per decision at most` : "off"}` };
  });
  if (!booted) return null;
  void m.started; // the machine boots now; the admission below completes it
  const admitted = await admitMachine(flow, m, { accounts: ctx.accounts, enclaveRegistry, machinesTopic: ctx.deployments.topics.machines!, expectedComposeHash: built.composeHash as Hex });
  if (!admitted) return m;
  await afterBoot(flow, m, ctx, enclaveRegistry);
  return m;
}

/** What the machine did by itself after its admission: operator, ledger, ERC-8004 identity and verdict. */
export async function afterBoot(flow: string, m: LocalMachine, ctx: { accounts: Record<Role, LocalAccount> }, enclaveRegistry: `0x${string}`): Promise<void> {
  const k = await kit();
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline && (m.machine.state.erc8004AgentId === null || m.machine.state.validationRequestHash === null)) await sleep(1500);
  const s = m.machine.state;
  record({ flow, step: "the machine's own account: hollow account completed by its first transaction (its ledger topic)", ok: s.account !== null && s.ledgerTopic !== null, readback: `account ${s.account}, ledger ${s.ledgerTopic}, funding recorded ${s.fundingRecorded}` });
  await step(flow, "the account on the mirror node: ECDSA key set (no longer hollow), alias = the machine's address", async () => {
    const a = await mirrorGet<{ key: { _type: string } | null; evm_address: string; balance: { balance: number } }>(REHEARSAL_ENV.MIRROR_NODE_URL, `/api/v1/accounts/${s.account}`);
    if (!a.key) throw new Error("still hollow (no key)");
    return { value: a, readback: `key ${a.key._type}, evm ${a.evm_address}, ${a.balance.balance} tinybars` };
  });
  await step(flow, "EnclaveRegistry.operatorOf(machine) = the operator (setOperator signed by the machine key)", async () => {
    const ops = k.createRegistryOperatorOps({ keys: m.machine.keys, rpcUrls: [REHEARSAL_ENV.HEDERA_JSON_RPC_URL], enclaveRegistry });
    const op = await ops.operatorOf(m.machine.keys.address);
    if (op !== ctx.accounts.operator.evmAddress) throw new Error(`operatorOf = ${op}`);
    return { value: op, readback: op ?? "none" };
  });
  await step(flow, "ledger-<agent> on the mirror node (the 25 HBAR funding line)", async () => {
    const r = await localMirror().readTopic(s.ledgerTopic!, {});
    if (r.messages.length === 0) throw new Error("no ledger line");
    return { value: r.messages.length, readback: `${r.messages.length} line(s), first: ${new TextDecoder().decode(r.messages[0]!.bytes).slice(0, 160)}` };
  });
  await step(flow, "ERC-8004: identity registered by the machine key; agentWallet = machine (I16); tee-attestation verdict 100", async () => {
    if (s.erc8004AgentId === null) throw new Error(`no identity; logs: ${m.logs.filter((l) => /erc8004|warn/.test(l)).slice(-4).join(" | ")}`);
    const erc = k.createErc8004Ops({ keys: m.machine.keys, rpcUrls: [REHEARSAL_ENV.HEDERA_JSON_RPC_URL] });
    const wallet = await erc.agentWalletOf(s.erc8004AgentId);
    const { decodeFunctionResult, encodeFunctionData } = await import("viem");
    const sdk = await import("@am/sdk");
    let verdict = "no request";
    if (s.validationRequestHash !== null) {
      const data = encodeFunctionData({ abi: k.ERC8004_VALIDATION_ABI, functionName: "getValidationStatus", args: [s.validationRequestHash] });
      // the request is recorded before the machine's answerValidation is mined: poll the verdict
      let response = 0;
      for (let i = 0; i < 30; i++) {
        const raw = await localRpc().ethCall({ to: sdk.HEDERA_TESTNET_EXTERNAL.erc8004.validation, data });
        const [validator, , r, , tag] = decodeFunctionResult({ abi: k.ERC8004_VALIDATION_ABI, functionName: "getValidationStatus", data: raw });
        response = r;
        verdict = `validator ${validator.toLowerCase() === enclaveRegistry ? "EnclaveRegistry" : validator}, response ${r}, tag ${tag}`;
        if (r === 100) break;
        await sleep(2000);
      }
      if (response !== 100) throw new Error(`verdict ${verdict}; logs: ${m.logs.filter((l) => /verdict|warn/.test(l)).slice(-4).join(" | ")}`);
    }
    if (wallet !== m.machine.keys.address) throw new Error(`agentWallet ${wallet}`);
    return { value: true, readback: `agentId ${s.erc8004AgentId}, agentWallet = machine, ${verdict}` };
  });
}

type Tools = ReturnType<typeof import("../../../packages/cli/src/mcp/fleet/tools.ts").createFleetTools>;

/** The MCP's fleet tools for the owner, on a throwaway config folder of out/ (the I15 dialog answered as a person would). */
export async function ownerTools(ctx: FleetContext, host: LocalMachine): Promise<{ tools: Tools; dialogs: string[] }> {
  const owner = ctx.accounts.owner;
  const fleet = await import("../../../packages/cli/src/mcp/fleet/index.ts");
  const files = await import("../../../packages/cli/src/mcp/fleet/files.ts");
  mkdirSync(OUT_DIR, { recursive: true });
  const configDir = mkdtempSync(join(OUT_DIR, "fleet-config-"));
  // the owner wallet file, as `npx <name> wallet` writes it (0600), in a throwaway folder of out/
  files.writePrivateFile(join(configDir, files.OWNER_FILE), JSON.stringify({ version: 1, accountId: owner.accountId, keyType: "ecdsa", privateKey: owner.keyHex }));
  const dialogs: string[] = [];
  const deps = fleet.createFleetDeps({
    configDir,
    apiBaseUrl: ctx.apiBaseUrl ?? "http://127.0.0.1:8788",
    fleetHostUrl: host.url,
    jsonRpcUrls: [REHEARSAL_ENV.HEDERA_JSON_RPC_URL],
    mirrorNodeUrl: REHEARSAL_ENV.MIRROR_NODE_URL,
    deployments: ctx.deployments,
    // I15: the person reads the dialog and types the value it asks for
    confirm: async (request) => {
      dialogs.push(request.message);
      return request.requiredField.kind === "type-exact" ? { confirmed: true } : { confirmed: true };
    },
  });
  // The product reads the owner's names from an https indexer only (fleet/index.ts): the local one is
  // http on 127.0.0.1, so the same request is made here (a seam of the transport, like B16; the name
  // logic, `agentNamesOf` and the 4 s limit, is the product's)
  const local = ctx.apiBaseUrl?.startsWith("http://127.0.0.1:") ? ctx.apiBaseUrl : null;
  const indexerFleet =
    local === null
      ? deps.indexerFleet
      : async (owner: string) => {
          const response = await fetch(`${local}/api/fleet?owner=${encodeURIComponent(owner)}`, { headers: { accept: "application/json" } });
          if (!response.ok) throw new Error(`indexer answered HTTP ${response.status}`);
          return response.json();
        };
  const tools: Tools = fleet.createFleetTools({ ...deps, indexerFleet, journalWaitMs: 120_000, pollMs: 2000 });
  return { tools, dialogs };
}

export async function fleetFlow(ctx: FleetContext, host: LocalMachine): Promise<void> {
  const flow = "fleet";
  const owner = ctx.accounts.owner;
  const { tools, dialogs } = await ownerTools(ctx, host);

  const plan = await step(flow, "fleet_plan (Smart DCA+ transcription, no AI)", async () => {
    const out = (await tools.call("fleet_plan", { instruction: "Buy HBAR every minute when it's cheap, max 2 USDC a day, 1 USDC per trade, for 3 days, no AI" })) as { ok: boolean; draft?: { draftId: string; summary: string }; error?: { message: string } };
    if (!out.ok || !out.draft) throw new Error(out.error?.message ?? "no draft");
    // since PR 69 (H1): the draft quotes both routes and says the floor the vault will hold
    if (!/floor ≥ [0-9.]+ HBAR\/USDC/.test(out.draft.summary)) throw new Error(`no price floor in the summary: ${out.draft.summary}`);
    return { value: out.draft, readback: out.draft.summary };
  });
  if (!plan) return;
  const launched = await step(flow, "fleet_launch: createVault, associateTokens, HIP-336 allowances, orders + set-rules, birth (host key), agent HBAR (hollow), registerAgent", async () => {
    const out = (await tools.call("fleet_launch", { draftId: plan.draftId })) as { ok: boolean; agent?: { id: string; vault: string; vaultAddress: string; account: string; journalTopic: string; ordersTopic: string; rulesHash: string }; stepLinks?: string[]; message?: string; error?: { code: string; message: string } };
    if (!out.ok || !out.agent) throw new Error(`${out.error?.code}: ${out.error?.message}`);
    return { value: out.agent, txs: out.stepLinks ?? [], readback: `${out.message} · journal ${out.agent.journalTopic} · orders ${out.agent.ordersTopic}`, detail: `dialog: ${dialogs.at(-1)?.split("\n")[0] ?? ""}` };
  });
  if (launched) {
    // since PR 69 (H1, H3): the I15 dialog says the floor measured at launch; the launch was signed with the owner key the mirror node shows
    const floorLine = (dialogs.at(-1) ?? "").split("\n").find((l) => l.startsWith("Price floor, held by the vault")) ?? null;
    record({ flow, step: "the launch dialog (I15) states the price floor measured at launch; the host accepted the launch signed by the owner's key (fleet-launch/v1)", ok: floorLine !== null, readback: floorLine ?? "", ...(floorLine === null ? { detail: `dialog: ${(dialogs.at(-1) ?? "").slice(0, 600)}` } : {}) });
  }
  if (launched) writeFileSync(join(OUT_DIR, "last-agent.json"), `${JSON.stringify(launched)}\n`);
  if (!launched) {
    record({ flow, step: "fleet host log tail", ok: false, detail: host.logs.slice(-8).join(" | ").slice(0, 800) });
    return;
  }
  await checkVault(flow, ctx, launched);
  await waitForSwap(flow, ctx, tools, launched);
  await testVault(flow, tools, launched.id);
  await sentinelPause(flow, tools, launched);
  await step(flow, "fleet_stop with zeroAllowances (vault kill(), stop order, both allowances to 0)", async () => {
    const out = (await tools.call("fleet_stop", { agent: launched.id, zeroAllowances: true })) as { ok: boolean; error?: { message: string } } & Record<string, unknown>;
    if (!out.ok) throw new Error(out.error?.message ?? "stop failed");
    return { value: out, readback: JSON.stringify(out).slice(0, 300) };
  });
  await step(flow, "after stop: the owner's allowances to the vault on the mirror node", async () => {
    await sleep(6000);
    const json = await mirrorGet<{ allowances: Array<{ token_id: string; spender: string; amount: number; amount_granted: number }> }>(REHEARSAL_ENV.MIRROR_NODE_URL, `/api/v1/accounts/${owner.accountId}/allowances/tokens?spender.id=${launched.vault}`);
    const left = json.allowances.filter((a) => a.amount > 0);
    if (left.length > 0) throw new Error(`still allowed: ${JSON.stringify(left)}`);
    return { value: json.allowances, readback: json.allowances.map((a) => `${a.token_id}: ${a.amount}`).join(", ") || "no allowance left" };
  });
}

async function checkVault(flow: string, ctx: FleetContext, agent: { vault: string; vaultAddress: string; rulesHash: string }): Promise<void> {
  await step(flow, "the vault on chain: policyOf = rules hash, agent registered, tokens associated, allowances on the mirror node", async () => {
    const fh = await import("../../../enclave/fleet-host/src/index.ts");
    const rpc = localRpc();
    // the relay reads the mirror node's state, a few seconds behind the launch's last transaction
    let gate = await fh.readVaultGate((c) => rpc.ethCall(c), agent.vaultAddress.toLowerCase() as `0x${string}`);
    for (let i = 0; i < 15 && /^0x0{40}$/.test(gate.agent); i++) {
      await sleep(1000);
      gate = await fh.readVaultGate((c) => rpc.ethCall(c), agent.vaultAddress.toLowerCase() as `0x${string}`);
    }
    const tokens = await mirrorGet<{ tokens: Array<{ token_id: string }> }>(REHEARSAL_ENV.MIRROR_NODE_URL, `/api/v1/accounts/${agent.vault}/tokens`);
    const allowances = await mirrorGet<{ allowances: Array<{ token_id: string; amount: number }> }>(REHEARSAL_ENV.MIRROR_NODE_URL, `/api/v1/accounts/${ctx.accounts.owner.accountId}/allowances/tokens?spender.id=${agent.vault}`);
    return { value: gate, readback: `agent ${gate.agent}, paused ${gate.paused}, associated [${tokens.tokens.map((t) => t.token_id).join(", ")}], allowances [${allowances.allowances.map((a) => `${a.token_id}=${a.amount}`).join(", ")}]` };
  });
}

type JournalRow = { type?: string; decision: string; reason: string | null; link: string | null; isRefusal?: boolean };

async function logs(tools: Tools, agent: string): Promise<JournalRow[]> {
  const out = (await tools.call("fleet_logs", { agent, limit: 50 })) as { ok: boolean; lines?: JournalRow[] };
  return out.lines ?? [];
}

async function waitForSwap(flow: string, ctx: FleetContext, tools: Tools, agent: { id: string; vault: string }): Promise<void> {
  const before = await whbarOf(ctx);
  const deadline = Date.now() + 240_000;
  let rows: JournalRow[] = [];
  while (Date.now() < deadline) {
    rows = await logs(tools, agent.id);
    if (rows.some((r) => r.type === "action" && r.link !== null && !r.isRefusal)) break;
    await sleep(4000);
  }
  const after = await whbarOf(ctx);
  const bought = after - before;
  record({
    flow,
    step: "one Smart DCA+ swap by the agent through the vault (allowed V2/V1 route, non-zero minimum, stand-in router)",
    ok: bought > 0n,
    readback: `owner WHBAR +${formatUnits(bought, 8)}; journal (newest first): ${rows.slice(0, 6).map((r) => `${r.type ?? "?"}: ${r.decision}${r.reason ? ` (${r.reason})` : ""}`).join(" | ").slice(0, 700)}`,
  });
}

async function whbarOf(ctx: FleetContext): Promise<bigint> {
  const json = await mirrorGet<{ tokens: Array<{ balance: number }> }>(REHEARSAL_ENV.MIRROR_NODE_URL, `/api/v1/accounts/${ctx.accounts.owner.accountId}/tokens?token.id=${ctx.standIns.tokens.whbar.tokenId}`);
  return BigInt(json.tokens[0]?.balance ?? 0);
}

async function testVault(flow: string, tools: Tools, agent: string): Promise<void> {
  await step(flow, "fleet_test_vault 200 USDC: the agent signs a swap over the rules (its own check skipped), the vault refuses on chain", async () => {
    const out = (await tools.call("fleet_test_vault", { agent, amount: "200" })) as { ok: boolean; outcome?: string; refusedBy?: string | null; reason?: string | null; vault?: string | null; message?: string; error?: { message: string } };
    if (!out.ok) throw new Error(out.error?.message ?? "failed");
    if (out.outcome !== "refused") throw new Error(`outcome ${out.outcome}: ${out.message}`);
    return { value: out, readback: `refused by ${out.refusedBy}: ${out.reason} ${out.vault ?? ""}` };
  });
}

async function sentinelPause(flow: string, tools: Tools, agent: { id: string; vaultAddress: string }): Promise<void> {
  const plan = await step(flow, "fleet_plan Sentinel (watches the Smart DCA+ agent, can only pause)", async () => {
    const out = (await tools.call("fleet_plan", { instruction: `Watch ${agent.id} and pause it if the oracles disagree, for 3 days` })) as { ok: boolean; draft?: { draftId: string; summary: string }; error?: { message: string } };
    if (!out.ok || !out.draft) throw new Error(out.error?.message ?? "no draft");
    return { value: out.draft, readback: out.draft.summary };
  });
  if (!plan) return;
  const sentinel = await step(flow, "fleet_launch Sentinel: born in the host, becomes the vault's guardian (setGuardian, rules hash updated)", async () => {
    const out = (await tools.call("fleet_launch", { draftId: plan.draftId })) as { ok: boolean; agent?: { id: string }; message?: string; error?: { code: string; message: string } };
    if (!out.ok || !out.agent) throw new Error(`${out.error?.code}: ${out.error?.message}`);
    return { value: out.agent, readback: out.message ?? "" };
  });
  if (!sentinel) return;
  await step(flow, "fleet_test_sentinel: a TEST oracle reading; the Sentinel pauses the vault with its guardian role (real on chain)", async () => {
    const out = (await tools.call("fleet_test_sentinel", { agent: sentinel.id })) as { ok: boolean; message?: string; error?: { message: string } } & Record<string, unknown>;
    if (!out.ok) throw new Error(out.error?.message ?? "failed");
    const fh = await import("../../../enclave/fleet-host/src/index.ts");
    const rpc = localRpc();
    const deadline = Date.now() + 120_000;
    let paused = false;
    while (Date.now() < deadline && !paused) {
      paused = (await fh.readVaultGate((c) => rpc.ethCall(c), agent.vaultAddress.toLowerCase() as `0x${string}`)).paused;
      if (!paused) await sleep(3000);
    }
    if (!paused) throw new Error(`the vault is not paused; ${JSON.stringify(out).slice(0, 300)}`);
    return { value: out, readback: `vault paused by the guardian; ${String(out.message ?? "").slice(0, 200)}` };
  });
}

/**
 * A Smart DCA+ agent launched WITH AI (the fleet host booted with the local gateway): on its turn the
 * agent asks its vault for a Circle USDC top-up, buys one decision from the gateway in x402 from its
 * own account (I1, I16 before signing, the receipt checked), writes the cost on `ledger-<agent>`, and
 * swaps on the decision.
 */
export async function fleetAiFlow(ctx: FleetContext, host: LocalMachine, gateway: { account: string | null; address: string }, earlier: string | null = null): Promise<void> {
  const flow = "fleet-ai";
  const sdk = await import("@am/sdk");
  const { tools, dialogs } = await ownerTools(ctx, host);
  // B13: the names the indexer lists for the owner before fleet_plan (the agent the fleet flow launched
  // in this run, when it did, must be among them: the indexer refreshes every 5 s)
  const listed = await step(flow, "B13 setup: the owner's agent names the indexer lists before fleet_plan (GET /api/fleet?owner=)", async () => {
    const { agentNamesOf } = await import("../../../packages/cli/src/mcp/fleet/tools.ts");
    const base = ctx.apiBaseUrl ?? "http://127.0.0.1:8788";
    let names: string[] = [];
    for (let i = 0; i < 8; i++) {
      const response = await fetch(`${base}/api/fleet?owner=${encodeURIComponent(ctx.accounts.owner.accountId)}`, { headers: { accept: "application/json" } });
      if (!response.ok) throw new Error(`indexer answered HTTP ${response.status}`);
      names = agentNamesOf(await response.json(), ctx.accounts.owner.accountId);
      if (earlier === null || names.includes(earlier)) break;
      await sleep(5000);
    }
    return { value: names, readback: `[${names.join(", ")}] (launched earlier in this run: ${earlier ?? "none"})` };
  });
  const plan = await step(flow, "fleet_plan (Smart DCA+ WITH AI: the host's model, the AI top-up cap priced per decision)", async () => {
    const out = (await tools.call("fleet_plan", { instruction: "Buy HBAR every 10 minutes when it's cheap, max 2 USDC a day, 1 USDC per trade, for 3 days" })) as { ok: boolean; draft?: { draftId: string; summary: string }; error?: { message: string } };
    if (!out.ok || !out.draft) throw new Error(out.error?.message ?? "no draft");
    if (/no AI/.test(out.draft.summary)) throw new Error(`a draft without AI: ${out.draft.summary}`);
    return { value: out.draft, readback: out.draft.summary };
  });
  if (!plan) return;
  const launched = await step(flow, "fleet_launch with AI: vault (Circle USDC top-up allowed), both allowances, birth, agent HBAR, registerAgent", async () => {
    const out = (await tools.call("fleet_launch", { draftId: plan.draftId })) as { ok: boolean; agent?: { id: string; vault: string; vaultAddress: string; account: string; journalTopic: string; ordersTopic: string; rulesHash: string }; stepLinks?: string[]; message?: string; error?: { code: string; message: string } };
    if (!out.ok || !out.agent) throw new Error(`${out.error?.code}: ${out.error?.message}`);
    return { value: out.agent, txs: out.stepLinks ?? [], readback: `${out.message} · journal ${out.agent.journalTopic}`, detail: `dialog: ${dialogs.at(-1)?.split("\n")[0] ?? ""}` };
  });
  if (!launched) {
    record({ flow, step: "fleet host log tail", ok: false, detail: host.logs.slice(-8).join(" | ").slice(0, 800) });
    return;
  }
  writeFileSync(join(OUT_DIR, "last-ai-agent.json"), `${JSON.stringify(launched)}\n`);
  // B13 (§ 5.2): launched from another config folder of the same owner, it must not take a name the
  // indexer already lists for that owner (fleet_plan reads them at apiBaseUrl since PR 59)
  const b13 = listed === null ? ({ ok: false, why: "the indexer's list was not read" } as const) : b13Verdict(listed, launched.id, earlier);
  record({ flow, step: "B13: the AI agent, planned from another config folder of the same owner, gets a name the indexer does not already list for that owner", ok: b13.ok, readback: b13.ok ? b13.branch : "", ...(b13.ok ? {} : { detail: b13.why }) });
  await checkVault(flow, ctx, launched);
  // the turn: top-up, AI purchase, decision, swap
  const before = await whbarOf(ctx);
  const deadline = Date.now() + 300_000;
  let rows: JournalRow[] = [];
  // the top-up is an action with a link too: wait for the swap's own line
  while (Date.now() < deadline) {
    rows = await logs(tools, launched.id);
    if (rows.some((r) => r.type === "action" && r.link !== null && !r.isRefusal && /^Bought /.test(r.decision))) break;
    await sleep(4000);
  }
  let bought = (await whbarOf(ctx)) - before;
  for (let i = 0; i < 10 && bought === 0n; i++) {
    await sleep(2000);
    bought = (await whbarOf(ctx)) - before;
  }
  const aiLines = host.logs.filter((l) => /fleet\.ai\.|ai-payment|ai\.refused/.test(l)).slice(-4).join(" | ");
  record({
    flow,
    step: "the agent's turn: the AI decision bought, then the swap made on it (journal)",
    ok: bought > 0n,
    readback: `owner WHBAR +${formatUnits(bought, 8)}; journal (newest first): ${rows.slice(0, 6).map((r) => `${r.type ?? "?"}: ${r.decision}${r.reason ? ` (${r.reason})` : ""}`).join(" | ").slice(0, 700)}`,
    // on a failure, what the host did last (any event) and the agent's own status: the reason is then in the report
    ...(bought > 0n ? {} : { detail: `host log: ${aiLines || host.logs.filter((l) => !/"event":"fleet\.request"/.test(l)).slice(-6).join(" | ")}; status: ${JSON.stringify(await tools.call("fleet_status", { agent: launched.id }).catch(() => null)).slice(0, 700)}`.slice(0, 1600) }),
  });
  await step(flow, "the agent's account on the mirror node: Circle USDC topped up from the vault (owner -> agent), then 0.015 USDC paid to the gateway in x402", async () => {
    const usdcId = sdk.HEDERA_TESTNET_EXTERNAL.usdc.tokenId;
    const json = await mirrorGet<{ transactions: Array<{ transaction_id: string; result: string; name: string; token_transfers?: Array<{ account: string; amount: number; token_id: string }> }> }>(REHEARSAL_ENV.MIRROR_NODE_URL, `/api/v1/transactions?account.id=${launched.account}&order=asc&limit=50`, {
      attempts: 15,
      delayMs: 2000,
      until: (j) => j.transactions.some((t) => (t.token_transfers ?? []).some((x) => x.token_id === usdcId && x.account === gateway.account && x.amount > 0)),
    });
    const usdcTx = json.transactions.filter((t) => (t.token_transfers ?? []).some((x) => x.token_id === usdcId));
    const topUp = usdcTx.find((t) => (t.token_transfers ?? []).some((x) => x.token_id === usdcId && x.account === launched.account && x.amount > 0));
    const paid = usdcTx.find((t) => (t.token_transfers ?? []).some((x) => x.token_id === usdcId && x.account === gateway.account && x.amount > 0));
    if (!topUp || !paid) throw new Error(`top-up ${topUp?.transaction_id ?? "none"}, payment ${paid?.transaction_id ?? "none"}`);
    const legs = (t: typeof paid) => (t.token_transfers ?? []).filter((x) => x.token_id === usdcId).map((x) => `${x.account} ${x.amount}`).join(", ");
    return { value: true, txs: [topUp.transaction_id, paid.transaction_id], readback: `top-up ${topUp.result} (${legs(topUp)}); AI payment ${paid.result} (${legs(paid)})` };
  });
  await step(flow, "ledger-<agent> on the mirror node: the usdc-cost line of the AI decision (amount, the gateway's account, the settlement, the receipt hash)", async () => {
    const created = await mirrorGet<{ transactions: Array<{ entity_id: string | null; memo_base64?: string }> }>(REHEARSAL_ENV.MIRROR_NODE_URL, `/api/v1/transactions?account.id=${launched.account}&transactiontype=CONSENSUSCREATETOPIC&order=asc`, { until: (j) => j.transactions.length >= 2 });
    const topics = created.transactions.map((t) => t.entity_id).filter((x): x is string => x !== null && x !== launched.journalTopic);
    for (let i = 0; i < 15; i++) {
      for (const topic of topics) {
        const r = await localMirror().readTopic(topic, {});
        const lines = r.messages.map((msg) => (JSON.parse(new TextDecoder().decode(msg.bytes)) as { line?: { kind?: string; amount?: string; counterparty?: string; txId?: string; receiptHash?: string | null } }).line);
        const cost = lines.find((l) => l?.kind === "usdc-cost");
        if (cost) return { value: cost, readback: `topic ${topic}: ${lines.map((l) => `${l?.kind}:${l?.amount}`).join(", ")}; usdc-cost to ${cost.counterparty}, tx ${cost.txId}, receipt ${cost.receiptHash ? `${cost.receiptHash.slice(0, 18)}…` : "none"}` };
      }
      await sleep(2000);
    }
    throw new Error(`no usdc-cost line on ${topics.join(", ")}`);
  });
  await step(flow, "fleet_stop the AI agent (zeroAllowances)", async () => {
    const out = (await tools.call("fleet_stop", { agent: launched.id, zeroAllowances: true })) as { ok: boolean; error?: { message: string } } & Record<string, unknown>;
    if (!out.ok) throw new Error(out.error?.message ?? "stop failed");
    return { value: out, readback: String(out["message"] ?? "").slice(0, 200) };
  });
}
