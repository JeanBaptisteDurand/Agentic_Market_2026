/**
 * Gas limits for the machines' EVM transactions through a Hedera JSON-RPC relay.
 *
 * The relay answers `eth_estimateGas` by simulating on the MIRROR NODE's state, which is a few
 * seconds behind consensus. Right after another transaction touched the same contract, the
 * estimate is made on the old state and can be far too low: the local rehearsal measured, for the
 * same call sent four times in a row, estimates of 80 749 and 38 287 gas alternately for 73 461
 * used, and a transaction sent with the low one failed with INSUFFICIENT_GAS (its fee paid,
 * docs/rehearsal.md). Hedera charges the gas used, not the limit: a limit of twice the estimate
 * (at least 100 000, at most 14 M, under the 15 M per transaction) costs nothing more.
 */
export const GAS_MARGIN_FACTOR = 2n;
export const MIN_GAS_LIMIT = 100_000n;
/** Under Hedera's 15 M gas per transaction. */
export const MAX_GAS_LIMIT = 14_000_000n;

export function gasWithMargin(estimate: bigint): bigint {
  const limit = estimate * GAS_MARGIN_FACTOR;
  if (limit < MIN_GAS_LIMIT) return MIN_GAS_LIMIT;
  return limit > MAX_GAS_LIMIT ? MAX_GAS_LIMIT : limit;
}

/** What `estimateGasLimit` needs of a viem public client. */
export type GasEstimator = { estimateContractGas(request: never): Promise<bigint> };

/** The relay's estimate for a contract call, with the margin. */
export async function estimateGasLimit(client: GasEstimator, request: { address: `0x${string}`; abi: readonly unknown[]; functionName: string; args?: readonly unknown[]; account: `0x${string}` | { address: `0x${string}` } }): Promise<bigint> {
  return gasWithMargin(await client.estimateContractGas(request as never));
}
