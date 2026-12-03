import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inspect } from "node:util";
import { BRAND, INIT_WALLET_CAPS, parseUsdc } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { ENV_PREFIX, resolveConfig, resolveConfigDir } from "../src/config.ts";
import { modeOf } from "../src/secureFile.ts";
import {
  ensureBridgeToken,
  ensureWallet,
  importOwnerWallet,
  loadWalletSecret,
  readBridgeToken,
  readWalletInfo,
  setWalletAccountId,
  walletPath,
} from "../src/wallets.ts";
import { tempDir, testSecret } from "./helpers.ts";

describe("config folder", () => {
  it("is ~/.config/<brand> by default and moves with the env override", async () => {
    const home = await tempDir();
    expect(resolveConfigDir({}, home)).toBe(join(home, ".config", BRAND.name));
    expect(resolveConfigDir({ [`${ENV_PREFIX}_CONFIG_DIR`]: "/x/y" }, home)).toBe("/x/y");
  });

  it("resolves public relays, the I11 caps and the testnet mirror node by default", async () => {
    const home = await tempDir();
    const config = await resolveConfig({ env: { HOME: home }, home });
    expect(config.jsonRpcUrls).toEqual(["https://testnet.hashio.io/api", "https://296.rpc.thirdweb.com"]);
    expect(config.caps).toEqual(INIT_WALLET_CAPS);
    expect(config.mirrorNodeUrl).toBe("https://testnet.mirrornode.hedera.com");
    expect(config.skillsDir).toBe(join(home, ".claude", "skills"));
  });

  it("reads config.json and lets the environment win", async () => {
    const home = await tempDir();
    const dir = join(home, ".config", BRAND.name);
    await ensureWallet(dir, "init"); // creates the folder
    await writeFile(
      join(dir, "config.json"),
      JSON.stringify({ version: 1, bridgePort: 9000, caps: { perCall: "0.50", daily: "2" }, gatewayUrl: "https://gw.example" }),
    );
    const config = await resolveConfig({ env: { HOME: home, [`${ENV_PREFIX}_BRIDGE_PORT`]: "9100" }, home });
    expect(config.bridgePort).toBe(9100);
    expect(config.caps).toEqual({ perCall: parseUsdc("0.50"), daily: parseUsdc("2") });
    expect(config.gatewayUrl).toBe("https://gw.example");
  });
});

describe("wallets", () => {
  it("creates the init wallet once, 0600 in a 0700 folder, and keeps it on a second run", async () => {
    const dir = join(await tempDir(), "cfg");
    const first = await ensureWallet(dir, "init");
    expect(first.created).toBe(true);
    expect(first.wallet.address).toMatch(/^0x[0-9a-f]{40}$/);
    expect(await modeOf(walletPath(dir, "init"))).toBe(0o600);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);

    const before = await readFile(walletPath(dir, "init"), "utf8");
    const second = await ensureWallet(dir, "init");
    expect(second.created).toBe(false);
    expect(second.wallet.address).toBe(first.wallet.address);
    expect(await readFile(walletPath(dir, "init"), "utf8")).toBe(before);
  });

  it("keeps the owner wallet separate from the init wallet (I11)", async () => {
    const dir = await tempDir();
    const init = await ensureWallet(dir, "init");
    const owner = await ensureWallet(dir, "owner");
    expect(owner.wallet.address).not.toBe(init.wallet.address);
    expect(walletPath(dir, "owner")).not.toBe(walletPath(dir, "init"));
    await expect(loadWalletSecret(dir, "owner")).resolves.toMatchObject({ kind: "owner" });
  });

  it("never exposes the key in public data, JSON or inspection", async () => {
    const dir = await tempDir();
    await ensureWallet(dir, "init", { newKey: () => testSecret("wallet-a") });
    const info = await readWalletInfo(dir, "init");
    expect(JSON.stringify(info)).not.toContain(testSecret("wallet-a").slice(2));
    const secret = await loadWalletSecret(dir, "init");
    expect(secret.privateKey).toBe(testSecret("wallet-a"));
    expect(JSON.stringify(secret)).not.toContain(testSecret("wallet-a").slice(2));
    expect(inspect(secret)).not.toContain(testSecret("wallet-a").slice(2));
    expect(Object.keys(secret)).not.toContain("privateKey");
  });

  it("records the account id without changing the key or the mode", async () => {
    const dir = await tempDir();
    await ensureWallet(dir, "init", { newKey: () => testSecret("wallet-b") });
    await setWalletAccountId(dir, "init", "0.0.7019200");
    expect((await readWalletInfo(dir, "init"))?.accountId).toBe("0.0.7019200");
    expect((await loadWalletSecret(dir, "init")).privateKey).toBe(testSecret("wallet-b"));
    expect(await modeOf(walletPath(dir, "init"))).toBe(0o600);
  });

  it("refuses a wallet whose address does not match its key, without printing the key", async () => {
    const dir = await tempDir();
    await ensureWallet(dir, "init", { newKey: () => testSecret("wallet-c") });
    const text = JSON.parse(await readFile(walletPath(dir, "init"), "utf8"));
    text.address = "0x0000000000000000000000000000000000000001";
    await writeFile(walletPath(dir, "init"), JSON.stringify(text));
    const error = await loadWalletSecret(dir, "init").catch((e: Error) => e);
    expect(String(error)).toMatch(/does not match/);
    expect(String(error)).not.toContain(testSecret("wallet-c").slice(2));
  });

  it("imports an owner key from text, never touching the init wallet", async () => {
    const dir = await tempDir();
    const init = await ensureWallet(dir, "init");
    const owner = await importOwnerWallet(dir, `${testSecret("owner").slice(2)}\n`, "0.0.7019100");
    expect(owner.accountId).toBe("0.0.7019100");
    expect((await readWalletInfo(dir, "init"))?.address).toBe(init.wallet.address);
    expect(await modeOf(walletPath(dir, "owner"))).toBe(0o600);
    await expect(importOwnerWallet(dir, "not a key", null)).rejects.toThrow(/secp256k1/);
  });

  it("writes the fields the fleet tools read (version, accountId, keyType, privateKey)", async () => {
    const dir = await tempDir();
    await ensureWallet(dir, "owner", { newKey: () => testSecret("owner-format") });
    await setWalletAccountId(dir, "owner", "0.0.7019100");
    const file = JSON.parse(await readFile(walletPath(dir, "owner"), "utf8"));
    expect(file).toMatchObject({ version: 1, accountId: "0.0.7019100", keyType: "ecdsa", privateKey: testSecret("owner-format") });
  });

  it("reads an owner file written in the fleet tools' format, ECDSA (hex or DER) or ED25519", async () => {
    const dir = await tempDir();
    const hex = testSecret("hand-written").slice(2);
    await writeFile(walletPath(dir, "owner"), JSON.stringify({ version: 1, accountId: "0.0.7019100", keyType: "ecdsa", privateKey: `3030020100300706052b8104000a04220420${hex}` }), { mode: 0o600 });
    const ecdsa = await loadWalletSecret(dir, "owner");
    expect(ecdsa.privateKey).toBe(`0x${hex}`);
    expect(ecdsa.accountId).toBe("0.0.7019100");

    await writeFile(walletPath(dir, "owner"), JSON.stringify({ version: 1, accountId: "0.0.7019100", keyType: "ed25519", privateKey: hex }), { mode: 0o600 });
    expect(await readWalletInfo(dir, "owner")).toMatchObject({ keyType: "ed25519", address: "0x00000000000000000000000000000000006b1a5c", accountId: "0.0.7019100" });
    await expect(importOwnerWallet(dir, hex, null, { keyType: "ed25519" })).rejects.toThrow(/account id/);
    expect((await importOwnerWallet(dir, hex, "0.0.7019101", { keyType: "ed25519" })).keyType).toBe("ed25519");
  });

  it("refuses an ED25519 init wallet: the init wallet pays from an EVM alias", async () => {
    const dir = await tempDir();
    await writeFile(walletPath(dir, "init"), JSON.stringify({ version: 1, accountId: "0.0.7019200", keyType: "ed25519", privateKey: testSecret("x").slice(2) }));
    await expect(loadWalletSecret(dir, "init")).rejects.toThrow(/ECDSA/);
  });

  it("creates the bridge token once, 0600", async () => {
    const dir = await tempDir();
    expect((await ensureBridgeToken(dir)).created).toBe(true);
    const token = await readBridgeToken(dir);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect((await ensureBridgeToken(dir)).created).toBe(false);
    expect(await readBridgeToken(dir)).toBe(token);
    expect(await modeOf(join(dir, "bridge-token"))).toBe(0o600);
  });
});
