/**
 * The sealed skill on the local network, with our real code at each step:
 * 1. its manifest (the template's, the local creator named in it) and its machine's compose
 *    (`skillMachineCompose` of `@am/skill-base`);
 * 2. its machine (kit `Machine`, mock TEE serving that compose) with a paid sealed `/run` route
 *    whose `settled` hook queues the split, as the skill gate does, on the real `Splitter`
 *    (`RecipientBook` reading the chain, `createHederaUsdcTransfers` signing with the machine key);
 * 3. `node ops/scripts/publish-skill.ts` (creator's `SkillRegistry.publish`, platform's HCS-2
 *    `register`), the verifier's `setStatus(verified)` (`hederaChainWriter` of `services/verifier`),
 *    `publish-skill --update`, then `AllowImage.s.sol` and the route C admission for `skill:<id>`;
 * 4. x402: the CLI's payer (`createX402Payer`, with the I16 payTo check and the I11 spend guard)
 *    pays the sealed call through the local facilitator; the machine settles, signs its receipt,
 *    and splits the price in ONE transfer to the creator, the operator and the platform.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hexToBytes, type Hex } from "viem";
import { formatUsdc } from "@am/sdk";
import type { LocalAccount, Role } from "./accounts.ts";
import { LOCAL_DEPLOYMENTS, OUT_DIR, REHEARSAL_ENV, REPO_ROOT } from "./env.ts";
import { localClientSigner, type FacilitatorLike } from "./facilitator.ts";
import { mirrorGet } from "./hedera.ts";
import { admitMachine, bootMachine, deployPkg, fetchAttestationRetrying, kit, localMirror, localRpc, type LocalMachine } from "./machines.ts";
import { record, step } from "./results.ts";

export const SKILL_PRICE = 10_000n; // 0.01 USDC, the template's price
const fakeDigest = (byte: string) => `sha256:${byte.repeat(64)}`;

export type SkillContext = {
  accounts: Record<Role, LocalAccount>;
  deployments: { contracts: Record<string, { address: string; contractId: string }>; topics: Record<string, string> };
  facilitator: FacilitatorLike;
};

export async function skillFlow(ctx: SkillContext, port: number): Promise<LocalMachine | null> {
  const flow = "skill";
  const enclaveRegistry = ctx.deployments.contracts["EnclaveRegistry"]!.address as `0x${string}`;
  const skillRegistry = ctx.deployments.contracts["SkillRegistry"]!.address as `0x${string}`;
  const { creator, platform, skillVerifier, operator } = ctx.accounts;
  const k = await kit();
  const d = await deployPkg();
  const sb = await import("../../../enclave/skill-base/src/index.ts");
  const compose = await import("../../../enclave/skill-base/src/compose.ts");

  // 1. the manifest's exact bytes and the machine's compose
  const workerImage = `ghcr.io/rehearsal/template-word-count-worker@${fakeDigest("b")}`;
  const template = JSON.parse(readFileSync(`${REPO_ROOT}skills/_template/manifest.json`, "utf8")) as Record<string, unknown>;
  const manifest = { ...template, image: workerImage, creator: { account: creator.accountId, address: creator.evmAddress } };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  mkdirSync(`${OUT_DIR}/skill`, { recursive: true });
  const manifestPath = `${OUT_DIR}/skill/manifest.json`;
  writeFileSync(manifestPath, manifestText);
  const gateConfig = JSON.parse(readFileSync(`${REPO_ROOT}skills/_template/machine/gate.json`, "utf8")) as unknown;
  const url = `http://127.0.0.1:${port}`;
  const built = compose.skillMachineCompose({
    name: "rehearsal-template-word-count",
    imageVersion: "0.1.0-rehearsal",
    enclaveRegistry,
    skillRegistry,
    gateImage: `ghcr.io/rehearsal/skill-base@${fakeDigest("c")}`,
    workerImage,
    gateConfig,
    manifestBytes: new TextEncoder().encode(manifestText),
    publicUrl: url,
  });
  record({ flow, step: `skillMachineCompose (${built.role})`, ok: built.check.ok, readback: `compose hash ${built.composeHash}`, ...(built.check.ok ? {} : { detail: built.check.errors.join("; ") }) });
  const role = built.role;
  const skill = sb.loadSkill(gateConfig, new TextEncoder().encode(manifestText));

  // 2. the machine, its paid route and its splitter
  const m = await bootMachine({ role, appCompose: built.appComposeJson, port, enclaveRegistry, operator, facilitators: [ctx.facilitator as never], skillVersion: skill.manifest.version });
  const reads = sb.createGateChainReads({ rpcUrls: [REHEARSAL_ENV.HEDERA_JSON_RPC_URL], mirrorUrl: REHEARSAL_ENV.MIRROR_NODE_URL, skillRegistry, enclaveRegistry, identityRegistry: (await import("@am/sdk")).HEDERA_TESTNET_EXTERNAL.erc8004.identity });
  const log = k.createLogger({ sink: (line) => m.logs.push(line), base: { role } });
  const splitter = new sb.Splitter({
    transfers: sb.createHederaUsdcTransfers({ keys: m.machine.keys, mirrorBaseUrl: REHEARSAL_ENV.MIRROR_NODE_URL }),
    recipients: new sb.RecipientBook({ reads, machineAddress: m.machine.keys.address }),
    ledger: m.machine.ledger,
    account: () => m.machine.state.account,
    base: "net",
    log,
  });
  m.machine.sealedRoute("/run", {
    price: () => ({ amount: SKILL_PRICE, resource: `${url}/sealed/v1`, description: "count_words (rehearsal)", discovery: { input: { document: "…" }, inputSchema: { type: "object" } } }),
    handle: async () => ({ status: 200, body: { words: 3, lines: 1 } }),
    settled: (_request, event) => {
      splitter.enqueue({ paymentTx: event.transaction, gross: event.amount, costs: 0n, creatorAddress: creator.evmAddress, bps: skill.manifest.split });
    },
  });

  const doc = await fetchAttestationRetrying(d, url);
  const report = k.parseTdxQuote(hexToBytes(doc.quote as Hex));
  const imageId = d.imageIdOf(report, doc.composeHash as Hex);

  // 3. publication, status, admission
  const opsEnv = {
    PATH: process.env["PATH"] ?? "",
    ...REHEARSAL_ENV,
    SKILL_CREATOR_ACCOUNT_ID: creator.accountId,
    SKILL_CREATOR_PRIVATE_KEY: creator.keyHex,
    PLATFORM_ACCOUNT_ID: platform.accountId,
    PLATFORM_PRIVATE_KEY: platform.keyHex,
  };
  const publishSkill = (args: string[]) =>
    execFileSync(process.execPath, ["ops/scripts/publish-skill.ts", manifestPath, ...args, "--deployments", LOCAL_DEPLOYMENTS], { cwd: REPO_ROOT, encoding: "utf8", env: opsEnv, stdio: ["ignore", "pipe", "pipe"] });
  const published = await step(flow, "node ops/scripts/publish-skill.ts --image-id (SkillRegistry.publish by the creator, HCS-2 register by the platform)", async () => {
    const out = publishSkill(["--image-id", imageId]);
    return { value: out, detail: out.split("\n").filter((l) => /publish|register|FAIL|tx|transaction/i.test(l)).join(" | ").slice(0, 600) };
  });
  if (!published) return m;
  const onChain = await step(flow, "SkillRegistry.get after publish (pending, fingerprints)", async () => {
    const cli = await import("../../../packages/cli/src/chain.ts");
    const r = cli.chainReadsFrom({ rpc: localRpc(), mirror: localMirror(), contracts: { enclaveRegistry, skillRegistry, receiptVotes: null }, identityRegistry: (await import("@am/sdk")).HEDERA_TESTNET_EXTERNAL.erc8004.identity });
    // the relay may reset an idle keep-alive socket under this read (B8): read again, three times at most
    let s: Awaited<ReturnType<typeof r.skillGet>> = null;
    for (let attempt = 1; ; attempt++) {
      try {
        s = await r.skillGet(skill.manifest.name, skill.manifest.version);
        break;
      } catch (error) {
        if (attempt >= 3) throw error;
        await new Promise((done) => setTimeout(done, 2000));
      }
    }
    if (!s) throw new Error("not on SkillRegistry");
    return { value: s, readback: `status ${s.status}, imageId ${s.imageId}, packageHash ${s.packageHash}, price ${formatUsdc(s.price)}, split ${JSON.stringify(s.split)}` };
  });
  if (!onChain) return m;
  let statusTx: string | null = null;
  await step(flow, "verifier: SkillRegistry.setStatus(verified) with the measured fingerprints (services/verifier hederaChainWriter)", async () => {
    const verifier = await import("../../../services/verifier/src/onchain.ts");
    const { encodeFunctionData, keccak256, stringToBytes } = await import("viem");
    const writer = await verifier.hederaChainWriter({ accountId: skillVerifier.accountId, privateKeyHex: skillVerifier.keyHex, skillRegistryContractId: ctx.deployments.contracts["SkillRegistry"]!.contractId });
    try {
      const args = [skill.manifest.name, skill.manifest.version, verifier.STATUS_INDEX.verified, keccak256(stringToBytes("rehearsal report")), onChain.imageId, onChain.packageHash] as const;
      const data = encodeFunctionData({ abi: verifier.SKILL_REGISTRY_WRITE_ABI, functionName: "setStatus", args });
      const { txId } = await writer.setStatus({ id: args[0], version: args[1], status: "verified", reportHash: args[3], measuredImageId: args[4], measuredPackageHash: args[5], data });
      statusTx = txId ? (await import("@am/sdk")).toDashTransactionId(txId) : null;
      return { value: txId, txs: statusTx ? [statusTx] : [] };
    } finally {
      writer.close();
    }
  });
  // the relay reads the mirror node, a few seconds behind consensus: wait until it shows the new status
  const cli = await import("../../../packages/cli/src/chain.ts");
  const chainReads = cli.chainReadsFrom({ rpc: localRpc(), mirror: localMirror(), contracts: { enclaveRegistry, skillRegistry, receiptVotes: null }, identityRegistry: (await import("@am/sdk")).HEDERA_TESTNET_EXTERNAL.erc8004.identity });
  for (let i = 0; i < 20 && (await chainReads.skillGet(skill.manifest.name, skill.manifest.version).catch(() => null))?.status !== "verified"; i++) await new Promise((r) => setTimeout(r, 1000));
  await step(flow, "node ops/scripts/publish-skill.ts --update (HCS-2 update with the status read on chain)", async () => {
    // without the verifier's report message on `verify`, the status transaction is given by hand
    const out = publishSkill(["--update", ...(statusTx ? ["--status-tx", statusTx] : [])]);
    return { value: out, detail: out.split("\n").filter((l) => /update|status|FAIL/i.test(l)).join(" | ").slice(0, 500) };
  });
  const admitted = await admitMachine(flow, m, { accounts: ctx.accounts, enclaveRegistry, machinesTopic: ctx.deployments.topics["machines"]!, expectedComposeHash: built.composeHash });
  if (admitted) {
    await step(flow, `EnclaveRegistry.isAdmitted(skill machine, ${role})`, async () => {
      const ok = await k.createAdmissionReader({ rpc: localRpc(), enclaveRegistry }).isAdmitted(m.machine.keys.address, role);
      if (!ok) throw new Error("not admitted");
      return { value: ok, readback: "true" };
    });
  }
  return m;
}

/** x402 from the client account to the skill machine, then the split. */
export async function x402Flow(ctx: SkillContext, m: LocalMachine): Promise<void> {
  const flow = "x402";
  const enclaveRegistry = ctx.deployments.contracts["EnclaveRegistry"]!.address;
  const skillRegistry = ctx.deployments.contracts["SkillRegistry"]!.address;
  const sdk = await import("@am/sdk");
  const cliChain = await import("../../../packages/cli/src/chain.ts");
  const cliPay = await import("../../../packages/cli/src/payments.ts");
  const cliSpend = await import("../../../packages/cli/src/spend.ts");
  const cliSealed = await import("../../../packages/cli/src/sealed.ts");
  // wait for the machine's ERC-8004 identity (its payTo proof, I16)
  const deadline = Date.now() + 120_000;
  while (m.machine.state.erc8004AgentId === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1000));
  const reads = cliChain.chainReadsFrom({ rpc: localRpc(), mirror: localMirror(), contracts: { enclaveRegistry, skillRegistry, receiptVotes: ctx.deployments.contracts["ReceiptVotes"]!.address }, identityRegistry: sdk.HEDERA_TESTNET_EXTERNAL.erc8004.identity });
  const admission = await reads.admissionOf(m.machine.keys.address, m.role);
  if (!admission) {
    record({ flow, step: "the skill machine's admitted HPKE key", ok: false, detail: "not admitted" });
    return;
  }
  const payer = cliPay.createX402Payer({
    signer: localClientSigner(ctx.accounts.client) as never,
    guard: cliSpend.createFileSpendGuard({ path: `${OUT_DIR}/spend.json`, caps: sdk.INIT_WALLET_CAPS }),
    payToReads: reads,
  });
  const before = await usdcBalances([ctx.accounts.client.accountId, ctx.accounts.creator.accountId, ctx.accounts.operator.accountId, ctx.accounts.platform.accountId]);
  const paid = await step(flow, "client pays the sealed /run call: 402, I16 payTo check (agentWallet, admission, payee = the sealed-to key), signed transfer, facilitator verify and settle", async () => {
    const sealed = await cliSealed.sealInner(hexToBytes(admission.hpkeKey), { v: 1, method: "POST", path: "/run", headers: {}, body: { document: "one two three" } } as never);
    const r = await payer.fetchPaying(`${m.url}/sealed/v1`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: sealed.sealed.message as unknown as RequestInit["body"] }, { role: m.role, agentId: m.machine.state.erc8004AgentId?.toString() ?? null, payee: m.machine.keys.address, exactAmount: SKILL_PRICE });
    const bytes = new Uint8Array(await r.response.arrayBuffer());
    if (r.response.status !== 200) throw new Error(`outer ${r.response.status}: ${new TextDecoder().decode(bytes).slice(0, 300)}`);
    const inner = await cliSealed.openInner(sealed, bytes);
    return { value: { inner, payment: r.payment }, txs: r.payment?.transactionId ? [r.payment.transactionId] : [], readback: `inner status ${inner.status}, receipt ${inner.receipt ? "signed" : "none"}, payTo ${r.payment?.payTo}, facilitator ${JSON.stringify(ctx.facilitator.calls)}` };
  });
  if (!paid) {
    record({ flow, step: "facilitator calls", ok: false, detail: JSON.stringify(ctx.facilitator.calls) });
    return;
  }
  await step(flow, "the payment on the mirror node (client debited 0.01 USDC, machine credited)", async () => {
    const tx = paid.payment?.transactionId;
    if (!tx) throw new Error("no settlement transaction id");
    const json = await mirrorGet<{ transactions: Array<{ result: string; token_transfers: Array<{ account: string; amount: number; token_id: string }> }> }>(REHEARSAL_ENV.MIRROR_NODE_URL, `/api/v1/transactions/${tx}`);
    const t = json.transactions[0]!;
    return { value: t, readback: `${t.result}: ${t.token_transfers.map((x) => `${x.account} ${x.amount}`).join(", ")}` };
  });
  // the split runs in the background (the route's settled hook): wait for the creator's credit
  const splitDeadline = Date.now() + 90_000;
  let after = before;
  while (Date.now() < splitDeadline) {
    after = await usdcBalances([ctx.accounts.client.accountId, ctx.accounts.creator.accountId, ctx.accounts.operator.accountId, ctx.accounts.platform.accountId]);
    if ((after[ctx.accounts.creator.accountId] ?? 0n) > (before[ctx.accounts.creator.accountId] ?? 0n)) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  const delta = (id: string) => (after[id] ?? 0n) - (before[id] ?? 0n);
  const creatorGot = delta(ctx.accounts.creator.accountId);
  const deltas = `creator +${creatorGot}, operator +${delta(ctx.accounts.operator.accountId)}, platform +${delta(ctx.accounts.platform.accountId)}, client ${delta(ctx.accounts.client.accountId)}`;
  // the check that can fail: ONE successful transaction on the mirror node pays the three exact parts
  const sb = await import("../../../enclave/skill-base/src/index.ts");
  const manifest = JSON.parse(readFileSync(`${OUT_DIR}/skill/manifest.json`, "utf8")) as { split: { creator: number; operator: number; platform: number } };
  const parts = sb.splitAmounts(SKILL_PRICE, manifest.split);
  const token = (await import("@am/sdk")).HEDERA_TESTNET_EXTERNAL.usdc.tokenId;
  const expected: SplitExpectation = { token, machine: m.machine.state.account, creator: ctx.accounts.creator.accountId, operator: ctx.accounts.operator.accountId, platform: ctx.accounts.platform.accountId, parts };
  let found: SplitFound | null = null;
  try {
    const list = await mirrorGet<{ transactions: MirrorTransaction[] }>(REHEARSAL_ENV.MIRROR_NODE_URL, `/api/v1/transactions?account.id=${expected.creator}&order=desc&limit=25`, { attempts: 20, delayMs: 1500, until: (json) => findSplitTransaction(json.transactions, expected) !== null });
    found = findSplitTransaction(list.transactions, expected);
  } catch {
    found = null;
  }
  record({
    flow: "split",
    step: `one atomic transfer from the skill machine to creator, operator and platform (${manifest.split.creator / 100} / ${manifest.split.operator / 100} / ${manifest.split.platform / 100} %: ${parts.creator}/${parts.operator}/${parts.platform}), checked on the mirror node`,
    ok: found !== null,
    ...(found ? { txs: [found.transactionId] } : {}),
    readback: found ? `${found.transactionId}: ${found.legs}; balances ${deltas}` : deltas,
    ...(found ? {} : { detail: `no single transaction pays ${parts.creator}/${parts.operator}/${parts.platform}; ${m.logs.filter((l) => /split/.test(l)).slice(-5).join(" | ")}`.slice(0, 600) }),
  });
}

export type MirrorTransaction = { transaction_id: string; result: string; token_transfers?: Array<{ account: string; amount: number; token_id: string }> };
export type SplitExpectation = { token: string; machine: string | null; creator: string; operator: string; platform: string; parts: { creator: bigint; operator: bigint; platform: bigint } };
export type SplitFound = { transactionId: string; legs: string };

/**
 * The one successful transaction that credits the creator, the operator and the platform with their
 * exact parts of the token (and, when the machine's account is known, debits it the total); null when
 * no single transaction does (a split in several transfers, a wrong amount, a missing leg).
 */
export function findSplitTransaction(transactions: readonly MirrorTransaction[], expect: SplitExpectation): SplitFound | null {
  const total = expect.parts.creator + expect.parts.operator + expect.parts.platform;
  for (const t of transactions) {
    if (t.result !== "SUCCESS") continue;
    const legs = (t.token_transfers ?? []).filter((x) => x.token_id === expect.token);
    const net = (account: string) => legs.filter((x) => x.account === account).reduce((sum, x) => sum + BigInt(x.amount), 0n);
    if (net(expect.creator) !== expect.parts.creator || net(expect.operator) !== expect.parts.operator || net(expect.platform) !== expect.parts.platform) continue;
    if (expect.machine !== null && net(expect.machine) !== -total) continue;
    return { transactionId: t.transaction_id, legs: legs.map((x) => `${x.account} ${x.amount > 0 ? "+" : ""}${x.amount}`).join(", ") };
  }
  return null;
}

export async function usdcBalances(ids: string[]): Promise<Record<string, bigint>> {
  const sdk = await import("@am/sdk");
  const token = sdk.HEDERA_TESTNET_EXTERNAL.usdc.tokenId;
  const out: Record<string, bigint> = {};
  for (const id of ids) {
    const json = await mirrorGet<{ tokens: Array<{ balance: number }> }>(REHEARSAL_ENV.MIRROR_NODE_URL, `/api/v1/accounts/${id}/tokens?token.id=${token}`);
    out[id] = BigInt(json.tokens[0]?.balance ?? 0);
  }
  return out;
}

