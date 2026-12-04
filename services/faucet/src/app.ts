/**
 * The demo credit service (spec S4 § 3, invariant I12), matching the local CLI exactly
 * (`packages/cli/src/init/funding.ts`):
 *
 * - `POST /` with `{"address": "0x…"}` (optional `"device"`, or the `x-device-id` header) →
 *   `200 {account?, funder, hbar, usdc, transaction}`; `429` when this device, address or client
 *   was already served in the last 24 h; `503` when today's global cap is reached;
 * - `GET /served`: the served list (address, account, amounts, transaction), public;
 * - `GET /health`.
 *
 * Grants are checked and reserved one at a time, under the limits, before the transfer (three fast
 * requests give one grant); the transfers themselves go out side by side (8 at most). The served
 * list is written for every grant (I12: an address the faucet
 * served never counts as external revenue, up to what it was given).
 */
import { formatHbar, formatUsdc } from "@am/sdk";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { limitKeyOf, networkKeyOf, socketAddress, type ClientAddress } from "./clientKey.ts";
import type { FaucetStore } from "./store.ts";
import { TransferError, type FaucetTransfer } from "./transfer.ts";

export const DAY_MS = 24 * 60 * 60 * 1000;

export type FaucetOptions = {
  tinybars: bigint;
  usdc: bigint;
  /** Grants per UTC day, all clients together. */
  dailyGrants: number;
  /** Circle USDC base units per UTC day, all clients together. */
  dailyUsdc: bigint;
  /** One grant per client, device and address in this window. */
  windowMs: number;
  /** Grants per network (an IPv4 /24, an IPv6 /48) in the same window (red team F1). */
  perNetwork: number;
};

export const DEFAULT_FAUCET_OPTIONS: FaucetOptions = {
  tinybars: 100_000_000n,
  usdc: 500_000n,
  dailyGrants: 40,
  dailyUsdc: 20_000_000n,
  windowMs: DAY_MS,
  perNetwork: 3,
};

export type FaucetAppDeps = {
  store: FaucetStore;
  /** Null while the faucet's account is not configured: `POST /` answers 503. */
  transfer: FaucetTransfer | null;
  options?: Partial<FaucetOptions>;
  clientAddress?: ClientAddress;
  now?: () => number;
};

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DEVICE = /^[A-Za-z0-9_-]{8,64}$/;

/** Runs tasks one after the other (the grants and their limits are one step). */
function serial(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (task) => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}

/**
 * Grants being sent at once, at most. Each was reserved under the limits first; a Hedera transfer
 * takes seconds, so one at a time made a visitor wait for every grant asked before theirs
 * (docs/load.md: 40 grants queued behind 4 s transfers = 160 s for the last).
 */
export const MAX_PARALLEL_TRANSFERS = 8;

/** Runs at most `max` tasks at once; the others wait their turn. */
function limited(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (task) => {
    // a slot is handed straight to the next waiter, so a newcomer never takes it in between
    if (running >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function secondsUntilUtcMidnight(now: number): number {
  const next = new Date(now);
  next.setUTCHours(24, 0, 0, 0);
  return Math.max(1, Math.ceil((next.getTime() - now) / 1000));
}

export function createFaucetApp(deps: FaucetAppDeps): Hono {
  const options = { ...DEFAULT_FAUCET_OPTIONS, ...deps.options };
  const now = deps.now ?? (() => Date.now());
  const clientAddress = deps.clientAddress ?? socketAddress;
  const lock = serial();
  const sending = limited(MAX_PARALLEL_TRANSFERS);
  const app = new Hono();

  // Never echo a request, a body or an error message (an error could carry a setting).
  app.onError((_error, c) => c.json({ error: "internal error" }, 500));
  app.notFound((c) => c.json({ error: "not found" }, 404));

  app.get("/health", (c) =>
    c.json({ ok: true, service: "faucet", configured: deps.transfer !== null, funder: deps.transfer?.funder ?? null, grant: { hbar: formatHbar(options.tinybars), usdc: formatUsdc(options.usdc, { minFractionDigits: 2 }) } }),
  );

  app.get("/served", async (c) => {
    const served = await deps.store.served();
    return c.json({ funder: deps.transfer?.funder ?? null, count: served.length, served: served.map(({ address, account, hbar, usdc, usdcBaseUnits, txId, at, status }) => ({ address, account, hbar, usdc, usdcBaseUnits, txId, at, status: status ?? "sent" })) });
  });

  app.post("/", bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "body too large" }, 413) }), async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "expected JSON {\"address\": \"0x...\"}" }, 400);
    }
    const address = (body as { address?: unknown } | null)?.address;
    if (typeof address !== "string" || !ADDRESS.test(address)) return c.json({ error: "address must be an EVM address (0x + 40 hex digits)" }, 400);
    const to = address.toLowerCase() as `0x${string}`;
    if (/^0x0{24}/.test(to)) return c.json({ error: "a long-zero address (an existing 0.0.x entity) is not served: use your wallet's EVM address" }, 400);
    const deviceRaw = (body as { device?: unknown }).device ?? c.req.header("x-device-id");
    if (deviceRaw !== undefined && (typeof deviceRaw !== "string" || !DEVICE.test(deviceRaw))) return c.json({ error: "device must be 8 to 64 letters, digits, - or _" }, 400);
    if (deps.transfer === null) return c.json({ error: "the demo credit is not configured on this server" }, 503);
    const transfer = deps.transfer;
    const remote = clientAddress(c);
    const client = limitKeyOf(remote);
    const network = networkKeyOf(remote);

    // Check and reserve under the lock (one short step: a 429 or a 503 never waits for a transfer),
    // then send outside it: grants already reserved go out side by side (`MAX_PARALLEL_TRANSFERS`),
    // and the limits can never be passed since each grant was counted before it was sent.
    const reserved = await lock(async (): Promise<Response | { t: number; day: string; keys: string[]; networkKey: string }> => {
      const t = now();
      const limits = await deps.store.limits();
      const keys = [await deps.store.hashKey("client", client), await deps.store.hashKey("address", to), ...(typeof deviceRaw === "string" ? [await deps.store.hashKey("device", deviceRaw)] : [])];
      const recent = keys.map((k) => limits.last[k]).filter((at): at is number => at !== undefined && t - at < options.windowMs);
      if (recent.length > 0) {
        const retry = Math.ceil((Math.max(...recent) + options.windowMs - t) / 1000);
        c.header("Retry-After", String(Math.max(1, retry)));
        return c.json({ error: "the demo credit was already given to this device, address or network in the last 24 h" }, 429);
      }
      // one /48 (or /24) holds many clients: a few grants per network and window (red team F1)
      const networkKey = await deps.store.hashKey("network", network);
      const networkGrants = (limits.networks?.[networkKey] ?? []).filter((at) => t - at < options.windowMs);
      if (networkGrants.length >= options.perNetwork) {
        const retry = Math.ceil((Math.min(...networkGrants) + options.windowMs - t) / 1000);
        c.header("Retry-After", String(Math.max(1, retry)));
        return c.json({ error: "the demo credit was already given to several clients of this network in the last 24 h" }, 429);
      }
      const day = utcDay(t);
      const today = limits.days[day] ?? { grants: 0, usdc: "0" };
      if (today.grants + 1 > options.dailyGrants || BigInt(today.usdc) + options.usdc > options.dailyUsdc) {
        c.header("Retry-After", String(secondsUntilUtcMidnight(t)));
        return c.json({ error: "today's demo credit is used up: try again after 00:00 UTC, or use the Hedera and Circle faucets" }, 503);
      }
      // Reserve before sending: a crash or an unknown outcome never gives a second grant.
      for (const k of keys) limits.last[k] = t;
      limits.networks = { ...limits.networks, [networkKey]: [...networkGrants, t] };
      limits.days[day] = { grants: today.grants + 1, usdc: (BigInt(today.usdc) + options.usdc).toString() };
      await deps.store.saveLimits(t, options.windowMs);
      return { t, day, keys, networkKey };
    });
    if (reserved instanceof Response) return reserved;
    const { t, day, keys, networkKey } = reserved;

    let result;
    try {
      result = await sending(() => transfer.send({ to, tinybars: options.tinybars, usdc: options.usdc }));
    } catch (error) {
      if (error instanceof TransferError && (error.sent === "no" || error.sent === "failed")) {
        // Nothing given: this grant's reservation is given back (other grants may have been counted
        // since). A transfer that failed at consensus for the recipient's reason ("failed") still cost
        // the faucet its fee: the asker keeps its place in the window (red team 2, G2: before, an
        // account refusing the USDC could ask again at once, each try paid by the faucet).
        const everything = error.sent === "no";
        await lock(async () => {
          const limits = await deps.store.limits();
          if (everything) {
            for (const k of keys) if (limits.last[k] === t) delete limits.last[k];
            const grants = limits.networks?.[networkKey];
            if (grants) {
              const i = grants.indexOf(t);
              if (i >= 0) limits.networks = { ...limits.networks, [networkKey]: grants.filter((_, j) => j !== i) };
            }
          }
          const counted = limits.days[day];
          if (counted) limits.days[day] = { grants: Math.max(0, counted.grants - 1), usdc: (BigInt(counted.usdc) > options.usdc ? BigInt(counted.usdc) - options.usdc : 0n).toString() };
          await deps.store.saveLimits(now(), options.windowMs);
        });
        if (!everything) return c.json({ error: "the transfer failed on Hedera for your account (it may not accept Circle USDC: a free token association slot is needed): nothing was sent; use the Hedera and Circle faucets, or ask again in 24 h" }, 502);
        return c.json({ error: "the transfer did not go through; nothing was sent, try again later" }, 502);
      }
      // Unknown: it may have gone through. Written down (I12) as pending, under its transaction id.
      const txId = error instanceof TransferError && error.txId !== null ? error.txId : "unknown";
      await deps.store.appendServed({ address: to, account: null, hbar: formatHbar(options.tinybars), usdc: formatUsdc(options.usdc, { minFractionDigits: 2 }), usdcBaseUnits: options.usdc.toString(), txId, funder: transfer.funder, at: new Date(t).toISOString(), status: "pending" });
      return c.json({ error: "the transfer's outcome is unknown; it is counted, check your balance in a minute" }, 502);
    }
    const hbar = formatHbar(options.tinybars);
    const usdc = formatUsdc(options.usdc, { minFractionDigits: 2 });
    await deps.store.appendServed({ address: to, account: result.account, hbar, usdc, usdcBaseUnits: options.usdc.toString(), txId: result.txId, funder: transfer.funder, at: new Date(t).toISOString(), status: "sent" });
    return c.json({ ...(result.account ? { account: result.account } : {}), funder: transfer.funder, hbar, usdc, transaction: result.txId, note: "demo credit: funded by us, never counted as external revenue" });
  });

  return app;
}
