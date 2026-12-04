/**
 * The facts of one Hedera DeFi snapshot (spec S6 § 2 ter, step 1), read on Hedera testnet with
 * `eth_call` through the fleet host's chain readers (imported, never copied):
 * - Chainlink HBAR/USD (`latestRoundData`, 8 decimals) and Supra push pair 432 (`getSvalue`), with
 *   the age of each price;
 * - SaucerSwap V2 (QuoterV2 `quoteExactInput`) and V1 (RouterV3 `getAmountsOut`) for 1 SaucerSwap
 *   test USDC (`0.0.5449`) → WHBAR (`0.0.15058`);
 * - the gap between the two oracles, **the pool against the market** (≈ 47× on testnet: the pools
 *   price HBAR far above the oracles, test S9) and **V1 against V2**.
 *
 * Every read is bounded in time (`readTimeoutMs`); a read that fails, times out or answers nothing
 * is reported as `missing` with the reason, an old price as `stale`: nothing is ever invented, and
 * a number derived from a price that is not `ok` is null, with the reason. The reason names the
 * real cause: a relay that does not answer is never blamed on the venue (the venue quotes are read
 * with the fleet host's `readContract` and ABIs, so a relay error is not swallowed as a revert).
 *
 * Every number is a decimal string or a safe integer, so the answer is canonical JSON (signed).
 */
import { HEDERA_TESTNET_EXTERNAL, JsonRpcError, RelayUnavailableError, WHBAR_TOKEN_ID } from "@am/sdk";
import {
  encodeV1Path,
  encodeV2Path,
  formatPrice,
  gapBps,
  lower,
  readChainlinkLatest,
  readContract,
  SAUCERSWAP_QUOTER_V2_ABI,
  SAUCERSWAP_ROUTER_V1_ABI,
  readSupra,
  SUPRA_HBAR_USD_PAIR,
  CHAINLINK_DECIMALS,
  V2_FEE_0_3_PERCENT,
  WHBAR_ADDRESS,
  type Address,
  type EthCall,
  type OraclePrice,
} from "@am/fleet-host";

/** SaucerSwap's test USDC has 6 decimals; WHBAR has 8 (as HBAR). */
export const SAUCER_USDC_DECIMALS = 6;
export const WHBAR_DECIMALS = 8;
/** What every quote asks for: 1 SaucerSwap test USDC. */
export const QUOTE_AMOUNT_IN = 1_000_000n;

/** Where the facts are read (Hedera testnet by default, `deployments/hedera-testnet.json` `external`). */
export type SnapshotSources = {
  chainlinkHbarUsd: Address;
  supraPush: Address;
  supraPair: bigint;
  quoterV2: Address;
  routerV1: Address;
  /** SaucerSwap's test USDC (the pools hold no Circle USDC). */
  tokenIn: Address;
  tokenOut: Address;
};

export const TESTNET_SOURCES: SnapshotSources = {
  chainlinkHbarUsd: HEDERA_TESTNET_EXTERNAL.oracles.chainlinkHbarUsd as Address,
  supraPush: HEDERA_TESTNET_EXTERNAL.oracles.supraPush as Address,
  supraPair: SUPRA_HBAR_USD_PAIR,
  quoterV2: HEDERA_TESTNET_EXTERNAL.saucerswap.quoterV2.address as Address,
  routerV1: HEDERA_TESTNET_EXTERNAL.saucerswap.routerV1.address as Address,
  tokenIn: HEDERA_TESTNET_EXTERNAL.saucerUsdc.address as Address,
  tokenOut: WHBAR_ADDRESS,
};

export type SnapshotLimits = {
  /** One read at most (ms); default 10 s. */
  readTimeoutMs: number;
  /** A Chainlink price older than this is `stale` (seconds); default 3 h (its updates came 5 min to 1 h 26 apart on 2/12). */
  chainlinkMaxAgeSeconds: number;
  /** A Supra price older than this is `stale` (seconds); default 3 h (it pushes every hour, or at 5 %). */
  supraMaxAgeSeconds: number;
};

export const DEFAULT_SNAPSHOT_LIMITS: SnapshotLimits = { readTimeoutMs: 10_000, chainlinkMaxAgeSeconds: 3 * 3600, supraMaxAgeSeconds: 3 * 3600 };

export type FactStatus = "ok" | "stale" | "missing";

export type OracleFact = {
  status: FactStatus;
  /** USD per HBAR, as read (also when stale); null when missing. */
  usd: string | null;
  updatedAt: string | null;
  ageSeconds: number | null;
  maxAgeSeconds: number;
  /** Why it is stale or missing; null when ok. */
  reason: string | null;
  source: { contract: string; call: string; pair?: number; decimals?: number };
};

export type QuoteFact = {
  status: "ok" | "missing";
  /** 1 SaucerSwap test USDC, token units. */
  amountIn: string;
  tokenIn: string;
  tokenOut: string;
  /** WHBAR out for `amountIn`, token units; null when missing. */
  hbarOut: string | null;
  /** The test USDC per HBAR this quote implies; null when missing. */
  impliedHbarUsd: string | null;
  reason: string | null;
  source: { contract: string; call: string; path: string };
};

export type SnapshotFacts = {
  chainlinkHbarUsd: OracleFact;
  supraHbarUsd: OracleFact;
  /** |Supra − Chainlink| / Chainlink in basis points, when both are ok. */
  oracleGap: { bps: number | null; reason: string | null };
  saucerswapV2: QuoteFact;
  saucerswapV1: QuoteFact;
  /**
   * The pool's HBAR price divided by the market's (the oracle): ≈ 47 on testnet. `venue` is the
   * quote used (V2 first), `reference` the oracle (Chainlink first, Supra if Chainlink is not ok).
   */
  poolVsMarket: { ratio: string | null; venue: "v2" | "v1" | null; reference: "chainlink" | "supra" | null; reason: string | null };
  /** |V1 − V2| / V2 (HBAR out) in basis points, and the venue that gives more HBAR. */
  v1VsV2: { gapBps: number | null; moreHbar: "v1" | "v2" | "equal" | null; reason: string | null };
};

export type Snapshot = { takenAt: number; facts: SnapshotFacts };

export class ReadTimeoutError extends Error {
  override name = "ReadTimeoutError";
}

/** Runs one read under a time limit (the underlying call is left to end on its own). */
export async function bounded<T>(read: () => Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ReadTimeoutError(`no answer within ${timeoutMs} ms`)), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([read(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** A venue that answered, but with a zero quote. */
export class EmptyQuoteError extends Error {
  override name = "EmptyQuoteError";
}

/**
 * A short, content-free reason for a failed read (never a URL or a key: only the kind of failure).
 * A JSON-RPC error from a relay that answered is the contract's revert; a relay that did not answer
 * is said so, never blamed on the contract.
 */
export function failureReason(error: unknown): string {
  if (error instanceof ReadTimeoutError) return "the read timed out";
  if (error instanceof EmptyQuoteError) return "the venue quoted nothing";
  if (error instanceof RelayUnavailableError) return "the read failed: no JSON-RPC relay answered";
  const name = error instanceof Error ? error.name : "";
  if (name === "OracleError") return "the oracle returned no price";
  if (error instanceof JsonRpcError || (error instanceof Error && /execution reverted/i.test(error.message))) return "the contract reverted";
  return "the read failed (the relay or the contract did not answer)";
}

/** WHBAR out for `amountIn` on V2 (QuoterV2); throws on any failure, and on a zero quote. */
export async function readQuoteV2(ethCall: EthCall, quoter: Address, tokenIn: Address, tokenOut: Address, amountIn: bigint): Promise<bigint> {
  const [amountOut] = await readContract(ethCall, { address: quoter, abi: SAUCERSWAP_QUOTER_V2_ABI, functionName: "quoteExactInput", args: [encodeV2Path(tokenIn, tokenOut), amountIn] });
  if (amountOut <= 0n) throw new EmptyQuoteError("zero quote");
  return amountOut;
}

/** WHBAR out for `amountIn` on V1 (RouterV3 `getAmountsOut`); throws on any failure, and on a zero quote. */
export async function readQuoteV1(ethCall: EthCall, router: Address, tokenIn: Address, tokenOut: Address, amountIn: bigint): Promise<bigint> {
  const amounts = await readContract(ethCall, { address: router, abi: SAUCERSWAP_ROUTER_V1_ABI, functionName: "getAmountsOut", args: [amountIn, [lower(tokenIn), lower(tokenOut)]] });
  const out = amounts[amounts.length - 1];
  if (out === undefined || out <= 0n) throw new EmptyQuoteError("zero quote");
  return out;
}

/** A bigint with `decimals` decimals as a short decimal string (no trailing zeros, `digits` at most). */
export function formatUnitsShort(value: bigint, decimals: number, digits = decimals): string {
  const scale = 10n ** BigInt(decimals);
  const cut = 10n ** BigInt(Math.max(0, decimals - digits));
  const rounded = ((value + cut / 2n) / cut) * cut;
  const whole = rounded / scale;
  const fraction = (rounded % scale).toString().padStart(decimals, "0").slice(0, digits).replace(/0+$/, "");
  return fraction === "" ? whole.toString() : `${whole}.${fraction}`;
}

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();

function oracleFact(
  read: { ok: true; value: OraclePrice } | { ok: false; reason: string },
  nowSeconds: number,
  maxAgeSeconds: number,
  source: OracleFact["source"],
): OracleFact {
  if (!read.ok) return { status: "missing", usd: null, updatedAt: null, ageSeconds: null, maxAgeSeconds, reason: read.reason, source };
  const age = Math.max(0, nowSeconds - read.value.updatedAt);
  const stale = age > maxAgeSeconds;
  return {
    status: stale ? "stale" : "ok",
    usd: formatPrice(read.value.price),
    updatedAt: iso(read.value.updatedAt),
    ageSeconds: age,
    maxAgeSeconds,
    reason: stale ? `the price is ${age} s old (more than ${maxAgeSeconds} s)` : null,
    source,
  };
}

/** USD per HBAR (18 decimals) implied by `amountIn` test USDC (6 decimals) → `hbarOut` WHBAR (8 decimals). */
export function impliedPrice18(amountIn: bigint, hbarOut: bigint): bigint {
  return (amountIn * 10n ** BigInt(18 - SAUCER_USDC_DECIMALS + WHBAR_DECIMALS)) / hbarOut;
}

function quoteFact(out: bigint | null, reason: string | null, source: QuoteFact["source"], tokens: { tokenIn: string; tokenOut: string }): QuoteFact {
  const base = { amountIn: formatUnitsShort(QUOTE_AMOUNT_IN, SAUCER_USDC_DECIMALS), ...tokens, source };
  if (out === null) return { ...base, status: "missing", hbarOut: null, impliedHbarUsd: null, reason: reason ?? "the venue answered nothing" };
  return { ...base, status: "ok", hbarOut: formatUnitsShort(out, WHBAR_DECIMALS), impliedHbarUsd: formatPrice(impliedPrice18(QUOTE_AMOUNT_IN, out)), reason: null };
}

/** `a / b` with two decimals, as a string. */
function ratio2(a: bigint, b: bigint): string {
  const x100 = (a * 100n + b / 2n) / b;
  return `${x100 / 100n}.${(x100 % 100n).toString().padStart(2, "0")}`;
}

async function settle<T>(read: () => Promise<T>, timeoutMs: number): Promise<{ ok: true; value: T } | { ok: false; reason: string }> {
  try {
    return { ok: true, value: await bounded(read, timeoutMs) };
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
}

/** Reads every fact once (in parallel, each bounded) and derives the gaps. */
export async function takeSnapshot(
  ethCall: EthCall,
  options: { sources?: SnapshotSources; limits?: Partial<SnapshotLimits>; now?: () => number } = {},
): Promise<Snapshot> {
  const sources = options.sources ?? TESTNET_SOURCES;
  const limits = { ...DEFAULT_SNAPSHOT_LIMITS, ...options.limits };
  const now = options.now ?? Date.now;
  const t = limits.readTimeoutMs;
  const tokens = { tokenIn: HEDERA_TESTNET_EXTERNAL.saucerUsdc.tokenId, tokenOut: WHBAR_TOKEN_ID };
  // a revert, a zero quote, a relay down and a timeout each give their own reason
  const quote = async (q: () => Promise<bigint>) => {
    const r = await settle(q, t);
    return r.ok ? { out: r.value, reason: null } : { out: null, reason: r.reason };
  };
  const [chainlink, supra, v2, v1] = await Promise.all([
    settle(() => readChainlinkLatest(ethCall, sources.chainlinkHbarUsd), t),
    settle(() => readSupra(ethCall, sources.supraPush, sources.supraPair), t),
    quote(() => readQuoteV2(ethCall, sources.quoterV2, sources.tokenIn, sources.tokenOut, QUOTE_AMOUNT_IN)),
    quote(() => readQuoteV1(ethCall, sources.routerV1, sources.tokenIn, sources.tokenOut, QUOTE_AMOUNT_IN)),
  ]);
  const takenAt = Math.floor(now() / 1000);

  const chainlinkFact = oracleFact(chainlink, takenAt, limits.chainlinkMaxAgeSeconds, {
    contract: sources.chainlinkHbarUsd.toLowerCase(),
    call: "latestRoundData()",
    decimals: CHAINLINK_DECIMALS,
  });
  const supraFact = oracleFact(supra, takenAt, limits.supraMaxAgeSeconds, { contract: sources.supraPush.toLowerCase(), call: "getSvalue(uint256)", pair: Number(sources.supraPair) });
  const v2Fact = quoteFact(v2.out, v2.reason, { contract: sources.quoterV2.toLowerCase(), call: "quoteExactInput(bytes,uint256)", path: encodeV2Path(sources.tokenIn, sources.tokenOut, V2_FEE_0_3_PERCENT) }, tokens);
  const v1Fact = quoteFact(v1.out, v1.reason, { contract: sources.routerV1.toLowerCase(), call: "getAmountsOut(uint256,address[])", path: encodeV1Path([sources.tokenIn, sources.tokenOut]) }, tokens);

  const chainlinkOk = chainlink.ok && chainlinkFact.status === "ok" ? chainlink.value.price : null;
  const supraOk = supra.ok && supraFact.status === "ok" ? supra.value.price : null;

  const oracleGap =
    chainlinkOk !== null && supraOk !== null
      ? { bps: gapBps(supraOk, chainlinkOk), reason: null }
      : { bps: null, reason: "both oracle prices must be fresh to compare them" };

  const reference = chainlinkOk !== null ? ({ name: "chainlink", price: chainlinkOk } as const) : supraOk !== null ? ({ name: "supra", price: supraOk } as const) : null;
  const pool = v2.out !== null ? ({ name: "v2", out: v2.out } as const) : v1.out !== null ? ({ name: "v1", out: v1.out } as const) : null;
  const poolVsMarket =
    reference !== null && pool !== null
      ? { ratio: ratio2(impliedPrice18(QUOTE_AMOUNT_IN, pool.out), reference.price), venue: pool.name, reference: reference.name, reason: null }
      : { ratio: null, venue: null, reference: null, reason: reference === null ? "no fresh oracle price" : "no venue quoted" };

  const v1VsV2 =
    v1.out !== null && v2.out !== null
      ? { gapBps: gapBps(v1.out, v2.out), moreHbar: v1.out > v2.out ? ("v1" as const) : v1.out < v2.out ? ("v2" as const) : ("equal" as const), reason: null }
      : { gapBps: null, moreHbar: null, reason: "both venues must quote to compare them" };

  return { takenAt, facts: { chainlinkHbarUsd: chainlinkFact, supraHbarUsd: supraFact, oracleGap, saucerswapV2: v2Fact, saucerswapV1: v1Fact, poolVsMarket, v1VsV2 } };
}
