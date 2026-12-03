/**
 * The two wallets of the workstation (spec S3 § 1 and § 3), and the bridge's local token.
 *
 * - `wallet.json`, the **init wallet**: a secp256k1 (ECDSA) key, capped by I11 (0.20 USDC per
 *   call, 1 USDC per day). It pays the AI and the skills.
 * - `owner.json`, the **owner wallet**: a separate key for the fleet. The `fleet_*` tools sign
 *   with it, never with the init wallet (I11).
 * - `bridge-token`: a random local token that `<name> claude` gives the coding assistant as its
 *   API token, so it never sends the person's own credentials to the bridge.
 *
 * Every file is 0600 in a 0700 folder. **No function here returns a key in an enumerable
 * field, and nothing prints one**: `WalletSecret.privateKey` is non-enumerable, so
 * `JSON.stringify` and `console.log` leave it out.
 */
import { randomBytes } from "node:crypto";
import { EntityIdSchema, IsoDateTimeSchema, LowercaseAddressSchema } from "@am/sdk";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { configPath } from "./config.ts";
import { createExclusive, ensurePrivateDir, readTextIfExists, writeAtomic } from "./secureFile.ts";

export const WALLET_KINDS = ["init", "owner"] as const;
export type WalletKind = (typeof WALLET_KINDS)[number];

const PRIVATE_KEY_RE = /^0x[0-9a-f]{64}$/;

/** The file format of `wallet.json` and `owner.json` (the same for both, `kind` tells them apart). */
export const WalletFileSchema = z.strictObject({
  version: z.literal(1),
  kind: z.enum(WALLET_KINDS),
  /** The EVM address of the key (lowercase): the account's alias on Hedera. */
  address: LowercaseAddressSchema,
  /** The Hedera account (`0.0.x`) once it exists on the network; null before. */
  accountId: EntityIdSchema.nullable(),
  /** secp256k1 private key, 0x + 64 lowercase hex digits. Never printed. */
  privateKey: z.string().regex(PRIVATE_KEY_RE),
  createdAt: IsoDateTimeSchema,
});
type WalletFile = z.infer<typeof WalletFileSchema>;

/** What may be shown: no key. */
export type WalletInfo = {
  kind: WalletKind;
  address: `0x${string}`;
  accountId: string | null;
  createdAt: string;
};

/** A loaded wallet, for signing only. `privateKey` is non-enumerable (never serialized or logged). */
export type WalletSecret = WalletInfo & { readonly privateKey: `0x${string}` };

export class WalletError extends Error {
  override name = "WalletError";
}

function fileOf(kind: WalletKind): "initWallet" | "ownerWallet" {
  return kind === "init" ? "initWallet" : "ownerWallet";
}

export function walletPath(configDir: string, kind: WalletKind): string {
  return configPath(configDir, fileOf(kind));
}

function parseWallet(text: string, kind: WalletKind, path: string): WalletFile {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new WalletError(`${path} is not valid JSON`);
  }
  const parsed = WalletFileSchema.safeParse(json);
  // The message names the field, never its value (it could be the key).
  if (!parsed.success) throw new WalletError(`${path} is not a valid wallet file (field ${parsed.error.issues[0]?.path.join(".") || "?"})`);
  if (parsed.data.kind !== kind) throw new WalletError(`${path} holds a ${parsed.data.kind} wallet, not the ${kind} wallet`);
  if (privateKeyToAccount(parsed.data.privateKey as `0x${string}`).address.toLowerCase() !== parsed.data.address) {
    throw new WalletError(`${path}: the address does not match the key`);
  }
  return parsed.data;
}

function toInfo(file: WalletFile): WalletInfo {
  return { kind: file.kind, address: file.address as `0x${string}`, accountId: file.accountId, createdAt: file.createdAt };
}

function toSecret(file: WalletFile): WalletSecret {
  const secret = toInfo(file) as WalletSecret;
  Object.defineProperty(secret, "privateKey", { value: file.privateKey, enumerable: false, writable: false });
  return secret;
}

/** The wallet's public data, or null when the file does not exist. */
export async function readWalletInfo(configDir: string, kind: WalletKind): Promise<WalletInfo | null> {
  const path = walletPath(configDir, kind);
  const text = await readTextIfExists(path);
  return text === null ? null : toInfo(parseWallet(text, kind, path));
}

/** The wallet with its key (for signing); throws a clear error when it does not exist. */
export async function loadWalletSecret(configDir: string, kind: WalletKind): Promise<WalletSecret> {
  const path = walletPath(configDir, kind);
  const text = await readTextIfExists(path);
  if (text === null) {
    throw new WalletError(kind === "init" ? `no init wallet: run "init" first (${path})` : `no owner wallet (${path}); the init wallet is never used instead`);
  }
  return toSecret(parseWallet(text, kind, path));
}

/**
 * Creates the wallet if it does not exist (a new random key), or keeps the existing one:
 * running `init` twice never replaces a key.
 */
export async function ensureWallet(
  configDir: string,
  kind: WalletKind,
  options: { now?: () => Date; newKey?: () => `0x${string}` } = {},
): Promise<{ wallet: WalletInfo; created: boolean }> {
  await ensurePrivateDir(configDir);
  const path = walletPath(configDir, kind);
  const existing = await readTextIfExists(path);
  if (existing !== null) return { wallet: toInfo(parseWallet(existing, kind, path)), created: false };

  const privateKey = (options.newKey ?? generatePrivateKey)();
  if (!PRIVATE_KEY_RE.test(privateKey)) throw new WalletError("the key generator returned a malformed key");
  const file: WalletFile = {
    version: 1,
    kind,
    address: privateKeyToAccount(privateKey).address.toLowerCase(),
    accountId: null,
    privateKey,
    createdAt: (options.now ?? (() => new Date()))().toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
  const created = await createExclusive(path, `${JSON.stringify(file, null, 2)}\n`);
  if (!created) {
    // Another process created it meanwhile: use that one.
    const text = await readTextIfExists(path);
    if (text === null) throw new WalletError(`${path} disappeared while it was being created`);
    return { wallet: toInfo(parseWallet(text, kind, path)), created: false };
  }
  return { wallet: toInfo(file), created: true };
}

/** Records the wallet's Hedera account id once the network created it (keeps the key and the mode). */
export async function setWalletAccountId(configDir: string, kind: WalletKind, accountId: string): Promise<WalletInfo> {
  EntityIdSchema.parse(accountId);
  const path = walletPath(configDir, kind);
  const text = await readTextIfExists(path);
  if (text === null) throw new WalletError(`no ${kind} wallet at ${path}`);
  const file = parseWallet(text, kind, path);
  if (file.accountId === accountId) return toInfo(file);
  const next: WalletFile = { ...file, accountId };
  await writeAtomic(path, `${JSON.stringify(next, null, 2)}\n`);
  return toInfo(next);
}

/**
 * Replaces the owner wallet with an existing account's key (the demo's owner account),
 * read from a file or standard input by the caller: never from the command line.
 */
export async function importOwnerWallet(configDir: string, privateKeyText: string, accountId: string | null, now: () => Date = () => new Date()): Promise<WalletInfo> {
  const key = privateKeyText.trim().toLowerCase().replace(/^(?!0x)/, "0x");
  if (!PRIVATE_KEY_RE.test(key)) throw new WalletError("expected a secp256k1 (ECDSA) private key: 64 hex digits, with or without 0x");
  if (accountId !== null) EntityIdSchema.parse(accountId);
  await ensurePrivateDir(configDir);
  const file: WalletFile = {
    version: 1,
    kind: "owner",
    address: privateKeyToAccount(key as `0x${string}`).address.toLowerCase(),
    accountId,
    privateKey: key,
    createdAt: now().toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
  await writeAtomic(walletPath(configDir, "owner"), `${JSON.stringify(file, null, 2)}\n`);
  return toInfo(file);
}

/** The local token of the bridge (created once, 0600). */
export async function ensureBridgeToken(configDir: string): Promise<{ created: boolean }> {
  const path = configPath(configDir, "bridgeToken");
  const created = await createExclusive(path, `${randomBytes(32).toString("hex")}\n`);
  return { created };
}

export async function readBridgeToken(configDir: string): Promise<string | null> {
  const text = await readTextIfExists(configPath(configDir, "bridgeToken"));
  if (text === null) return null;
  const token = text.trim();
  return /^[0-9a-f]{64}$/.test(token) ? token : null;
}
