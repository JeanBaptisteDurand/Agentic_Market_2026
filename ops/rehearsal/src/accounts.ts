/**
 * The local network's prefunded accounts: the public development keys that hedera-local 2.40.2
 * creates at start (its `build/configuration/accountConfiguration.json`, also printed by the tool).
 * They are read at run time from the installed tool, never written into the repository, never
 * printed (only account ids and EVM addresses are). They exist only on the local network.
 */
import { readFileSync } from "node:fs";
import { PrivateKey } from "@hiero-ledger/sdk";
import { z } from "zod";
import { REHEARSAL_DIR } from "./env.ts";
import { hideInResults } from "./results.ts";

/** Where `local-node.sh` installed the tool: `REHEARSAL_HOME` as for that script, else `ops/rehearsal/.local`. */
export const TOOL_ACCOUNT_CONFIG = `${(process.env["REHEARSAL_HOME"] ?? `${REHEARSAL_DIR}.local`).replace(/\/+$/, "")}/tool/node_modules/@hashgraph/hedera-local/build/configuration/accountConfiguration.json`;

const AccountConfigSchema = z.object({
  privateKeysECDSA: z.array(z.string()),
  privateKeysAliasECDSA: z.array(z.string()),
  privateKeysED25519: z.array(z.string()),
});

/** A local account: its id, its EVM address, and its key (kept in this object only). */
export type LocalAccount = { role: string; accountId: string; evmAddress: `0x${string}`; key: PrivateKey; keyHex: `0x${string}` };

/** The roles of the rehearsal, each on its own alias ECDSA account (an EVM alias: usable through the relay). */
export const ROLES = ["platform", "owner", "machineVerifier", "skillVerifier", "creator", "operator", "client", "facilitator", "treasury", "spare"] as const;
export type Role = (typeof ROLES)[number];

export function readToolKeys(path = TOOL_ACCOUNT_CONFIG): z.infer<typeof AccountConfigSchema> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error("the hedera-local tool is not installed: run ops/rehearsal/local-node.sh start first");
  }
  const parsed = AccountConfigSchema.parse(JSON.parse(text));
  hideInResults([...parsed.privateKeysECDSA, ...parsed.privateKeysAliasECDSA, ...parsed.privateKeysED25519]);
  return parsed;
}

/** The alias ECDSA accounts, one per role, with their ids read on the local mirror node. */
export async function localAccounts(mirrorUrl: string, path = TOOL_ACCOUNT_CONFIG): Promise<Record<Role, LocalAccount>> {
  const keys = readToolKeys(path).privateKeysAliasECDSA;
  if (keys.length < ROLES.length) throw new Error(`the tool has ${keys.length} alias ECDSA keys, the rehearsal needs ${ROLES.length}`);
  const out = {} as Record<Role, LocalAccount>;
  for (const [i, role] of ROLES.entries()) {
    const hex = (keys[i] as string).replace(/^0x/, "");
    const key = PrivateKey.fromStringECDSA(hex);
    const evmAddress = `0x${key.publicKey.toEvmAddress().toLowerCase()}` as `0x${string}`;
    const response = await fetch(`${mirrorUrl}/api/v1/accounts/${evmAddress}`);
    if (!response.ok) throw new Error(`the local account of ${role} (${evmAddress}) is not on the mirror node yet`);
    const account = (await response.json()) as { account: string };
    out[role] = { role, accountId: account.account, evmAddress, key, keyHex: `0x${hex}` };
  }
  return out;
}
