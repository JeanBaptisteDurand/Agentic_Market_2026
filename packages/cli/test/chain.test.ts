import { readFileSync } from "node:fs";
import { createJsonRpcClient, type FetchLike } from "@am/sdk";
import {
  decodeFunctionData,
  encodeFunctionResult,
  toFunctionSelector,
  type Abi,
  type AbiFunction,
  type Hex,
} from "viem";
import { describe, expect, it } from "vitest";
import { ENCLAVE_REGISTRY_ABI, RECEIPT_VOTES_ABI, SKILL_REGISTRY_ABI, assertTestnet, chainReadsFrom } from "../src/chain.ts";

function contractAbi(name: string): Abi {
  const json = JSON.parse(readFileSync(new URL(`../../../contracts/abi/${name}.json`, import.meta.url), "utf8"));
  return (Array.isArray(json) ? json : json.abi) as Abi;
}

const outputsOf = (f: AbiFunction): string => JSON.stringify(f.outputs.map((o) => ("components" in o ? [o.type, o.components?.map((c) => c.type)] : o.type)));

describe("hand-written ABIs match the contracts' exported ABIs", () => {
  for (const [contract, abi] of [
    ["EnclaveRegistry", ENCLAVE_REGISTRY_ABI],
    ["SkillRegistry", SKILL_REGISTRY_ABI],
    ["ReceiptVotes", RECEIPT_VOTES_ABI],
  ] as const) {
    it(contract, () => {
      const exported = contractAbi(contract).filter((e): e is AbiFunction => e.type === "function");
      for (const fn of (abi as Abi).filter((e): e is AbiFunction => e.type === "function")) {
        const match = exported.find((e) => toFunctionSelector(e) === toFunctionSelector(fn));
        expect(match, `${contract}.${fn.name}`).toBeDefined();
        expect(outputsOf(fn)).toBe(outputsOf(match as AbiFunction));
      }
    });
  }
});

const REGISTRY = "0x00000000000000000000000000000000006b1a01";
const SKILLS = "0x00000000000000000000000000000000006b1a02";
const VOTES = "0x00000000000000000000000000000000006b1a03";
const MACHINE = "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984";
const HPKE = `0x${"ab".repeat(32)}` as const;
const USED_RECEIPT = `0x${"9a".repeat(32)}` as const;
const NEXT_VOTES = "0x00000000000000000000000000000000006b1a04";
const USED_ON_NEXT = `0x${"9b".repeat(32)}` as const;
const ZERO_ADDRESS = `0x${"00".repeat(20)}` as const;

/** A relay that answers eth_call from a table of (to, function) → result. */
function fakeRelay(handler: (to: string, data: Hex) => Hex | null): FetchLike {
  return async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    let result: unknown;
    if (body.method === "eth_chainId") result = "0x128";
    else if (body.method === "eth_call") result = handler(body.params[0].to.toLowerCase(), body.params[0].data);
    if (result === null) return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: 3, message: "execution reverted" } }));
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
  };
}

function reads(fetchFn: FetchLike) {
  return chainReadsFrom({
    rpc: createJsonRpcClient({ relays: ["https://relay.test"], fetch: fetchFn }),
    mirror: { getEvmAddress: async () => null },
    contracts: { enclaveRegistry: REGISTRY, skillRegistry: SKILLS, receiptVotes: VOTES },
    identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
  });
}

const skillStruct = (status: number) => ({
  creator: "0x5B38Da6a701c568545dCfcB03FcB875f56beddC4" as Hex,
  price: 50000n,
  status,
  creatorBps: 8500,
  operatorBps: 1000,
  platformBps: 500,
  publishedAt: 1n,
  updatedAt: 2n,
  manifestHash: `0x${"11".repeat(32)}` as Hex,
  packageHash: `0x${"22".repeat(32)}` as Hex,
  imageId: `0x${"33".repeat(32)}` as Hex,
  measuredImageId: `0x${"33".repeat(32)}` as Hex,
  measuredPackageHash: `0x${"22".repeat(32)}` as Hex,
  reportHash: `0x${"44".repeat(32)}` as Hex,
});

describe("chain reads over JSON-RPC", () => {
  const relay = fakeRelay((to, data) => {
    if (to === REGISTRY) {
      const call = decodeFunctionData({ abi: ENCLAVE_REGISTRY_ABI, data });
      if (call.functionName === "isAdmitted") {
        return encodeFunctionResult({ abi: ENCLAVE_REGISTRY_ABI, functionName: "isAdmitted", result: call.args[0].toLowerCase() === MACHINE && call.args[1] === "inference" });
      }
      const admitted = call.args[0].toLowerCase() === MACHINE;
      return encodeFunctionResult({
        abi: ENCLAVE_REGISTRY_ABI,
        functionName: "admissionOf",
        result: {
          imageId: `0x${"01".repeat(32)}`,
          hpkeKey: admitted ? HPKE : `0x${"00".repeat(32)}`,
          quoteHash: `0x${"02".repeat(32)}`,
          admittedAt: admitted ? 1796900000n : 0n,
          expiresAt: admitted ? 1797591200n : 0n,
          hcsTopic: 0n,
          hcsSequence: 0n,
          route: 1,
        },
      });
    }
    if (to === SKILLS) {
      const call = decodeFunctionData({ abi: SKILL_REGISTRY_ABI, data });
      if (call.functionName === "latest") {
        return call.args[0] === "video-cut"
          ? encodeFunctionResult({ abi: SKILL_REGISTRY_ABI, functionName: "latest", result: ["1.0.0", skillStruct(3)] })
          : encodeFunctionResult({ abi: SKILL_REGISTRY_ABI, functionName: "latest", result: ["", skillStruct(0)] });
      }
      return encodeFunctionResult({ abi: SKILL_REGISTRY_ABI, functionName: "get", result: skillStruct(2) });
    }
    if (to === VOTES || to === NEXT_VOTES) {
      // Only `isUsed` answers (it also asks the deployments this one replaces): `used` would revert here.
      const call = decodeFunctionData({ abi: RECEIPT_VOTES_ABI, data });
      // VOTES was retired to NEXT_VOTES, which names it as the one it replaces.
      if (call.functionName === "successor") return encodeFunctionResult({ abi: RECEIPT_VOTES_ABI, functionName: "successor", result: to === VOTES ? NEXT_VOTES : ZERO_ADDRESS });
      if (call.functionName === "previous") return encodeFunctionResult({ abi: RECEIPT_VOTES_ABI, functionName: "previous", result: to === VOTES ? ZERO_ADDRESS : VOTES });
      if (call.functionName !== "isUsed") return null;
      // the receipt voted on the newer deployment: only its isUsed knows
      return encodeFunctionResult({ abi: RECEIPT_VOTES_ABI, functionName: "isUsed", result: call.args[0] === USED_RECEIPT || (to === NEXT_VOTES && call.args[0] === USED_ON_NEXT) });
    }
    return null;
  });

  it("asks ReceiptVotes.isUsed whether a receipt has voted, in any deployment", async () => {
    const r = reads(relay);
    expect(await r.receiptUsed(USED_RECEIPT)).toBe(true);
    expect(await r.receiptUsed(`0x${"cd".repeat(32)}`)).toBe(false);
    // on another deployment of the chain, when asked
    expect(await r.receiptUsed(USED_ON_NEXT)).toBe(false);
    expect(await r.receiptUsed(USED_ON_NEXT, NEXT_VOTES)).toBe(true);
  });

  it("reads a ReceiptVotes deployment's successor and previous (zero is none)", async () => {
    const r = reads(relay);
    expect(await r.receiptVotesLinks?.(VOTES)).toEqual({ successor: NEXT_VOTES, previous: null });
    expect(await r.receiptVotesLinks?.(NEXT_VOTES)).toEqual({ successor: null, previous: VOTES });
    // a contract that cannot answer (an older ReceiptVotes, not a ReceiptVotes): the read throws, never a guess
    await expect(r.receiptVotesLinks?.(REGISTRY)).rejects.toThrow();
  });

  it("reads admissions and the admitted HPKE key", async () => {
    const r = reads(relay);
    expect(await r.isAdmitted(MACHINE, "inference")).toBe(true);
    expect(await r.isAdmitted(MACHINE, "skill:video-cut")).toBe(false);
    expect(await r.admissionOf(MACHINE, "inference")).toEqual({ hpkeKey: HPKE, admittedAt: 1796900000, expiresAt: 1797591200 });
    expect(await r.admissionOf("0x0000000000000000000000000000000000000001", "inference")).toBeNull();
  });

  it("reads skills with their status names, and null for an unknown id", async () => {
    const r = reads(relay);
    const latest = await r.skillLatest("video-cut");
    expect(latest).toMatchObject({ version: "1.0.0", status: "flagged", price: 50000n, split: { creator: 8500, operator: 1000, platform: 500 } });
    expect(latest?.manifestHash).toBe(`0x${"11".repeat(32)}`);
    expect(await r.skillLatest("nothing-here")).toBeNull();
    expect((await r.skillGet("video-cut", "1.0.0"))?.status).toBe("verified");
  });

  it("accepts Hedera testnet only", async () => {
    await expect(assertTestnet(reads(relay))).resolves.toBeUndefined();
    await expect(assertTestnet({ chainId: async () => 295 })).rejects.toThrow(/not Hedera testnet/);
    // the local network's chain id is refused too: only the rehearsal's own profile changes the expected id
    await expect(assertTestnet({ chainId: async () => 298 })).rejects.toThrow(/answers chain 298, not Hedera testnet \(296\)/);
  });

  it("says clearly when a contract is not deployed", async () => {
    const r = chainReadsFrom({
      rpc: createJsonRpcClient({ relays: ["https://relay.test"], fetch: relay }),
      mirror: { getEvmAddress: async () => null },
      contracts: { enclaveRegistry: null, skillRegistry: null, receiptVotes: null },
      identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
    });
    await expect(r.isAdmitted(MACHINE, "inference")).rejects.toThrow(/EnclaveRegistry is not deployed/);
  });
});
