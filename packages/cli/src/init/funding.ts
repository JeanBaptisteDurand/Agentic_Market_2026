/**
 * Getting the init wallet onto Hedera (spec S3 § 1, steps 3 to 6; ARCHITECTURE F2 step 0):
 * - the fast path: our demo credit service (≈ 1 HBAR and 0.50 USDC, counted "funded by us",
 *   never external revenue); otherwise the Hedera web faucet, by hand;
 * - the account appears on the mirror node as a **hollow** account (no key yet): it cannot pay
 *   in x402 until it pays one transaction itself, which completes it with the wallet's key;
 * - the Circle faucet (20 USDC, external) needs the `0.0.x` id: printed for the person.
 */
import { formatHbar, formatUsdc } from "@am/sdk";
import { z } from "zod";

export const HEDERA_FAUCET_URL = "https://portal.hedera.com/faucet";
export const CIRCLE_FAUCET_URL = "https://faucet.circle.com";

/** What the demo credit service answers (lane E's `faucet`); unknown fields are ignored. */
export const DemoCreditResponseSchema = z.object({
  account: z.string().regex(/^0\.0\.\d+$/).optional(),
  funder: z.string().regex(/^0\.0\.\d+$/).optional(),
  hbar: z.string().max(20).optional(),
  usdc: z.string().max(20).optional(),
});
export type DemoCredit = z.infer<typeof DemoCreditResponseSchema>;

export type DemoCreditResult = { ok: true; credit: DemoCredit } | { ok: false; reason: string };

/**
 * Why the demo credit service said no, in its own words (6/12, installer-1: every 429 printed "already given to this
 * device or address", even when the cause was the network's limit, a /24 shared after 3 grants), and when it comes
 * back (Retry-After as a UTC time). The text is the service's JSON `error`, cleaned for a terminal and capped.
 */
export function refusalReason(status: number, body: unknown, retryAfter: string | null, host: string, now = Date.now()): string {
  const raw = body !== null && typeof body === "object" && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : "";
  const said = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  const reason = said || (status === 429 ? `${host} refused: too many requests` : `${host} answered HTTP ${status}`);
  const at = retryTime(retryAfter, now);
  return at ? `${reason} (available again at ${at})` : reason;
}

/** Retry-After (seconds, or an HTTP date) as "17:32 UTC", "17:32 UTC tomorrow" past today's UTC day; null if absent. */
export function retryTime(retryAfter: string | null, now = Date.now()): string | null {
  if (!retryAfter) return null;
  const v = retryAfter.trim();
  const at = /^\d{1,9}$/.test(v) ? now + Number(v) * 1000 : Date.parse(v);
  if (!Number.isFinite(at) || at <= now) return null;
  const d = new Date(at);
  const hm = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
  const days = Math.floor(at / 86_400_000) - Math.floor(now / 86_400_000);
  return days <= 0 ? hm : days === 1 ? `${hm} tomorrow` : `${hm} on ${d.toISOString().slice(0, 10)}`;
}

export async function requestDemoCredit(fetchFn: typeof globalThis.fetch, faucetUrl: string, address: string): Promise<DemoCreditResult> {
  let host: string;
  try {
    const url = new URL(faucetUrl);
    host = url.host;
    if (url.hostname.endsWith(".invalid")) return { ok: false, reason: "the demo credit service is not configured yet (the domain is not chosen)" };
  } catch {
    return { ok: false, reason: "the demo credit service URL is not valid" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetchFn(faucetUrl, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ address }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      return { ok: false, reason: refusalReason(response.status, body, response.headers.get("retry-after"), host) };
    }
    const parsed = DemoCreditResponseSchema.safeParse(await response.json().catch(() => ({})));
    return { ok: true, credit: parsed.success ? parsed.data : {} };
  } catch {
    return { ok: false, reason: `${host} did not answer` };
  } finally {
    clearTimeout(timer);
  }
}

/** What the mirror node says about the wallet's account. */
export type AccountState = {
  account: string;
  /** True while the account has no key (created by a transfer to its EVM address). */
  hollow: boolean;
  balanceTinybars: bigint;
  usdc: bigint | null;
};

const MirrorAccountSchema = z.object({
  account: z.string().regex(/^0\.0\.\d+$/),
  key: z.object({ _type: z.string().optional(), key: z.string().optional() }).nullable().optional(),
  balance: z
    .object({
      balance: z.union([z.number(), z.bigint()]),
      tokens: z.array(z.object({ token_id: z.string(), balance: z.union([z.number(), z.bigint()]) })).optional(),
    })
    .nullable()
    .optional(),
});

/** Reads an account by EVM address on the mirror node; null when it does not exist yet. */
export async function readAccountState(getJson: (path: string) => Promise<unknown | null>, address: string, usdcTokenId: string): Promise<AccountState | null> {
  const json = await getJson(`/api/v1/accounts/${address}?transactions=false`);
  if (json === null) return null;
  const parsed = MirrorAccountSchema.safeParse(json);
  if (!parsed.success) return null;
  const key = parsed.data.key;
  // A hollow account has no key: null, or an empty key list (protobuf 0x3200).
  const hollow = key === null || key === undefined || !key.key || key.key === "3200";
  const token = parsed.data.balance?.tokens?.find((t) => t.token_id === usdcTokenId);
  return {
    account: parsed.data.account,
    hollow,
    balanceTinybars: BigInt(parsed.data.balance?.balance ?? 0),
    usdc: token === undefined ? null : BigInt(token.balance),
  };
}

/** Waits until the account exists (the mirror node lags consensus by a few seconds). */
export async function waitForAccount(
  read: () => Promise<AccountState | null>,
  options: { timeoutMs: number; intervalMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number },
): Promise<AccountState | null> {
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? (() => Date.now());
  const end = now() + options.timeoutMs;
  for (;;) {
    const state = await read().catch(() => null);
    if (state !== null) return state;
    if (now() >= end) return null;
    await sleep(options.intervalMs ?? 2000);
  }
}

/**
 * The account that funded ours: the payer of its first transaction (mirror node). The look-up
 * starts at the account's creation: testnet's mirror node answers an unbounded `order=asc` query
 * with an empty page and a link to the next one (measured December 5, 2026), so without a start a
 * wallet funded at the portal's faucet, not by our demo credit, had no funder to be completed with.
 */
export async function funderOf(getJson: (path: string) => Promise<unknown | null>, accountId: string): Promise<string | null> {
  const account = (await getJson(`/api/v1/accounts/${accountId}?transactions=false`)) as { created_timestamp?: unknown } | null;
  const created = account?.created_timestamp;
  const from = typeof created === "string" && /^\d{1,12}\.\d{9}$/.test(created) ? `&timestamp=gte:${created}` : "";
  const json = (await getJson(`/api/v1/transactions?account.id=${accountId}&order=asc&limit=1${from}`)) as { transactions?: Array<{ transaction_id?: string }> } | null;
  const id = json?.transactions?.[0]?.transaction_id;
  const m = typeof id === "string" ? /^(0\.0\.\d+)-/.exec(id) : null;
  return m && m[1] !== accountId ? (m[1] as string) : null;
}

export type CompleteAccount = (input: { accountId: string; privateKey: `0x${string}`; to: string }) => Promise<{ transactionId: string }>;

/**
 * Completes a hollow account: a transfer of 1 tinybar, paid and signed by the wallet, to the
 * account that funded it (a transfer to itself nets to zero, which Hedera does not accept).
 */
export const completeWithHederaSdk: CompleteAccount = async ({ accountId, privateKey, to }) => {
  const { AccountId, Client, Hbar, PrivateKey, TransferTransaction } = await import("@hiero-ledger/sdk");
  const client = Client.forTestnet();
  try {
    client.setOperator(AccountId.fromString(accountId), PrivateKey.fromStringECDSA(privateKey.slice(2)));
    const response = await new TransferTransaction()
      .addHbarTransfer(AccountId.fromString(accountId), Hbar.fromTinybars(-1))
      .addHbarTransfer(AccountId.fromString(to), Hbar.fromTinybars(1))
      .execute(client);
    await response.getReceipt(client);
    return { transactionId: response.transactionId.toString() };
  } finally {
    client.close();
  }
};

export function describeBalance(state: AccountState, fundedByUs: boolean): string {
  const usdc = state.usdc === null ? "no USDC yet" : `${formatUsdc(state.usdc, { minFractionDigits: 2 })} USDC`;
  return `${formatHbar(state.balanceTinybars)} HBAR · ${usdc}${fundedByUs ? " (demo credit: counted as funded by us, never external revenue)" : ""}`;
}
