/**
 * Read-only EVM calls through one function, `EthCall` (an `eth_call` on the JSON-RPC relay).
 * Tests pass a fake `EthCall`; in the enclave it is `createJsonRpcClient(...).ethCall` from
 * `@am/sdk` (Hashio, then thirdweb: no keyed URL).
 */
import {
  decodeFunctionResult,
  encodeFunctionData,
  type Abi,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type ContractFunctionReturnType,
  type Hex,
} from "viem";

export type Address = `0x${string}`;

/** One `eth_call` at the latest block: the raw return data. Throws on a revert. */
export type EthCall = (call: { to: Address; data: Hex }) => Promise<Hex>;

type Readable = "pure" | "view" | "nonpayable";

/** Encodes a call, runs it with `eth_call`, decodes the answer. */
export async function readContract<
  const abi extends Abi,
  functionName extends ContractFunctionName<abi, Readable>,
  const args extends ContractFunctionArgs<abi, Readable, functionName>,
>(
  ethCall: EthCall,
  params: { address: Address; abi: abi; functionName: functionName; args?: args },
): Promise<ContractFunctionReturnType<abi, Readable, functionName, args>> {
  const data = encodeFunctionData({ abi: params.abi, functionName: params.functionName, args: params.args } as never) as Hex;
  const result = await ethCall({ to: params.address, data });
  return decodeFunctionResult({ abi: params.abi, functionName: params.functionName, data: result, args: params.args } as never) as never;
}

/** The same address in lowercase (our signed and hashed structures use lowercase). */
export function lower(address: string): Address {
  return address.toLowerCase() as Address;
}

export const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
