/**
 * Phase 1 of the rehearsal (no product code yet): the stand-ins for what does not exist on a local
 * network, then our contracts deployed with OUR scripts in their guarded local mode, then the
 * platform topics with OUR script.
 *
 * - three HTS tokens: Circle USDC and SaucerSwap USDC (6 decimals) and a WHBAR stand-in (8);
 * - the Solidity stand-ins of `contracts/script/rehearsal/RehearsalMocks.sol` (SaucerSwap V2 and V1
 *   routers and the V2 quoter at a fixed rate, Chainlink and Supra feeds, the ERC-8004 identity
 *   registry) and `test/mocks/MockErc8004.sol` (the validation registry, same rules as testnet's);
 * - `contracts/script/deploy.sh platform` and `factory` (forge scripts, then the recorder, which
 *   writes `ops/rehearsal/out/hedera-local.json`);
 * - `node ops/scripts/create-topics.ts` (writes `topics` of that file).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { AccountId, ContractCreateFlow, ContractId, TokenCreateTransaction, TokenId, TokenSupplyType, TransferTransaction } from "@hiero-ledger/sdk";
import { createPublicClient, createWalletClient, defineChain, encodeDeployData, http, type Abi, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { toLongZeroAddress } from "@am/sdk";
import { localAccounts, type LocalAccount, type Role } from "./accounts.ts";
import { EXTERNAL_FILE, LOCAL_DEPLOYMENTS, OUT_DIR, REHEARSAL_ENV, REPO_ROOT, requireLocalNetwork } from "./env.ts";
import { dashTx, localClient, mirrorGet } from "./hedera.ts";
import { record, step } from "./results.ts";

export const hederaLocal = defineChain({
  id: 298,
  name: "Hedera local (rehearsal)",
  nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
  rpcUrls: { default: { http: [REHEARSAL_ENV.HEDERA_JSON_RPC_URL] } },
});

export const publicClient = createPublicClient({ chain: hederaLocal, transport: http(REHEARSAL_ENV.HEDERA_JSON_RPC_URL, { timeout: 120_000 }) });

export function walletOf(account: LocalAccount) {
  return createWalletClient({ account: privateKeyToAccount(account.keyHex), chain: hederaLocal, transport: http(REHEARSAL_ENV.HEDERA_JSON_RPC_URL, { timeout: 120_000 }) });
}

/** A forge artifact (compiled by `forge build`). */
export function artifact(file: string, name: string): { abi: Abi; bytecode: Hex } {
  const path = `${REPO_ROOT}contracts/out/${file}/${name}.json`;
  // `forge test` does not compile script/ (the stand-ins): a fresh clone needs `forge build` once
  if (!existsSync(path)) throw new Error(`${path} is missing: run (cd contracts && ~/.foundry/bin/forge soldeer install && ~/.foundry/bin/forge build) first`);
  const json = JSON.parse(readFileSync(path, "utf8")) as { abi: Abi; bytecode: { object: Hex } };
  return { abi: json.abi, bytecode: json.bytecode.object };
}

export async function deploy(account: LocalAccount, file: string, name: string, args: readonly unknown[] = []): Promise<{ address: `0x${string}`; hash: Hex; gasUsed: bigint }> {
  const { abi, bytecode } = artifact(file, name);
  const hash = await walletOf(account).deployContract({ abi, bytecode, args });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`${name} deployment reverted (${hash})`);
  return { address: receipt.contractAddress.toLowerCase() as `0x${string}`, hash, gasUsed: receipt.gasUsed };
}

/**
 * A contract created with Hedera's own ContractCreate (not an EVM CREATE through the relay): its
 * canonical EVM address is its long-zero address, as for SaucerSwap's routers on testnet (created
 * from files 0.0.1413918 and 0.0.16480, VERIFIED on the public mirror node). The HTS system contract
 * refuses an allowance to the long-zero address of a contract created by CREATE
 * (INVALID_ALLOWANCE_SPENDER_ID, docs/rehearsal.md): the router stand-ins must be created this way.
 */
export async function deployNative(account: LocalAccount, file: string, name: string, args: readonly unknown[] = []): Promise<{ address: `0x${string}`; contractId: string; txId: string }> {
  const { abi, bytecode } = artifact(file, name);
  const full = encodeDeployData({ abi, bytecode, args } as Parameters<typeof encodeDeployData>[0]);
  const client = localClient(account.accountId, account.key);
  try {
    const response = await new ContractCreateFlow().setBytecode(full.slice(2)).setGas(3_000_000).execute(client);
    const receipt = await response.getReceipt(client);
    const contractId = (receipt.contractId as ContractId).toString();
    return { address: toLongZeroAddress(contractId), contractId, txId: dashTx(response.transactionId) };
  } finally {
    client.close();
  }
}

export async function write(account: LocalAccount, address: `0x${string}`, abi: Abi, functionName: string, args: readonly unknown[] = [], gas?: bigint): Promise<{ hash: Hex; gasUsed: bigint }> {
  // the relay estimates on the mirror node's state, a few seconds behind: twice the estimate (only used gas is paid)
  const limit = gas ?? (await publicClient.estimateContractGas({ address, abi, functionName, args, account: account.evmAddress } as Parameters<typeof publicClient.estimateContractGas>[0])) * 2n;
  const hash = await walletOf(account).writeContract({ address, abi, functionName, args, gas: limit } as Parameters<ReturnType<typeof walletOf>["writeContract"]>[0]);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`${functionName} reverted (${hash})`);
  return { hash, gasUsed: receipt.gasUsed };
}

export type LocalToken = { tokenId: string; address: `0x${string}`; decimals: number };
export type LocalStandIns = {
  tokens: { usdc: LocalToken; saucerUsdc: LocalToken; whbar: LocalToken };
  routerV2: { address: `0x${string}`; contractId: string };
  routerV1: { address: `0x${string}`; contractId: string };
  quoterV2: { address: `0x${string}`; contractId: string };
  chainlink: `0x${string}`;
  supra: `0x${string}`;
  identity: `0x${string}`;
  validation: `0x${string}`;
};

async function contractIdOf(mirror: string, address: string): Promise<string> {
  const json = await mirrorGet<{ contract_id: string }>(mirror, `/api/v1/contracts/${address}`);
  return json.contract_id;
}

async function createToken(treasury: LocalAccount, name: string, symbol: string, decimals: number, supply: bigint): Promise<LocalToken & { txId: string }> {
  const client = localClient(treasury.accountId, treasury.key);
  try {
    const response = await new TokenCreateTransaction()
      .setTokenName(name)
      .setTokenSymbol(symbol)
      .setDecimals(decimals)
      .setInitialSupply(Number(supply))
      .setTreasuryAccountId(AccountId.fromString(treasury.accountId))
      .setSupplyType(TokenSupplyType.Infinite)
      .setSupplyKey(treasury.key.publicKey)
      .setAdminKey(treasury.key.publicKey)
      .execute(client);
    const receipt = await response.getReceipt(client);
    const tokenId = (receipt.tokenId as TokenId).toString();
    return { tokenId, address: toLongZeroAddress(tokenId), decimals, txId: dashTx(response.transactionId) };
  } finally {
    client.close();
  }
}

async function sendTokens(from: LocalAccount, tokenId: string, to: string, amount: bigint): Promise<string> {
  const client = localClient(from.accountId, from.key);
  try {
    const response = await new TransferTransaction()
      .addTokenTransfer(TokenId.fromString(tokenId), AccountId.fromString(from.accountId), -Number(amount))
      .addTokenTransfer(TokenId.fromString(tokenId), /^0\.0\.\d+$/.test(to) ? AccountId.fromString(to) : ContractId.fromString(to).toString(), Number(amount))
      .execute(client);
    await response.getReceipt(client);
    return dashTx(response.transactionId);
  } finally {
    client.close();
  }
}

/** The stand-ins (tokens and contracts), recorded in `out/external.json` for the recorder and the profile. */
export async function setupStandIns(accounts: Record<Role, LocalAccount>): Promise<LocalStandIns> {
  const mirror = REHEARSAL_ENV.MIRROR_NODE_URL;
  const { treasury, platform } = accounts;
  const usdc = await createToken(treasury, "USD Coin (local stand-in)", "USDC", 6, 10_000_000_000_000n);
  const saucerUsdc = await createToken(treasury, "SaucerSwap USDC (local stand-in)", "USDC[ss]", 6, 10_000_000_000_000n);
  const whbar = await createToken(treasury, "Wrapped HBAR (local stand-in)", "WHBAR", 8, 10_000_000_000_000_000n);
  record({ flow: "setup", step: "three HTS tokens (Circle USDC, SaucerSwap USDC: 6 decimals; WHBAR: 8)", ok: true, txs: [usdc.txId, saucerUsdc.txId, whbar.txId], readback: `${usdc.tokenId} ${saucerUsdc.tokenId} ${whbar.tokenId}` });

  // Testnet's WHBAR long-zero address (0.0.15058): what the sdk's constant puts in the Smart DCA+ paths.
  const testnetWhbar = toLongZeroAddress("0.0.15058");
  // the routers and the quoter like SaucerSwap's: created by ContractCreate, long-zero canonical address
  const v2n = await deployNative(platform, "RehearsalMocks.sol", "RehearsalRouterV2", [whbar.address, testnetWhbar]);
  const v1n = await deployNative(platform, "RehearsalMocks.sol", "RehearsalRouterV1", [whbar.address, testnetWhbar]);
  const quotern = await deployNative(platform, "RehearsalMocks.sol", "RehearsalQuoterV2");
  const v2 = { address: v2n.address, hash: v2n.txId };
  const v1 = { address: v1n.address, hash: v1n.txId };
  const quoter = { address: quotern.address, hash: quotern.txId };
  const chainlink = await deploy(platform, "RehearsalMocks.sol", "RehearsalChainlinkFeed", [0n]);
  const supra = await deploy(platform, "RehearsalMocks.sol", "RehearsalSupraFeed", [250_000_000_000_000_000n]);
  const identity = await deploy(platform, "RehearsalMocks.sol", "RehearsalErc8004Identity");
  const validation = await deploy(platform, "MockErc8004.sol", "MockErc8004Validation", [identity.address]);
  record({ flow: "setup", step: "stand-in contracts (routers V2/V1, quoter, Chainlink, Supra, ERC-8004 identity and validation)", ok: true, txs: [v2.hash, v1.hash, quoter.hash, chainlink.hash, supra.hash, identity.hash, validation.hash], readback: `V2 ${v2.address} V1 ${v1.address} identity ${identity.address} validation ${validation.address}` });

  // The routers hold the output token and receive the input: association through the HTS system contract.
  const { abi: venueAbi } = artifact("RehearsalMocks.sol", "RehearsalRouterV2");
  for (const router of [v2.address, v1.address]) {
    for (const token of [whbar.address, saucerUsdc.address]) {
      await step("setup", `router ${router} associates ${token} through HTS 0x167`, async () => {
        const r = await write(platform, router, venueAbi, "associate", [token], 1_000_000n);
        return { value: r, txs: [r.hash], gas: r.gasUsed.toString() };
      });
    }
  }
  const v2Id = await contractIdOf(mirror, v2.address);
  const v1Id = await contractIdOf(mirror, v1.address);
  const quoterId = await contractIdOf(mirror, quoter.address);
  for (const [id, label] of [
    [v2Id, "V2 router"],
    [v1Id, "V1 router"],
  ] as const) {
    await step("setup", `1 000 000 WHBAR to the ${label} (${id}), its output stock`, async () => {
      const txId = await sendTokens(treasury, whbar.tokenId, id, 100_000_000_000_000n);
      return { value: txId, txs: [txId] };
    });
  }
  // The funds of the flows (local accounts auto-associate: max_automatic_token_associations = -1).
  for (const [role, token, amount] of [
    ["owner", saucerUsdc, 1_000_000_000n],
    ["owner", usdc, 100_000_000n],
    ["client", usdc, 100_000_000n],
    ["operator", usdc, 10_000_000n],
  ] as const) {
    await step("setup", `${Number(amount) / 1e6} ${token === usdc ? "USDC" : "SaucerSwap USDC"} to ${role} (${accounts[role].accountId})`, async () => {
      const txId = await sendTokens(treasury, token.tokenId, accounts[role].accountId, amount);
      return { value: txId, txs: [txId] };
    });
  }

  const standIns: LocalStandIns = {
    tokens: { usdc: strip(usdc), saucerUsdc: strip(saucerUsdc), whbar: strip(whbar) },
    routerV2: { address: v2.address, contractId: v2Id },
    routerV1: { address: v1.address, contractId: v1Id },
    quoterV2: { address: quoter.address, contractId: quoterId },
    chainlink: chainlink.address,
    supra: supra.address,
    identity: identity.address,
    validation: validation.address,
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(EXTERNAL_FILE, `${JSON.stringify(externalBlock(standIns), null, 2)}\n`);
  writeFileSync(`${OUT_DIR}/stand-ins.json`, `${JSON.stringify(standIns, null, 2)}\n`);
  return standIns;
}

function strip(t: LocalToken & { txId?: string }): LocalToken {
  return { tokenId: t.tokenId, address: t.address, decimals: t.decimals };
}

/** The `external` block of the local deployments file (same shape as testnet's). */
export function externalBlock(s: LocalStandIns) {
  return {
    usdc: s.tokens.usdc,
    saucerUsdc: s.tokens.saucerUsdc,
    erc8004: { identity: s.identity, reputation: s.identity, validation: s.validation },
    saucerswap: { swapRouterV2: s.routerV2, quoterV2: s.quoterV2, routerV1: s.routerV1 },
    oracles: { chainlinkHbarUsd: s.chainlink, supraPush: s.supra },
    // no P-256 verifier locally (route A is not rehearsed): the zero address
    daimoP256Verifier: "0x0000000000000000000000000000000000000000",
  };
}

/** Runs one of our deploy steps (`contracts/script/deploy.sh <what>`) in the guarded local mode. */
function deployScript(what: "platform" | "factory", env: Record<string, string>): string {
  return execFileSync("bash", ["contracts/script/deploy.sh", what], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "", ...REHEARSAL_ENV, DEPLOYMENTS_DIR: OUT_DIR, REHEARSAL_EXTERNAL_FILE: EXTERNAL_FILE, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

export function broadcastGas(script: string): Array<{ contract: string | null; fn: string | null; gasUsed: string; hash: string }> {
  const run = JSON.parse(readFileSync(`${REPO_ROOT}contracts/broadcast/${script}/298/run-latest.json`, "utf8")) as {
    transactions: Array<{ hash: string; contractName?: string | null; function?: string | null; transactionType: string }>;
    receipts: Array<{ transactionHash: string; gasUsed: string }>;
  };
  return run.transactions.map((t) => ({
    contract: t.contractName ?? null,
    fn: t.transactionType === "CREATE" ? "create" : (t.function ?? null),
    gasUsed: BigInt(run.receipts.find((r) => r.transactionHash === t.hash)?.gasUsed ?? "0").toString(),
    hash: t.hash,
  }));
}

export async function deployOurContracts(accounts: Record<Role, LocalAccount>, s: LocalStandIns): Promise<void> {
  await step("deploy", "contracts/script/deploy.sh platform (EnclaveRegistry, SkillRegistry, ReceiptVotes, wired)", async () => {
    const out = deployScript("platform", {
      PLATFORM_PRIVATE_KEY: accounts.platform.keyHex,
      MACHINE_VERIFIER_ADDRESS: accounts.machineVerifier.evmAddress,
      SKILL_VERIFIER_ADDRESS: accounts.skillVerifier.evmAddress,
      REHEARSAL_ERC8004_IDENTITY: s.identity,
      REHEARSAL_ERC8004_VALIDATION: s.validation,
    });
    const gas = broadcastGas("DeployPlatform.s.sol");
    return { value: out, txs: gas.map((g) => g.hash), readback: out.split("\n").filter((l) => /^(EnclaveRegistry|SkillRegistry|ReceiptVotes) /.test(l)).join("; "), gas: gas.map((g) => `${g.contract ?? ""}.${g.fn ?? ""}=${g.gasUsed}`).join(" ") };
  });
  const doc = JSON.parse(readFileSync(LOCAL_DEPLOYMENTS, "utf8")) as { contracts: Record<string, { address: string }> };
  await step("deploy", "contracts/script/deploy.sh factory (AgentVaultFactory, 24.1 KB: initcode over Hedera's 6 KB transaction size)", async () => {
    const out = deployScript("factory", { VAULT_DEPLOYER_PRIVATE_KEY: accounts.spare.keyHex, ENCLAVE_REGISTRY_ADDRESS: doc.contracts["EnclaveRegistry"]!.address });
    const gas = broadcastGas("DeployVaultFactory.s.sol");
    return { value: out, txs: gas.map((g) => g.hash), readback: out.split("\n").filter((l) => /^AgentVaultFactory /.test(l)).join("; "), gas: gas.map((g) => `${g.contract ?? ""}.${g.fn ?? ""}=${g.gasUsed}`).join(" ") };
  });
}

export async function createPlatformTopics(accounts: Record<Role, LocalAccount>): Promise<void> {
  await step("topics", "node ops/scripts/create-topics.ts (machines, skills, verify)", async () => {
    const out = execFileSync(process.execPath, ["ops/scripts/create-topics.ts", "--deployments", LOCAL_DEPLOYMENTS], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        PATH: process.env["PATH"] ?? "",
        ...REHEARSAL_ENV,
        PLATFORM_ACCOUNT_ID: accounts.platform.accountId,
        PLATFORM_PRIVATE_KEY: accounts.platform.keyHex,
        VERIFIER_KEY: accounts.machineVerifier.keyHex,
        VERIFIER_PRIVATE_KEY: accounts.skillVerifier.keyHex,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const doc = JSON.parse(readFileSync(LOCAL_DEPLOYMENTS, "utf8")) as { topics: Record<string, string> };
    return { value: out, readback: JSON.stringify(doc.topics), detail: out.split("\n").filter((l) => /check|created/.test(l)).join(" | ").slice(0, 500) };
  });
}

export async function runSetup(): Promise<void> {
  await requireLocalNetwork();
  // a setup deploys everything anew: the last run's local file (its topics, kept by the recorder and by
  // create-topics, which keeps a topic already there) and its spend record belong to an older network
  rmSync(LOCAL_DEPLOYMENTS, { force: true });
  rmSync(`${OUT_DIR}/spend.json`, { force: true });
  const accounts = await localAccounts(REHEARSAL_ENV.MIRROR_NODE_URL);
  record({ flow: "setup", step: "local network answers chain id 298; prefunded accounts found", ok: true, readback: Object.values(accounts).map((a) => `${a.role}=${a.accountId}`).join(" ") });
  const s = await setupStandIns(accounts);
  const { seedPriceHistory } = await import("./fleet.ts");
  await seedPriceHistory({ accounts, standIns: s });
  await deployOurContracts(accounts, s);
  await createPlatformTopics(accounts);
}
