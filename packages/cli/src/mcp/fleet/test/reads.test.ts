import { encodeAbiParameters, encodeEventTopics, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import type { ContractLog, JsonRpcClient, MirrorNodeClient } from "@am/sdk";
import { VAULT_OWNER_ABI } from "../abi.ts";
import { createFleetReads } from "../reads.ts";
import { SWAP_TERMS, VAULT } from "./fakes.ts";

function swapLog(id: bigint, amountOutMin: bigint, at: number): ContractLog {
  return {
    address: VAULT,
    contractId: null,
    topics: encodeEventTopics({ abi: VAULT_OWNER_ABI, eventName: "LargeSwapRequested", args: { id } }) as string[],
    data: encodeAbiParameters([{ type: "uint8" }, { type: "bytes" }, { type: "uint256" }], [SWAP_TERMS.venue, SWAP_TERMS.path, amountOutMin]),
    index: 0,
    consensusTimestamp: `${at}.000000000`,
    transactionHash: null,
  };
}

describe("swapRequest (the terms the owner approves, VAULT-2)", () => {
  it("reads the request's LargeSwapRequested event from the mirror node, by its id", async () => {
    const asked: Array<{ contract: string; topic0?: string | undefined; order?: string | undefined }> = [];
    const mirror = {
      async getContractLogs(contract: string, options: { topic0?: string; order?: "asc" | "desc" }) {
        asked.push({ contract, topic0: options.topic0, order: options.order });
        return [swapLog(4n, 7n, 1796457700), swapLog(3n, SWAP_TERMS.amountOutMin, 1796457600)];
      },
    } as unknown as MirrorNodeClient;
    const reads = createFleetReads({ rpc: {} as JsonRpcClient, mirror, enclaveRegistry: null, chainlink: VAULT });
    expect(await reads.swapRequest(VAULT, 3n)).toEqual(SWAP_TERMS);
    expect(await reads.swapRequest(VAULT, 9n)).toBeNull();
    const topic0 = (encodeEventTopics({ abi: VAULT_OWNER_ABI, eventName: "LargeSwapRequested" }) as Hex[])[0];
    expect(asked[0]).toEqual({ contract: VAULT, topic0, order: "desc" });
  });
});
