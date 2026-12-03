/**
 * The readers parse responses exactly as the public mirror node gave them (recorded on 2026-12-03).
 */
import { describe, expect, it } from "vitest";
import { createMirrorNodeClient } from "@am/sdk";
import { createdTopics, fetchAccount, fetchContractId, fetchToken } from "../src/chain.ts";
import account from "./fixtures/recorded/account.json" with { type: "json" };
import contract from "./fixtures/recorded/contract.json" with { type: "json" };
import logs from "./fixtures/recorded/contract-logs.json" with { type: "json" };
import messages from "./fixtures/recorded/topic-messages.json" with { type: "json" };
import token from "./fixtures/recorded/token.json" with { type: "json" };
import transactions from "./fixtures/recorded/transactions-consensuscreatetopic.json" with { type: "json" };

/** A mirror node that answers one recorded body for every path. */
function replay(body: unknown) {
  const seen: string[] = [];
  const mirror = createMirrorNodeClient({
    baseUrl: "https://mirror.test",
    fetch: async (url: string) => {
      seen.push(url);
      return new Response(JSON.stringify(body), { status: 200 });
    },
  });
  return { mirror, seen };
}

describe("recorded mirror-node responses", () => {
  it("reads an account", async () => {
    const { mirror } = replay(account);
    const info = await fetchAccount(mirror, "0.0.11699063");
    expect(info).toEqual({
      account: "0.0.11699063",
      evmAddress: "0x1111111111111111111111111111111111111111",
      createdTimestamp: account.created_timestamp,
      balanceTinybars: BigInt(account.balance.balance),
    });
  });

  it("reads a contract id from its EVM address, and a token's decimals", async () => {
    expect(await fetchContractId(replay(contract).mirror, "0x0000000000000000000000000000000000159398")).toBe("0.0.1414040");
    expect(await fetchToken(replay(token).mirror, "0.0.429274")).toEqual({ decimals: 6, symbol: "USDC" });
  });

  it("reads the topics an account created and paid for", async () => {
    const { mirror, seen } = replay({ ...transactions, links: { next: null } });
    const topics = await createdTopics(mirror, "0.0.11699063", "1796204200.858311103");
    expect(topics.map((t) => t.topicId)).toEqual(["0.0.11717563", "0.0.11717571"]);
    expect(seen[0]).toContain("transactiontype=CONSENSUSCREATETOPIC");
    expect(seen[0]).toContain("timestamp=gte:1796204200.858311103");
    expect(seen[0]).not.toContain("@");
    // Paid by someone else: not counted.
    expect(await createdTopics(replay({ ...transactions, links: { next: null } }).mirror, "0.0.42", null)).toEqual([]);
  });

  it("reads contract logs and topic messages with the sdk client", async () => {
    const fromLogs = await replay({ ...logs, links: { next: null } }).mirror.getContractLogs("0.0.1414040");
    expect(fromLogs[0]).toMatchObject({ contractId: "0.0.1414040", index: logs.logs[0]!.index, consensusTimestamp: logs.logs[0]!.timestamp });
    const fromTopic = await replay({ ...messages, links: { next: null } }).mirror.readTopic("0.0.11717879");
    expect(new TextDecoder().decode(fromTopic.messages[0]!.bytes)).toBe('{"v":1,"type":"pause"}');
  });
});
