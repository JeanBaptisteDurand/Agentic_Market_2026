/**
 * `wallet_status`, `proofs` and `store_publish` (spec S3 § 3).
 * Public data only: addresses, accounts, balances, caps, receipts' amounts; never a key.
 */
import {
  HEDERA_TESTNET_EXTERNAL,
  formatHbar,
  formatUsdc,
  hashscanAccountUrl,
  hashscanContractUrl,
  isLongZeroAddress,
  type SignedReceipt,
} from "@am/sdk";
import type { ChainReads } from "../chain.ts";
import type { ResolvedConfig } from "../config.ts";
import type { ReceiptStore } from "../ledger.ts";
import { MachineRefusedError, checkModelAttestation, verifyMachine } from "../machine.ts";
import { describeCaps, type FileSpendGuard } from "../spend.ts";
import { readWalletInfo, type WalletInfo } from "../wallets.ts";
import { failure, type ToolResult } from "./skills.ts";

export type AccountSnapshot = { account: string; balanceTinybars: bigint; tokens: Array<{ tokenId: string; balance: bigint }> };

export type WalletToolDeps = {
  config: ResolvedConfig;
  reads: ChainReads;
  fetch: typeof globalThis.fetch;
  guard: FileSpendGuard;
  receipts: ReceiptStore;
  /** Mirror node: an account by `0.0.x` or EVM address; null when it does not exist (yet). */
  accountInfo: (idOrAddress: string) => Promise<AccountSnapshot | null>;
  now?: () => number;
};

const tokenBalance = (snapshot: AccountSnapshot | null, tokenId: string): string | null => {
  const t = snapshot?.tokens.find((x) => x.tokenId === tokenId);
  return t === undefined ? null : formatUsdc(t.balance, { minFractionDigits: 2 });
};

async function describeWallet(deps: WalletToolDeps, wallet: WalletInfo | null) {
  if (wallet === null) return null;
  const snapshot = await deps.accountInfo(wallet.accountId ?? wallet.address).catch(() => null);
  const account = wallet.accountId ?? snapshot?.account ?? null;
  return {
    address: wallet.address,
    account,
    link: account ? hashscanAccountUrl(account) : null,
    hbar: snapshot ? formatHbar(snapshot.balanceTinybars) : null,
    usdc: tokenBalance(snapshot, HEDERA_TESTNET_EXTERNAL.usdc.tokenId),
    saucerUsdc: tokenBalance(snapshot, HEDERA_TESTNET_EXTERNAL.saucerUsdc.tokenId),
    balancesRead: snapshot !== null,
  };
}

const receiptLine = (r: SignedReceipt) => ({
  role: r.receipt.role,
  amount: formatUsdc(BigInt(r.receipt.amount)),
  payment: r.receipt.payment,
  at: new Date(r.receipt.timestamp * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
  machine: r.signer,
});

export async function walletStatus(deps: WalletToolDeps): Promise<ToolResult> {
  const init = await describeWallet(deps, await readWalletInfo(deps.config.configDir, "init"));
  const owner = await describeWallet(deps, await readWalletInfo(deps.config.configDir, "owner"));
  if (init === null && owner === null) return failure("no-wallet", 'no wallet yet: run "init"');
  const spent = await deps.guard.spentToday();
  const receipts = (await deps.receipts.all()).slice(-5).reverse().map(receiptLine);
  return {
    ok: true,
    init: init && {
      ...init,
      caps: { perCall: formatUsdc(deps.guard.caps.perCall, { minFractionDigits: 2 }), daily: formatUsdc(deps.guard.caps.daily) },
      spentToday: formatUsdc(spent, { minFractionDigits: 2 }),
      summary: describeCaps(spent, deps.guard.caps),
    },
    owner,
    lastReceipts: receipts,
    note: "The init wallet pays the AI and the skills under its caps; the owner wallet signs the fleet's orders. Keys never leave the config folder.",
  };
}

export async function proofs(deps: WalletToolDeps): Promise<ToolResult> {
  const now = (deps.now ?? Date.now)();
  let gateway: Record<string, unknown>;
  try {
    const machine = await verifyMachine({ baseUrl: deps.config.gatewayUrl, role: "inference", knownKey: deps.config.gatewayKey, reads: deps.reads, fetch: deps.fetch, now: () => now });
    const gpu = await checkModelAttestation(deps.fetch, deps.config.gatewayUrl, machine, now);
    const snapshot = await deps.accountInfo(machine.address).catch(() => null);
    gateway = {
      admitted: true,
      key: machine.address,
      account: snapshot?.account ?? null,
      link: snapshot ? hashscanAccountUrl(snapshot.account) : null,
      admissionExpiresAt: new Date(machine.expiresAt * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
      erc8004AgentId: machine.agentId,
      gpuLink: gpu.ok ? { verified: true, provider: gpu.provider, model: gpu.model, expiresAt: gpu.expiresAt } : { verified: false, reason: gpu.reason },
    };
  } catch (error) {
    gateway = { admitted: false, reason: error instanceof MachineRefusedError ? `${error.code}: ${error.message}` : "the gateway could not be checked" };
  }

  const byMachine = new Map<string, string>();
  for (const r of await deps.receipts.all()) byMachine.set(r.signer, r.receipt.role);
  const machinesUsed = [];
  for (const [key, role] of byMachine) {
    let admittedNow: boolean | null = null;
    try {
      admittedNow = await deps.reads.isAdmitted(key, role);
    } catch {
      admittedNow = null;
    }
    const snapshot = await deps.accountInfo(key).catch(() => null);
    machinesUsed.push({ role, key, admittedNow, account: snapshot?.account ?? null, link: snapshot ? hashscanAccountUrl(snapshot.account) : null });
  }
  const registry = deps.config.contracts.enclaveRegistry;
  return {
    ok: true,
    gateway,
    machinesUsed,
    enclaveRegistry: registry && isLongZeroAddress(registry) ? hashscanContractUrl(registry) : registry,
    note: "Each machine is checked on Hedera (EnclaveRegistry) before it gets a byte; the gateway also proves the GPU behind it.",
  };
}

export async function storePublish(_input: { folder: string }): Promise<ToolResult> {
  return failure(
    "not-supported",
    "publishing is not wired yet: the verifier service (spec S5 § 8) that builds the image from the source is not deployed. Nothing was sent or signed.",
  );
}
