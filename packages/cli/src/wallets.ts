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
 * The file format is the one the fleet tools read (`{ version, accountId, keyType, privateKey }`),
 * plus `kind`, `address` and `createdAt`. A new key is always ECDSA; an imported owner account
 * may be ED25519 (then its `accountId` is required, and its address is the long-zero one).
 *
 * Every file is 0600 in a 0700 folder. **No function here returns a key in an enumerable
 * field, and nothing prints one**: `WalletSecret.privateKey` is non-enumerable, so
 * `JSON.stringify` and `console.log` leave it out.
 */
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { BRAND, EntityIdSchema, IsoDateTimeSchema, LowercaseAddressSchema, toLongZeroAddress } from "@am/sdk";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { configPath } from "./config.ts";
import { createExclusive, ensurePrivateDir, isNotFound, readTextIfExists, writeAtomic } from "./secureFile.ts";

export const WALLET_KINDS = ["init", "owner"] as const;
export type WalletKind = (typeof WALLET_KINDS)[number];
export type KeyType = "ecdsa" | "ed25519";

/** Hedera's DER prefixes of a private key (followed by the 32-byte key). */
const ECDSA_DER_PREFIX = "3030020100300706052b8104000a04220420";
const ED25519_DER_PREFIX = "302e020100300506032b657004220420";

/** The file format of `wallet.json` and `owner.json`. Unknown fields are kept out, never echoed. */
export const WalletFileSchema = z.object({
  version: z.literal(1),
  kind: z.enum(WALLET_KINDS).optional(),
  /** Absent means ECDSA. */
  keyType: z.enum(["ecdsa", "ed25519"]).optional(),
  /** The EVM address of an ECDSA key (lowercase): the account's alias on Hedera. */
  address: LowercaseAddressSchema.optional(),
  /** The Hedera account (`0.0.x`) once it exists on the network; null before. */
  accountId: EntityIdSchema.nullable().optional(),
  /** ECDSA: 0x + 64 hex digits (or DER); ED25519: 64 hex digits or DER. Never printed. */
  privateKey: z.string().min(32).max(400),
  createdAt: IsoDateTimeSchema.optional(),
});
type WalletFile = z.infer<typeof WalletFileSchema>;

/** What may be shown: no key. */
export type WalletInfo = {
  kind: WalletKind;
  keyType: KeyType;
  address: `0x${string}`;
  accountId: string | null;
  createdAt: string | null;
};

/** A loaded wallet, for signing only. `privateKey` is non-enumerable (never serialized or logged). */
export type WalletSecret = WalletInfo & { readonly privateKey: string };
/** The init wallet: always ECDSA, its key as 0x + 64 hex digits. */
export type EcdsaWalletSecret = WalletInfo & { readonly privateKey: `0x${string}` };

export class WalletError extends Error {
  override name = "WalletError";
}

function fileOf(kind: WalletKind): "initWallet" | "ownerWallet" {
  return kind === "init" ? "initWallet" : "ownerWallet";
}

export function walletPath(configDir: string, kind: WalletKind): string {
  return configPath(configDir, fileOf(kind));
}

/** 0x + 64 lowercase hex digits from a raw hex or Hedera DER ECDSA key; null otherwise. */
export function normalizeEcdsaKey(text: string): `0x${string}` | null {
  const hex = text.trim().toLowerCase().replace(/^0x/, "");
  if (/^[0-9a-f]{64}$/.test(hex)) return `0x${hex}`;
  if (hex.startsWith(ECDSA_DER_PREFIX) && /^[0-9a-f]{64}$/.test(hex.slice(ECDSA_DER_PREFIX.length))) return `0x${hex.slice(ECDSA_DER_PREFIX.length)}`;
  return null;
}

function isEd25519Key(text: string): boolean {
  const hex = text.trim().toLowerCase().replace(/^0x/, "");
  return /^[0-9a-f]{64}$/.test(hex) || (hex.startsWith(ED25519_DER_PREFIX) && /^[0-9a-f]{64}$/.test(hex.slice(ED25519_DER_PREFIX.length)));
}

type Parsed = { info: WalletInfo; privateKey: string; file: WalletFile };

function parseWallet(text: string, kind: WalletKind, path: string): Parsed {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new WalletError(`${path} is not valid JSON`);
  }
  const parsed = WalletFileSchema.safeParse(json);
  // The message names the field, never its value (it could be the key).
  if (!parsed.success) throw new WalletError(`${path} is not a valid wallet file (field ${parsed.error.issues[0]?.path.join(".") || "?"})`);
  const file = parsed.data;
  if (file.kind !== undefined && file.kind !== kind) throw new WalletError(`${path} holds a ${file.kind} wallet, not the ${kind} wallet`);
  const keyType: KeyType = file.keyType ?? "ecdsa";
  if (kind === "init" && keyType !== "ecdsa") throw new WalletError(`${path}: the init wallet must be an ECDSA (secp256k1) key`);
  let address: `0x${string}`;
  let privateKey: string;
  if (keyType === "ecdsa") {
    const key = normalizeEcdsaKey(file.privateKey);
    if (key === null) throw new WalletError(`${path}: the key is not a secp256k1 private key`);
    address = privateKeyToAccount(key).address.toLowerCase() as `0x${string}`;
    if (file.address !== undefined && file.address !== address) throw new WalletError(`${path}: the address does not match the key`);
    privateKey = key;
  } else {
    if (!isEd25519Key(file.privateKey)) throw new WalletError(`${path}: the key is not an ED25519 private key`);
    if (!file.accountId) throw new WalletError(`${path}: an ED25519 wallet needs its accountId`);
    address = toLongZeroAddress(file.accountId);
    privateKey = file.privateKey.trim();
  }
  return { info: { kind, keyType, address, accountId: file.accountId ?? null, createdAt: file.createdAt ?? null }, privateKey, file };
}

function toSecret(parsed: Parsed): WalletSecret {
  const secret = { ...parsed.info } as WalletSecret;
  Object.defineProperty(secret, "privateKey", { value: parsed.privateKey, enumerable: false, writable: false });
  return secret;
}

const isoNow = (now: () => Date) => now().toISOString().replace(/\.\d{3}Z$/, "Z");

/** The wallet's public data, or null when the file does not exist. */
export async function readWalletInfo(configDir: string, kind: WalletKind): Promise<WalletInfo | null> {
  const path = walletPath(configDir, kind);
  const text = await readTextIfExists(path);
  return text === null ? null : parseWallet(text, kind, path).info;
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

/** The init wallet, whose key is always ECDSA in 0x hex form. */
export async function loadInitWallet(configDir: string): Promise<EcdsaWalletSecret> {
  return (await loadWalletSecret(configDir, "init")) as EcdsaWalletSecret;
}

function fileText(info: { kind: WalletKind; keyType: KeyType; address: string; accountId: string | null; createdAt: string | null }, privateKey: string): string {
  const file = { version: 1, kind: info.kind, keyType: info.keyType, address: info.address, accountId: info.accountId, privateKey, ...(info.createdAt ? { createdAt: info.createdAt } : {}) };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * Creates the wallet if it does not exist (a new random ECDSA key), or keeps the existing one:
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
  if (existing !== null) return { wallet: parseWallet(existing, kind, path).info, created: false };

  const privateKey = normalizeEcdsaKey((options.newKey ?? generatePrivateKey)());
  if (privateKey === null) throw new WalletError("the key generator returned a malformed key");
  const info: WalletInfo = {
    kind,
    keyType: "ecdsa",
    address: privateKeyToAccount(privateKey).address.toLowerCase() as `0x${string}`,
    accountId: null,
    createdAt: isoNow(options.now ?? (() => new Date())),
  };
  const created = await createExclusive(path, fileText(info, privateKey));
  if (!created) {
    // Another process created it meanwhile: use that one.
    const text = await readTextIfExists(path);
    if (text === null) throw new WalletError(`${path} disappeared while it was being created`);
    return { wallet: parseWallet(text, kind, path).info, created: false };
  }
  return { wallet: info, created: true };
}

/** Records the wallet's Hedera account id once the network created it (keeps the key and the mode). */
export async function setWalletAccountId(configDir: string, kind: WalletKind, accountId: string): Promise<WalletInfo> {
  EntityIdSchema.parse(accountId);
  const path = walletPath(configDir, kind);
  const text = await readTextIfExists(path);
  if (text === null) throw new WalletError(`no ${kind} wallet at ${path}`);
  const parsed = parseWallet(text, kind, path);
  if (parsed.info.accountId === accountId) return parsed.info;
  const info: WalletInfo = { ...parsed.info, accountId };
  await writeAtomic(path, fileText(info, parsed.privateKey));
  return info;
}

/**
 * Replaces the owner wallet with an existing account's key (the demo's owner account),
 * read from a file or standard input by the caller: never from the command line.
 * ECDSA keys may come as hex or DER; an ED25519 key needs the account id.
 */
export async function importOwnerWallet(
  configDir: string,
  privateKeyText: string,
  accountId: string | null,
  options: { keyType?: KeyType; now?: () => Date } = {},
): Promise<WalletInfo> {
  const keyType = options.keyType ?? "ecdsa";
  if (accountId !== null) EntityIdSchema.parse(accountId);
  let info: WalletInfo;
  let privateKey: string;
  if (keyType === "ecdsa") {
    const key = normalizeEcdsaKey(privateKeyText);
    if (key === null) throw new WalletError("expected a secp256k1 (ECDSA) private key: 64 hex digits, with or without 0x, or Hedera's DER form");
    privateKey = key;
    info = { kind: "owner", keyType, address: privateKeyToAccount(key).address.toLowerCase() as `0x${string}`, accountId, createdAt: isoNow(options.now ?? (() => new Date())) };
  } else {
    if (!isEd25519Key(privateKeyText)) throw new WalletError("expected an ED25519 private key: 64 hex digits or Hedera's DER form");
    if (accountId === null) throw new WalletError("an ED25519 owner key needs its account id (--account 0.0.x)");
    privateKey = privateKeyText.trim();
    info = { kind: "owner", keyType, address: toLongZeroAddress(accountId), accountId, createdAt: isoNow(options.now ?? (() => new Date())) };
  }
  await ensurePrivateDir(configDir);
  await writeAtomic(walletPath(configDir, "owner"), fileText(info, privateKey));
  return info;
}

/** The local token of the bridge (created once, 0600). */
export async function ensureBridgeToken(configDir: string): Promise<{ created: boolean }> {
  const path = configPath(configDir, "bridgeToken");
  const created = await createExclusive(path, `${randomBytes(32).toString("hex")}\n`);
  return { created };
}

/**
 * The `bridge-token` file cannot be trusted as it is (security review 2, goal 5, "What remains": its
 * mode was set at creation only): a link, a file others can read, or one of another account. The
 * message says why and how to fix it; nothing of the file is printed.
 */
export class BridgeTokenFileError extends Error {
  override name = "BridgeTokenFileError";
}

/**
 * The bridge's local token, or null when there is none yet (or it is not a token). Read only from a
 * plain file of this account that no one else can read (0600, as `ensureBridgeToken` creates it),
 * opened without following a link: the bridge (`up`), the launcher (`claude`), `leaks` and the
 * measurement runner all read it here, so each refuses such a file with `BridgeTokenFileError`. A
 * file others could read is refused rather than repaired: its token may already be known to them.
 */
export async function readBridgeToken(configDir: string): Promise<string | null> {
  const path = configPath(configDir, "bridgeToken");
  const fresh = `delete it, then run "${BRAND.name} init" (or "${BRAND.name} up") to make a new token`;
  let handle;
  try {
    // no link followed (O_NOFOLLOW), and never blocked by a FIFO planted there (O_NONBLOCK)
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if (isNotFound(error)) return null;
    const code = (error as { code?: unknown }).code;
    if (code === "ELOOP" || code === "EMLINK") throw new BridgeTokenFileError(`${path} is a symbolic link: the local token is read only from a plain file in the config folder; ${fresh}`);
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new BridgeTokenFileError(`${path} is not a plain file; ${fresh}`);
    if (process.platform !== "win32") {
      const uid = process.getuid?.();
      if (uid !== undefined && info.uid !== uid) throw new BridgeTokenFileError(`${path} belongs to another account (uid ${info.uid}): it is not used; ${fresh}`);
      const mode = info.mode & 0o777;
      if ((mode & 0o077) !== 0) {
        throw new BridgeTokenFileError(
          `${path} can be read or changed by other accounts on this computer (mode ${mode.toString(8).padStart(4, "0")}): its token may be known to them, so it is not used. ` +
            `${fresh[0]!.toUpperCase()}${fresh.slice(1)}. If you are sure no one else could read it: chmod 600 ${path}`,
        );
      }
    }
    if (info.size > 1024) return null;
    const token = (await handle.readFile("utf8")).trim();
    return /^[0-9a-f]{64}$/.test(token) ? token : null;
  } finally {
    await handle.close();
  }
}
