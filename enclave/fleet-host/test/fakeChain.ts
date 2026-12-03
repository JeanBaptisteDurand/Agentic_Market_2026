/**
 * A fake `eth_call` for tests: contracts are plain objects whose functions return what a real
 * contract would; calldata is decoded with the same ABI fragments the code uses.
 */
import { decodeFunctionData, encodeFunctionResult, type Abi, type Hex } from "viem";
import type { Address, EthCall } from "../src/chain/evm.ts";

export type FakeContract = {
  abi: Abi;
  /** Function name → handler (the decoded args) → the result (a single value or a tuple array). */
  functions: Record<string, (...args: never[]) => unknown>;
};

export class FakeRevert extends Error {
  override name = "FakeRevert";
}

export function fakeEthCall(contracts: Record<string, FakeContract>): EthCall & { calls: { to: Address; fn: string }[] } {
  const calls: { to: Address; fn: string }[] = [];
  const byAddress = new Map(Object.entries(contracts).map(([a, c]) => [a.toLowerCase(), c]));
  const call = async ({ to, data }: { to: Address; data: Hex }): Promise<Hex> => {
    const contract = byAddress.get(to.toLowerCase());
    if (!contract) throw new FakeRevert(`no contract at ${to}`);
    const { functionName, args } = decodeFunctionData({ abi: contract.abi, data });
    calls.push({ to, fn: functionName });
    const handler = contract.functions[functionName];
    if (!handler) throw new FakeRevert(`${functionName} not implemented`);
    const result = await (handler as (...a: unknown[]) => unknown)(...((args ?? []) as unknown[]));
    return encodeFunctionResult({ abi: contract.abi, functionName, result } as never) as Hex;
  };
  return Object.assign(call, { calls });
}
