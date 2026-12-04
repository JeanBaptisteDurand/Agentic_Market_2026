/**
 * The data seller on the local network (spec S6 § 2 ter), with its real code: a kit `Machine`
 * (role `data-seller`, mock TEE serving `dataSellerCompose`), its routes (`installDataSeller`), its
 * adaptive price (`AdaptivePrice`), its AI summaries (`SummaryService` + the skill base's
 * `PlanBuyer`, paying the local gateway from the machine's own account), as `createDataSellerFromEnv`
 * wires them, minus dstack. The snapshot reads the local stand-ins of Chainlink, Supra and the
 * SaucerSwap quoter and V1 router (the profile points the sdk's addresses at them).
 *
 * The client buys snapshots in x402 with the CLI's payer (I16: `payTo` admitted for `data-seller`
 * and its `agentWallet`, the exact price), through the local facilitator; the signed snapshot and
 * the `x-receipt` are verified. The price policy's floor is set to 0.10 USDC for the rehearsal (a
 * measured setting of the compose) so that the first check after a sale raises the price.
 */
import type { Hex } from "viem";
import type { LocalAccount, Role } from "./accounts.ts";
import { OUT_DIR, REHEARSAL_ENV } from "./env.ts";
import { localClientSigner, type FacilitatorLike } from "./facilitator.ts";
import { mirrorGet, sleep } from "./hedera.ts";
import { admitMachine, bootMachine, deployPkg, kit, localChainReads, localMirror, localRpc, type LocalMachine } from "./machines.ts";
import { record, step } from "./results.ts";

export type DataSellerContext = {
  accounts: Record<Role, LocalAccount>;
  deployments: { contracts: Record<string, { address: string; contractId: string }>; topics: Record<string, string> };
  facilitator: FacilitatorLike;
};

/** The rehearsal's price policy: the image's defaults, with the floor at 0.10 USDC (see the header). */
export const REHEARSAL_PRICE_SETTINGS = { SNAPSHOT_PRICE: "20000", PRICE_STEP: "5000", PRICE_CAP: "50000", BALANCE_FLOOR: "100000" } as const;

export async function dataSellerFlow(ctx: DataSellerContext, port: number, gatewayUrl: string): Promise<LocalMachine | null> {
  const flow = "data-seller";
  const k = await kit();
  const d = await deployPkg();
  const ds = await import("../../../enclave/data-seller/src/index.ts");
  const dsCompose = await import("../../../enclave/data-seller/src/compose.ts");
  const sb = await import("../../../enclave/skill-base/src/index.ts");
  const fh = await import("../../../enclave/fleet-host/src/index.ts");
  const x402Hedera = await import("../../../enclave/kit/node_modules/@x402/hedera/dist/esm/index.mjs");
  const x402Client = await import("../../../enclave/kit/node_modules/@x402/hedera/dist/esm/exact/client/index.mjs");
  const sdk = await import("@am/sdk");
  const enclaveRegistry = ctx.deployments.contracts["EnclaveRegistry"]!.address.toLowerCase() as `0x${string}`;
  const url = `http://127.0.0.1:${port}`;
  const env = ds.readDataSellerEnv({ GATEWAY_URL: gatewayUrl, ...REHEARSAL_PRICE_SETTINGS });
  const built = await step(flow, "dataSellerCompose (role data-seller, its settings measured in the compose)", async () => {
    const b = dsCompose.dataSellerCompose({ name: "rehearsal-data-seller", imageVersion: "0.1.0-rehearsal", enclaveRegistry, image: `ghcr.io/rehearsal/data-seller@sha256:${"9".repeat(64)}`, publicUrl: url, port, settings: { GATEWAY_URL: gatewayUrl, ...REHEARSAL_PRICE_SETTINGS } });
    return { value: b, readback: `compose hash ${b.composeHash}` };
  });
  if (!built) return null;
  const m = await bootMachine({
    role: ds.DATA_SELLER_ROLE,
    appCompose: built.appComposeJson,
    port,
    enclaveRegistry,
    operator: ctx.accounts.operator,
    facilitators: [ctx.facilitator as never],
    config: { maxInFlightPerPayer: 5, requestTimeoutMs: 60_000, name: "Hedera DeFi snapshot (data seller, rehearsal)", services: ds.dataSellerServices(url, null) },
  });
  const rpc = localRpc();
  const ethCall = (call: { to: `0x${string}`; data: `0x${string}` }) => rpc.ethCall(call);
  const usdcOf = fh.tokenBalanceReader(ethCall, sdk.HEDERA_TESTNET_EXTERNAL.usdc.address as `0x${string}`);
  const pricing = new ds.AdaptivePrice({
    policy: { base: env.SNAPSHOT_PRICE, step: env.PRICE_STEP, cap: env.PRICE_CAP, floor: env.BALANCE_FLOOR, stopBelow: env.STOP_BELOW ?? null },
    balanceOf: () => usdcOf(m.machine.keys.address as `0x${string}`),
    log: m.log,
  });
  const keys = m.machine.keys;
  let scheme: InstanceType<typeof x402Client.ExactHederaScheme> | null = null;
  const buyer = new sb.PlanBuyer({
    gatewayUrl,
    reads: ds.summaryChainReads({ rpc, mirror: localMirror(), enclaveRegistry }),
    scheme: () => {
      const account = m.machine.state.account;
      if (account === null) throw new Error("the machine's account is not funded yet");
      scheme ??= new x402Client.ExactHederaScheme(x402Hedera.createClientHederaSigner(account, x402Hedera.PrivateKey.fromBytesECDSA(keys.privateKeyBytesForHederaSdk()), { network: "hedera:testnet" }));
      return scheme as never;
    },
    machineAddress: keys.address,
    price: env.SUMMARY_PRICE,
    daily: new sb.DailySpend(env.AI_DAILY_CAP),
    log: m.log,
  });
  const summary = new ds.SummaryService({ buyer, model: env.SUMMARY_MODEL, windowMs: env.SUMMARY_WINDOW_MS, canAfford: () => pricing.canPay(env.SUMMARY_PRICE), ledger: m.machine.ledger, log: m.log });
  ds.installDataSeller({ machine: m.machine, ethCall, limits: { readTimeoutMs: env.READ_TIMEOUT_MS, chainlinkMaxAgeSeconds: env.CHAINLINK_MAX_AGE_S, supraMaxAgeSeconds: env.SUPRA_MAX_AGE_S }, summary, pricing, log: m.log });
  const admitted = await admitMachine(flow, m, { accounts: ctx.accounts, enclaveRegistry, machinesTopic: ctx.deployments.topics["machines"]!, expectedComposeHash: built.composeHash as Hex });
  if (!admitted) return m;
  const { afterBoot } = await import("./fleet.ts");
  await afterBoot(flow, m, ctx, enclaveRegistry);
  // as main.ts: the balance read at once (the machine is born with no USDC), then on a timer; the
  // rehearsal calls `check()` itself at the moments the timer would fire
  pricing.start(3_600_000);
  await sleep(1500);

  const c = ctx.deployments.contracts;
  const reads = await localChainReads({ enclaveRegistry, skillRegistry: c["SkillRegistry"]!.address, receiptVotes: c["ReceiptVotes"]!.address });
  const cliPay = await import("../../../packages/cli/src/payments.ts");
  const cliSpend = await import("../../../packages/cli/src/spend.ts");
  const payer = cliPay.createX402Payer({ signer: localClientSigner(ctx.accounts.client) as never, guard: cliSpend.createFileSpendGuard({ path: `${OUT_DIR}/spend-data-seller.json`, caps: sdk.INIT_WALLET_CAPS }), payToReads: reads });
  const agentId = m.machine.state.erc8004AgentId?.toString() ?? null;

  const buy = async (label: string, expected: bigint, wantAi: boolean) =>
    step(flow, label, async () => {
      const r = await payer.fetchPaying(`${url}${ds.SNAPSHOT_PATH}`, { method: "GET", headers: { accept: "application/json" } }, { role: ds.DATA_SELLER_ROLE, agentId, payee: keys.address, exactAmount: expected });
      const text = await r.response.text();
      if (r.response.status !== 200) throw new Error(`HTTP ${r.response.status}: ${text.slice(0, 300)}`);
      const doc = JSON.parse(text) as Record<string, unknown> & { summary: { source: string; text: string; fallbackReason: string | null }; facts: Record<string, { status?: string }> };
      const signed = await k.verifyDocument(doc, keys.address);
      if (!signed.ok) throw new Error(`snapshot signature: ${signed.reason}`);
      const header = r.response.headers.get(ds.RECEIPT_HEADER);
      if (header === null) throw new Error("no x-receipt");
      const receipt = await sdk.verifyReceipt(ds.decodeReceiptHeader(header), { expectedSigner: keys.address });
      if (!receipt.ok) throw new Error(`receipt: ${receipt.reason}`);
      if (receipt.receipt.amount !== expected.toString()) throw new Error(`receipt amount ${receipt.receipt.amount}`);
      if (wantAi && doc.summary.source !== "ai") throw new Error(`summary from ${doc.summary.source}: ${doc.summary.fallbackReason}`);
      const facts = Object.entries(doc.facts).map(([name, f]) => `${name} ${f?.status ?? "-"}`).join(", ");
      return { value: doc, txs: r.payment?.transactionId ? [r.payment.transactionId] : [], readback: `signed by the machine, receipt ${receipt.receiptHash.slice(0, 18)}… (${receipt.receipt.amount}); facts: ${facts}; summary (${doc.summary.source}): "${doc.summary.text}"${doc.summary.fallbackReason ? ` [${doc.summary.fallbackReason}]` : ""}`.slice(0, 700) };
    });

  await buy("client buys snapshot 1 in x402 (0.02 USDC; I16 payTo check, facilitator): signed answer and x-receipt verified; summary from the numbers (the machine has no USDC yet)", 20_000n, false);
  // the balance is read through the relay (eth_call on the mirror node's state, seconds behind):
  // the timer of main.ts fires minutes later; here, wait until the sale is visible, then check
  for (let i = 0; i < 30 && (await usdcOf(keys.address as `0x${string}`).catch(() => 0n)) < 20_000n; i++) await sleep(1000);
  await pricing.check();
  await step(flow, "the adaptive price after the sale: balance 0.02 under the 0.10 floor -> price raised to 0.025 (service-change line)", async () => {
    const s = pricing.status();
    if (pricing.price !== 25_000n) throw new Error(`price ${pricing.price}: ${JSON.stringify(s).slice(0, 300)}`);
    return { value: s, readback: JSON.stringify(s.events ?? s).slice(0, 400) };
  });
  await buy("client buys snapshot 2 at the new price (0.025 USDC): its AI summary bought from the gateway in x402 by the machine's own account (I1, I16, receipt), facts-only check passed", 25_000n, true);
  await step(flow, "GET /v1/snapshot/status (free): price, sales, AI summaries bought", async () => {
    const r = (await (await fetch(`${url}${ds.STATUS_PATH}`)).json()) as Record<string, unknown>;
    return { value: r, readback: JSON.stringify(r).slice(0, 500) };
  });
  await step(flow, "ledger-<agent> of the data seller on the mirror node: hbar-fee, two revenue lines, the AI summary's usdc-cost, the service-change line", async () => {
    let kinds: string[] = [];
    for (let i = 0; i < 20; i++) {
      const r = await localMirror().readTopic(m.machine.state.ledgerTopic!, {});
      kinds = r.messages.map((msg) => (JSON.parse(new TextDecoder().decode(msg.bytes)) as { line?: { kind?: string; amount?: string } }).line).map((l) => `${l?.kind}:${l?.amount}`);
      if (kinds.filter((x) => x.startsWith("revenue:")).length >= 2 && kinds.some((x) => x.startsWith("usdc-cost:")) && kinds.some((x) => x.startsWith("service-change:"))) break;
      await sleep(2000);
    }
    const ok = kinds.filter((x) => x.startsWith("revenue:")).length >= 2 && kinds.some((x) => x.startsWith("usdc-cost:")) && kinds.some((x) => x.startsWith("service-change:"));
    if (!ok) throw new Error(`lines: ${kinds.join(", ")}`);
    return { value: kinds, readback: `topic ${m.machine.state.ledgerTopic}: ${kinds.join(", ")}` };
  });
  await step(flow, "the machine's USDC on the mirror node: +0.02 +0.025 from the client, -0.015 to the gateway", async () => {
    const json = await mirrorGet<{ tokens: Array<{ balance: number }> }>(REHEARSAL_ENV.MIRROR_NODE_URL, `/api/v1/accounts/${m.machine.state.account}/tokens?token.id=${sdk.HEDERA_TESTNET_EXTERNAL.usdc.tokenId}`);
    const balance = json.tokens[0]?.balance ?? 0;
    if (balance !== 30_000) throw new Error(`balance ${balance}`);
    return { value: balance, readback: `${balance} (0.03 USDC)` };
  });
  pricing.stop();
  record({ flow, step: "data seller machine log (events only)", ok: true, readback: m.logs.filter((l) => /price|summary|plan/.test(l)).slice(-6).join(" | ").slice(0, 600) });
  return m;
}
