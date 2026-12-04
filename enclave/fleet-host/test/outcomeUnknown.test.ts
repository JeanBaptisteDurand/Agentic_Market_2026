/**
 * A swap sent while the chain's read side is behind (docs/chaos.md § 5, C2). The chaos rehearsal paused the
 * mirror node's importer: the relay accepted the agent's swap (it executed on the consensus node), then its
 * receipt could not be read within 60 s, and the agent's journal said "The swap could not be sent: timed out
 * waiting for the receipt": the owner read a failure while the trade had (or may have) gone through.
 *
 * Now the relay sender tells the two apart: a failure before the relay accepted the transaction is "could not
 * be sent"; after it, `EvmOutcomeUnknownError` (with the hash), and the journal says it was sent and may have
 * gone through, and that it is not sent again. On the code before the fix, the first two tests failed.
 */
import { decodeHcsMessage, deriveHpkeKeyPair, JournalMessageSchema, JsonRpcError, RelayUnavailableError, rulesHash, type JsonRpcClient, type MirrorNodeClient, type JournalMessage } from "@am/sdk";
import { keccak256, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it } from "vitest";
import { createRelayEvm } from "../src/adapters/hedera.ts";
import { agentKeyFromAccount, type AgentKey } from "../src/host/agentKey.ts";
import { createFleetHost, type FleetHost } from "../src/host/fleetHost.ts";
import { EvmOutcomeUnknownError, type AgentEvm, type HostKit } from "../src/kit.ts";
import { DEPLOYMENTS, fakeHedera, OWNER_ACCOUNT, VAULT, type FakeHedera } from "./fakeHedera.ts";

const HASH = `0x${"cd".repeat(32)}` as Hex;
const agent = agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes("outcome unknown: agent"))));

/** A relay that accepts the transaction, then never shows its receipt (the mirror node behind). */
function laggingRpc(options: { refuseSend?: boolean; loseSendAnswer?: boolean } = {}) {
  const sent: string[] = [];
  const rpc = {
    async request(method: string, params: readonly unknown[] = []) {
      if (method === "eth_getTransactionCount") return "0x3";
      if (method === "eth_gasPrice") return "0x2540be400";
      if (method === "eth_sendRawTransaction") {
        if (options.refuseSend) throw new JsonRpcError("nonce too low", -32001, null);
        sent.push(params[0] as string);
        // forwarded to the consensus node, then the relay's answer is lost
        if (options.loseSendAnswer) throw new RelayUnavailableError([{ relay: "hashio", reason: "timeout after 8000 ms" }]);
        return HASH;
      }
      if (method === "eth_getTransactionReceipt") return null;
      throw new Error(`unexpected ${method}`);
    },
    ethCall: async () => "0x",
  } as unknown as JsonRpcClient;
  return { rpc, sent };
}

describe("the relay sender: sent but unread is not 'could not be sent'", () => {
  it("a transaction the relay accepted whose receipt cannot be read: EvmOutcomeUnknownError with its hash", async () => {
    const { rpc, sent } = laggingRpc();
    let clock = 0;
    const evm = createRelayEvm({ rpc, mirror: {} as MirrorNodeClient, timeoutMs: 1, sleep: async () => void (clock += 1500) });
    const error = await evm.send(agent, { to: VAULT, data: "0x", gas: 21_000n }).catch((e: unknown) => e);
    expect(sent).toHaveLength(1);
    expect(error).toBeInstanceOf(EvmOutcomeUnknownError);
    expect((error as EvmOutcomeUnknownError).hash).toBe(HASH);
    expect((error as Error).message).toMatch(/timed out waiting for the receipt/);
  });

  it("the relay forwards the transaction and its answer is lost (a time-out on send): EvmOutcomeUnknownError with the locally computed hash (before the fix: 'could not be sent')", async () => {
    const { rpc, sent } = laggingRpc({ loseSendAnswer: true });
    const error = await createRelayEvm({ rpc, mirror: {} as MirrorNodeClient, timeoutMs: 1 }).send(agent, { to: VAULT, data: "0x", gas: 21_000n }).catch((e: unknown) => e);
    expect(sent).toHaveLength(1);
    expect(error).toBeInstanceOf(EvmOutcomeUnknownError);
    expect((error as EvmOutcomeUnknownError).hash).toBe(keccak256(sent[0] as Hex));
    expect((error as Error).message).toMatch(/timeout after 8000 ms/);
  });

  it("a transaction the relay refused (a JSON-RPC error): a plain error (it was not sent)", async () => {
    const { rpc, sent } = laggingRpc({ refuseSend: true });
    const error = await createRelayEvm({ rpc, mirror: {} as MirrorNodeClient, timeoutMs: 1 }).send(agent, { to: VAULT, data: "0x", gas: 21_000n }).catch((e: unknown) => e);
    expect(sent).toHaveLength(0);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(EvmOutcomeUnknownError);
  });
});

describe("the fleet host's journal when a swap's outcome is unknown", () => {
  const hostAccount = privateKeyToAccount(keccak256(toBytes("outcome unknown: host key")));
  let world: FakeHedera;
  let kit: HostKit;
  let keys: AgentKey[];

  beforeEach(async () => {
    world = fakeHedera();
    world.admit(hostAccount.address.toLowerCase(), "fleet-host");
    kit = { identity: hostAccount, hpke: await deriveHpkeKeyPair(toBytes(keccak256(toBytes("outcome unknown: hpke")))), attestation: { document: async () => ({ v: 1, role: "fleet-host", address: hostAccount.address.toLowerCase() }) }, version: "test" };
    keys = Array.from({ length: 2 }, (_, i) => agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes(`outcome unknown: agent ${i}`)))));
  });

  function host(evm: AgentEvm): FleetHost {
    return createFleetHost({ kit, launchAuth: { required: false, maxAgentsPerOwner: 50 }, reads: world.reads, hcs: world.hcs, evm, deployments: DEPLOYMENTS, now: world.now, sleep: async () => world.advance(2), waitMs: { orders: 0, funding: 0 }, createKey: () => keys.shift()! });
  }

  it("says the swap was sent and may have gone through, never 'could not be sent'; the swap really executed once", async () => {
    // the swap executes on the vault (the consensus node), then its outcome cannot be read
    const evm: AgentEvm = {
      send: async (key, call) => {
        const outcome = await world.evm.send(key, call);
        throw new EvmOutcomeUnknownError(outcome.hash, "timed out waiting for the receipt");
      },
    };
    const h = host(evm);
    world.publishOrder(world.ordersTopic, { v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });
    const born = await h.launch({ v: 1, name: "dca-1", template: "smart-dca-plus", aiModel: null, turnSeconds: 3600, ownerAccount: OWNER_ACCOUNT, vault: VAULT, vaultId: "0.0.7019502", ordersTopic: world.ordersTopic, rulesJson: world.rulesJson });
    const address = born.agent.address.toLowerCase() as `0x${string}`;
    world.fund(address, 25n * 100_000_000n, "0.0.7019501");
    const active = await h.activate(address);
    world.vault.agent = address;
    world.advance(3600);
    await h.tick();
    const lines: JournalMessage[] = world.topicMessages(active.agent.journalTopic).map((m) => {
      const d = decodeHcsMessage(JournalMessageSchema, m.bytes);
      if (!d.ok) throw new Error(d.reason);
      return d.message;
    });
    const swaps = world.sent.filter((s) => s.fn === "swap" && s.outcome.status === "success");
    expect(swaps).toHaveLength(1);
    const errors = lines.filter((l) => l.type === "error").map((l) => (l as Extract<JournalMessage, { type: "error" }>).reason);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/was sent, but its outcome could not be read yet/);
    expect(errors[0]).toMatch(/It is not sent again/);
    expect(errors[0]).not.toMatch(/could not be sent/);
  });
});
