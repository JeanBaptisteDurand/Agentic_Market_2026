/**
 * Optional checks against the real testnet: read-only, public endpoints, no key.
 * Skipped unless SDK_LIVE_TESTS=1 (the normal suite runs offline).
 */
import { describe, expect, it } from "vitest";
import { HEDERA_TESTNET_EXTERNAL } from "../src/constants.ts";
import { decodeHcsMessage } from "../src/hcs.ts";
import { PUBLIC_RELAYS, createJsonRpcClient } from "../src/jsonRpc.ts";
import { createMirrorNodeClient } from "../src/mirrorNode.ts";
import { payToReadsFromChain } from "../src/payTo.ts";
import { z } from "zod";

const LIVE = process.env["SDK_LIVE_TESTS"] === "1";

describe.skipIf(!LIVE)("live testnet, read-only (SDK_LIVE_TESTS=1)", { timeout: 30_000 }, () => {
  const mirror = createMirrorNodeClient();
  const rpc = createJsonRpcClient({ relays: PUBLIC_RELAYS });

  it("the public relays answer chain id 296", async () => {
    expect(await rpc.chainId()).toBe(296);
  });

  it("the mirror node reads an account, its balance as exact bigint tinybars", async () => {
    const account = await mirror.getAccount("0.0.98");
    expect(account?.account).toBe("0.0.98");
    expect(typeof account?.balanceTinybars).toBe("bigint");
  });

  it("reads Circle USDC allowances and a token balance without error", async () => {
    const account = "0.0.98";
    await expect(mirror.getTokenAllowances(account, { tokenId: HEDERA_TESTNET_EXTERNAL.usdc.tokenId, maxPages: 1 })).resolves.toBeInstanceOf(Array);
    const balance = await mirror.getTokenBalance(account, HEDERA_TESTNET_EXTERNAL.usdc.tokenId);
    expect(balance === null || typeof balance === "bigint").toBe(true);
  });

  it("reads and joins the newest messages of a busy topic", async () => {
    const latest = (await mirror.getJson("/api/v1/transactions?transactiontype=CONSENSUSSUBMITMESSAGE&limit=1&order=desc")) as {
      transactions: Array<{ entity_id: string; consensus_timestamp: string }>;
    };
    const topic = latest.transactions[0]!.entity_id;
    const [seconds] = latest.transactions[0]!.consensus_timestamp.split(".");
    const result = await mirror.readTopic(topic, { afterTimestamp: `${Number(seconds) - 600}.000000000`, limit: 25, maxPages: 1 });
    expect(result.messages.length + result.incompleteChunks).toBeGreaterThan(0);
    // Whatever the topic holds, decoding never throws.
    for (const m of result.messages) expect(typeof decodeHcsMessage(z.unknown(), m.bytes).ok).toBe("boolean");
  });

  it("reads the newest calls to the SaucerSwap V2 router", async () => {
    const results = await mirror.getContractResults(HEDERA_TESTNET_EXTERNAL.saucerswap.swapRouterV2.contractId, { limit: 2 });
    expect(results.length).toBeGreaterThan(0);
    const one = await mirror.getContractResult(results[0]!.hash);
    expect(one?.hash).toBe(results[0]!.hash);
  });

  it("reads an ERC-8004 agent wallet with getAgentWallet(uint256)", async () => {
    const reads = payToReadsFromChain({
      rpc,
      mirror,
      enclaveRegistry: "0x0000000000000000000000000000000000000000",
      identityRegistry: HEDERA_TESTNET_EXTERNAL.erc8004.identity,
    });
    const wallet = await reads.agentWalletOf(1n);
    expect(wallet === null || /^0x[0-9a-f]{40}$/.test(wallet)).toBe(true);
  });
});
