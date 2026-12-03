import { decodeFunctionData, encodeFunctionResult, toFunctionSelector } from "viem";
import { describe, expect, it } from "vitest";
import { createJsonRpcClient, type FetchLike } from "../src/jsonRpc.ts";
import {
  ENCLAVE_REGISTRY_READ_ABI,
  ERC8004_IDENTITY_READ_ABI,
  checkPayTo,
  payToReadsFromChain,
  type PayToReads,
} from "../src/payTo.ts";

const GATEWAY_ACCOUNT = "0.0.7019010";
const GATEWAY_ADDRESS = "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984";
const OTHER_ADDRESS = "0x1f9840a85d5af5bf1d1762f925bdaddc4201f985";
const GATEWAY_AGENT_ID = 212n;

/** A world with one admitted gateway whose ERC-8004 identity 212 has the gateway key as agent wallet. */
function world(overrides: Partial<PayToReads> = {}): PayToReads {
  const accounts: Record<string, string> = {
    [GATEWAY_ACCOUNT]: GATEWAY_ADDRESS,
    "0.0.7019011": OTHER_ADDRESS,
    "0.0.4242": "0x0000000000000000000000000000000000001092",
  };
  return {
    evmAddressOf: async (id) => accounts[id] ?? null,
    isAdmitted: async (address, role) => address === GATEWAY_ADDRESS && role === "inference",
    agentWalletOf: async (agentId) => (agentId === GATEWAY_AGENT_ID ? GATEWAY_ADDRESS : agentId === 7n ? OTHER_ADDRESS : null),
    ...overrides,
  };
}

describe("checkPayTo (I16)", () => {
  it("accepts the admitted gateway, by account id or by EVM address", async () => {
    expect(await checkPayTo({ payTo: GATEWAY_ACCOUNT, role: "inference", agentId: 212 }, world())).toEqual({
      ok: true,
      address: GATEWAY_ADDRESS,
    });
    expect((await checkPayTo({ payTo: GATEWAY_ADDRESS.toUpperCase().replace("0X", "0x"), role: "inference", agentId: "212" }, world())).ok).toBe(
      true,
    );
  });

  it("refuses a payTo changed by one character, and signs nothing", async () => {
    let signed = 0;
    const pay = async (payTo: string) => {
      const decision = await checkPayTo({ payTo, role: "inference", agentId: GATEWAY_AGENT_ID }, world());
      if (decision.ok) signed++;
      return decision;
    };
    expect(await pay("0.0.7019011")).toMatchObject({ ok: false, reason: "not-admitted" });
    expect(await pay(OTHER_ADDRESS)).toMatchObject({ ok: false, reason: "not-admitted" });
    expect(signed).toBe(0);
    expect((await pay(GATEWAY_ACCOUNT)).ok).toBe(true);
    expect(signed).toBe(1);
  });

  it("refuses a machine admitted for another role", async () => {
    expect(await checkPayTo({ payTo: GATEWAY_ACCOUNT, role: "skill:video-cut", agentId: 212 }, world())).toMatchObject({
      ok: false,
      reason: "not-admitted",
    });
  });

  it("refuses when the identity's agent wallet is another key, unset, or not given", async () => {
    expect(await checkPayTo({ payTo: GATEWAY_ACCOUNT, role: "inference", agentId: 7 }, world())).toMatchObject({
      reason: "wallet-mismatch",
    });
    expect(await checkPayTo({ payTo: GATEWAY_ACCOUNT, role: "inference", agentId: 99 }, world())).toMatchObject({
      reason: "no-agent-wallet",
    });
    const zeroWallet = world({ agentWalletOf: async () => "0x0000000000000000000000000000000000000000" });
    expect(await checkPayTo({ payTo: GATEWAY_ACCOUNT, role: "inference", agentId: 212 }, zeroWallet)).toMatchObject({
      reason: "no-agent-wallet",
    });
    for (const agentId of [null, -1, "12x", 1.5]) {
      expect(await checkPayTo({ payTo: GATEWAY_ACCOUNT, role: "inference", agentId }, world())).toMatchObject({ reason: "no-agent-id" });
    }
  });

  it("resolves a long-zero payTo through its account", async () => {
    const reads = world({ isAdmitted: async (address) => address === "0x0000000000000000000000000000000000001092" });
    const decision = await checkPayTo({ payTo: "0x0000000000000000000000000000000000001092", role: "inference", agentId: 1 }, {
      ...reads,
      agentWalletOf: async () => "0x0000000000000000000000000000000000001092",
    });
    expect(decision).toEqual({ ok: true, address: "0x0000000000000000000000000000000000001092" });
  });

  it("refuses an unknown account, a malformed payTo or role, and fails closed when a read fails", async () => {
    expect(await checkPayTo({ payTo: "0.0.1", role: "inference", agentId: 1 }, world())).toMatchObject({ reason: "unknown-account" });
    expect(await checkPayTo({ payTo: "gateway.example", role: "inference", agentId: 1 }, world())).toMatchObject({
      reason: "invalid-pay-to",
    });
    expect(await checkPayTo({ payTo: GATEWAY_ACCOUNT, role: "admin", agentId: 1 }, world())).toMatchObject({ reason: "invalid-role" });
    const broken = world({
      isAdmitted: async () => {
        throw new Error("relay down");
      },
    });
    expect(await checkPayTo({ payTo: GATEWAY_ACCOUNT, role: "inference", agentId: 212 }, broken)).toMatchObject({
      ok: false,
      reason: "lookup-failed",
    });
  });

  it("says that nothing was signed", async () => {
    const decision = await checkPayTo({ payTo: "0.0.7019011", role: "inference", agentId: 212 }, world());
    expect(decision.ok ? "" : decision.message).toMatch(/^payment refused, nothing signed: /);
  });
});

describe("reads on chain", () => {
  it("calls isAdmitted(address,string) and getAgentWallet(uint256) through eth_call", async () => {
    const REGISTRY = "0x00000000000000000000000000000000006b1a01";
    const IDENTITY = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
    const seen: string[] = [];
    const fetch: FetchLike = async (_url, init) => {
      const { id, params } = JSON.parse(String(init?.body)) as { id: number; params: [{ to: string; data: `0x${string}` }] };
      const { to, data } = params[0];
      let result: `0x${string}`;
      if (to === REGISTRY) {
        expect(data.startsWith(toFunctionSelector("function isAdmitted(address,string)"))).toBe(true);
        const { args } = decodeFunctionData({ abi: ENCLAVE_REGISTRY_READ_ABI, data });
        seen.push(`isAdmitted(${args[0].toLowerCase()},${args[1]})`);
        result = encodeFunctionResult({ abi: ENCLAVE_REGISTRY_READ_ABI, functionName: "isAdmitted", result: true });
      } else {
        expect(to).toBe(IDENTITY);
        expect(data.startsWith(toFunctionSelector("function getAgentWallet(uint256)"))).toBe(true);
        const { args } = decodeFunctionData({ abi: ERC8004_IDENTITY_READ_ABI, data });
        seen.push(`getAgentWallet(${args[0]})`);
        result = encodeFunctionResult({ abi: ERC8004_IDENTITY_READ_ABI, functionName: "getAgentWallet", result: GATEWAY_ADDRESS });
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
    };
    const reads = payToReadsFromChain({
      rpc: createJsonRpcClient({ relays: ["https://relay.example"], fetch }),
      mirror: { getEvmAddress: async () => GATEWAY_ADDRESS },
      enclaveRegistry: REGISTRY,
      identityRegistry: IDENTITY,
    });
    expect(await checkPayTo({ payTo: GATEWAY_ACCOUNT, role: "inference", agentId: 212 }, reads)).toEqual({ ok: true, address: GATEWAY_ADDRESS });
    expect(seen).toEqual([`isAdmitted(${GATEWAY_ADDRESS},inference)`, "getAgentWallet(212)"]);
  });
  it("reads getMetadata(agentId, \"agentWallet\") when getAgentWallet reverts", async () => {
    const IDENTITY = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
    const fetch: FetchLike = async (_url, init) => {
      const { id, params } = JSON.parse(String(init?.body)) as { id: number; params: [{ to: string; data: `0x${string}` }] };
      const { data } = params[0];
      if (data.startsWith(toFunctionSelector("function getAgentWallet(uint256)"))) {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code: 3, message: "execution reverted" } }));
      }
      expect(data.startsWith(toFunctionSelector("function getMetadata(uint256,string)"))).toBe(true);
      const { args } = decodeFunctionData({ abi: ERC8004_IDENTITY_READ_ABI, data });
      expect(args).toEqual([212n, "agentWallet"]);
      const result = encodeFunctionResult({ abi: ERC8004_IDENTITY_READ_ABI, functionName: "getMetadata", result: GATEWAY_ADDRESS });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
    };
    const reads = payToReadsFromChain({
      rpc: createJsonRpcClient({ relays: ["https://relay.example"], fetch }),
      mirror: { getEvmAddress: async () => GATEWAY_ADDRESS },
      enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
      identityRegistry: IDENTITY,
    });
    expect(await reads.agentWalletOf(212n)).toBe(GATEWAY_ADDRESS);
  });
});
