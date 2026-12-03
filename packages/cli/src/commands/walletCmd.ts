/**
 * `<name> wallet` (addresses, accounts, balances and caps; never a key), `wallet import-owner`
 * (the owner account's key, read from standard input, never from the command line), and
 * `wallet caps` (raise or lower the I11 caps explicitly, in config.json).
 */
import { BRAND, HEDERA_TESTNET_EXTERNAL, UsdcDecimalSchema, formatHbar, formatUsdc, parseUsdc } from "@am/sdk";
import { configPath, readSettings, type ResolvedConfig } from "../config.ts";
import { writeAtomic } from "../secureFile.ts";
import { createFileSpendGuard, describeCaps } from "../spend.ts";
import { importOwnerWallet, readWalletInfo } from "../wallets.ts";
import type { AccountSnapshot } from "../mcp/walletTools.ts";

export async function showWallets(config: ResolvedConfig, deps: { accountInfo: (idOrAddress: string) => Promise<AccountSnapshot | null>; log: (line: string) => void }): Promise<number> {
  const guard = createFileSpendGuard({ path: configPath(config.configDir, "spend"), caps: config.caps });
  let found = false;
  for (const kind of ["init", "owner"] as const) {
    const wallet = await readWalletInfo(config.configDir, kind);
    if (wallet === null) {
      deps.log(`${kind === "init" ? "Init" : "Owner"} wallet: none`);
      continue;
    }
    found = true;
    const snapshot = await deps.accountInfo(wallet.accountId ?? wallet.address).catch(() => null);
    const usdc = snapshot?.tokens.find((t) => t.tokenId === HEDERA_TESTNET_EXTERNAL.usdc.tokenId);
    const saucer = snapshot?.tokens.find((t) => t.tokenId === HEDERA_TESTNET_EXTERNAL.saucerUsdc.tokenId);
    deps.log(`${kind === "init" ? "Init wallet " : "Owner wallet"} ${wallet.address} · account ${wallet.accountId ?? snapshot?.account ?? "not created yet"}`);
    if (snapshot) {
      deps.log(
        `  ${formatHbar(snapshot.balanceTinybars)} HBAR · ${usdc ? formatUsdc(usdc.balance, { minFractionDigits: 2 }) : "0.00"} USDC${kind === "owner" && saucer ? ` · ${formatUsdc(saucer.balance, { minFractionDigits: 2 })} SaucerSwap USDC` : ""}`,
      );
    }
    if (kind === "init") deps.log(`  ${describeCaps(await guard.spentToday(), config.caps)}`);
  }
  if (!found) deps.log(`No wallet yet: run "${BRAND.name} init".`);
  deps.log("Keys stay in the config folder (0600) and are never printed.");
  return found ? 0 : 1;
}

export async function importOwner(config: ResolvedConfig, keyText: string, accountId: string | null, keyType: "ecdsa" | "ed25519", log: (line: string) => void): Promise<number> {
  const owner = await importOwnerWallet(config.configDir, keyText, accountId, { keyType });
  log(`Owner wallet imported: ${owner.address}${owner.accountId ? ` · account ${owner.accountId}` : ""}. The init wallet is unchanged.`);
  return 0;
}

export async function setCaps(config: ResolvedConfig, caps: { perCall?: string; daily?: string }, log: (line: string) => void): Promise<number> {
  for (const value of [caps.perCall, caps.daily]) {
    if (value !== undefined && (!UsdcDecimalSchema.safeParse(value).success || parseUsdc(value) <= 0n)) {
      log(`Not a USDC amount: ${value}`);
      return 1;
    }
  }
  const settings = (await readSettings(config.configDir)) ?? { version: 1 as const };
  const perCall = caps.perCall ?? formatUsdc(config.caps.perCall, { minFractionDigits: 2 });
  const daily = caps.daily ?? formatUsdc(config.caps.daily);
  if (parseUsdc(perCall) > parseUsdc(daily)) {
    log("The per-call cap cannot be above the daily cap.");
    return 1;
  }
  await writeAtomic(configPath(config.configDir, "settings"), `${JSON.stringify({ ...settings, caps: { perCall, daily } }, null, 2)}\n`, 0o600);
  log(`Caps of the init wallet: ${perCall} USDC per call, ${daily} USDC per day.`);
  return 0;
}
