/**
 * The launch relay (JB, 5/12): the Chat page's visitor launches an online agent with a browser
 * wallet (EIP-1193: MetaMask on Hedera testnet). The wallet does the EVM steps itself (the vault, its
 * tokens, the allowances, the agent's HBAR, `registerAgent`); it cannot create an HCS topic nor post
 * to one, and the browser never calls the fleet host's Phala URL (the site's policy). This relay does
 * those parts with the demo account, on our origin (`/demo-runner/launch/*`), and it can forge none
 * of the owner's words:
 *
 * - `GET /launch/health`: public values (configured parts, the fleet host's address as its
 *   attestation says it and the AI model its `/health` names, the caps). The browser checks that address on `EnclaveRegistry` itself.
 * - `POST /launch/topic` `{ ownerAccount, expiresAt, signature }`: creates `orders-<agent>` for the
 *   owner, with the demo account's submit key and the memo `<name> orders <ownerAccount>`. The
 *   request is signed by the owner (EIP-191 over the canonical JSON of `{ domain:
 *   "fleet-relay-topic/v1", ownerAccount, expiresAt }`, 10 minutes at most, used once), recovered to
 *   the EVM address of the ECDSA key the mirror node shows for the account. Caps: per owner per
 *   hour, and all owners per hour (each topic costs the demo account about 0.01 USD).
 * - `POST /launch/order` `{ ordersTopic, message }`: posts an owner-signed order (`message` = the
 *   order plus its `ownerSig`, `enclave/fleet-host/src/host/orderAuth.ts`) on a topic this relay
 *   created for that owner. Checked here first (the order's schema, the expiry, a new nonce, the
 *   signature of the owner's key), checked again by the host, which applies only the owner's.
 * - `POST /launch/sealed`: sealed bytes (HPKE to the fleet host's admitted key, sealed in the
 *   browser), forwarded as they are to `<fleet host>/sealed/v1`; the answer returned as it is. The
 *   launch inside is signed by the owner (the host checks it), so this relay cannot make one up, and
 *   it cannot read the strategy. Caps per client and per hour.
 *
 * Nothing is logged per request; errors are fixed short texts.
 */
import { limitKeyOf } from "@am/faucet";
import { BRAND, canonicalJsonBytes, isEntityId, keccak256CanonicalJson, OrderMessageSchema } from "@am/sdk";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Context } from "hono";
import { recoverMessageAddress, type Hex } from "viem";
import { z } from "zod";

export const RELAY_TOPIC_DOMAIN = "fleet-relay-topic/v1";
/** The host's domain for an owner-signed order (`enclave/fleet-host/src/host/orderAuth.ts`); a test pins the same bytes. */
export const ORDER_AUTH_DOMAIN = "fleet-order/v1";
export const TOPIC_REQUEST_MAX_VALIDITY_SECONDS = 600;
/** The host's own bound (`ORDER_AUTH_MAX_VALIDITY_SECONDS`): an order expiring later would be ignored there. */
export const ORDER_MAX_VALIDITY_SECONDS = 3600;
/** The largest sealed launch or activation forwarded (the host's envelope limit is 64 KB). */
export const LAUNCH_SEALED_MAX = 64 * 1024;
/** The host may wait for the vault and `set-rules` (30 s each) and the funding (60 s). */
export const LAUNCH_RELAY_TIMEOUT_MS = 150_000;
const HOUR_MS = 3_600_000;
const MAX_CLIENTS = 10_000;

/** The key the mirror node shows for an account (the fleet host's `OwnerAccountKey`). */
export type OwnerAccountKey = { keyType: "ecdsa" | "ed25519" | "other"; publicKey: string | null; evmAddress: string | null };

export type LaunchCaps = {
  /** Orders topics one owner may have created per hour. */
  topicsPerOwnerHour: number;
  /** Orders topics per hour, all owners together. */
  topicsPerHour: number;
  /** Orders posted per topic per hour. */
  ordersPerTopicHour: number;
  /** Sealed launches and activations per client per hour (an IPv6 client counted by its /64). */
  sealedPerClientHour: number;
  /** Sealed launches and activations per hour, all clients. */
  sealedPerHour: number;
};
export const DEFAULT_LAUNCH_CAPS: LaunchCaps = { topicsPerOwnerHour: 3, topicsPerHour: 20, ordersPerTopicHour: 30, sealedPerClientHour: 30, sealedPerHour: 200 };

export type RelayHcs = {
  /** A topic whose only submit key is the demo account's key. */
  createTopic(memo: string): Promise<{ topicId: string; txId: string }>;
  submit(topicId: string, message: Uint8Array): Promise<{ txId: string }>;
};

export type LaunchRelayDeps = {
  /** Null while the demo account is not configured: `/topic` and `/order` answer 503. */
  hcs: RelayHcs | null;
  /** The account's key on the mirror node; null when the account does not exist. */
  ownerKey(accountId: string): Promise<OwnerAccountKey | null>;
  /** The EVM address of a compressed secp256k1 key (`02…`/`03…`), lowercase; null if malformed. */
  ecdsaAddress(publicKey: string): string | null;
  /**
   * The owner a topic was created for by this relay, read on the mirror node (after a restart): the
   * memo `<name> orders <account>` and the demo account's key as its submit key; null otherwise.
   */
  topicOwner?: (topicId: string) => Promise<string | null>;
  /** The fleet host's public URL; null: `/sealed` answers 503. */
  fleetHostUrl: string | null;
  fetch: typeof globalThis.fetch;
  clientKey: (c: Context) => string;
  now?: () => number;
  caps?: Partial<LaunchCaps>;
};

export function topicRequestMessage(ownerAccount: string, expiresAt: number): Uint8Array {
  return canonicalJsonBytes({ domain: RELAY_TOPIC_DOMAIN, ownerAccount, expiresAt });
}

/** The bytes an owner signs for one order (the host's `orderAuthMessage`). */
export function orderAuthMessage(ordersTopic: string, nonce: string, expiresAt: number, order: Record<string, unknown>): Uint8Array {
  return canonicalJsonBytes({ domain: ORDER_AUTH_DOMAIN, ordersTopic, nonce, expiresAt, order });
}

/** The memo of an orders topic this relay creates (100 characters at most on Hedera). */
export function ordersTopicMemo(ownerAccount: string): string {
  return `${BRAND.name} orders ${ownerAccount}`;
}

/** The owner a memo of `ordersTopicMemo` names, or null. */
export function ownerOfMemo(memo: string): string | null {
  const prefix = `${BRAND.name} orders `;
  if (!memo.startsWith(prefix)) return null;
  const account = memo.slice(prefix.length);
  return isEntityId(account) ? account : null;
}

const TopicRequestSchema = z.strictObject({
  ownerAccount: z.string().refine(isEntityId, "an account id like 0.0.1234"),
  expiresAt: z.number().int().positive(),
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});

const OwnerSigSchema = z.strictObject({
  v: z.literal(1),
  nonce: z.string().regex(/^0x[0-9a-f]{32,64}$/),
  expiresAt: z.number().int().positive(),
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});

const OrderRequestSchema = z.strictObject({
  ordersTopic: z.string().refine(isEntityId, "a topic id like 0.0.1234"),
  message: z.record(z.string(), z.unknown()),
});

class Refusal extends Error {
  readonly status: 400 | 401 | 404 | 409 | 429 | 502 | 503 | 504;
  readonly retryAfter: number | null;
  constructor(status: Refusal["status"], message: string, retryAfter: number | null = null) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** Events in the last hour, per key; a full table refuses new keys (bounded memory, fails closed). */
function hourly(now: () => number) {
  const map = new Map<string, number[]>();
  return {
    /** Seconds to wait when `key` already has `max` events this hour; null when there is room. */
    wait(key: string, max: number): number | null {
      const t = now();
      const list = (map.get(key) ?? []).filter((at) => t - at < HOUR_MS);
      if (list.length === 0) map.delete(key);
      else map.set(key, list);
      if (list.length === 0 && map.size >= MAX_CLIENTS) return 60;
      return list.length >= max ? Math.max(1, Math.ceil((list[0]! + HOUR_MS - t) / 1000)) : null;
    },
    add(key: string): void {
      const list = map.get(key) ?? [];
      list.push(now());
      map.set(key, list);
    },
    remove(key: string): void {
      const list = map.get(key);
      if (list) list.pop();
    },
  };
}

async function recover(message: Uint8Array, signature: string): Promise<string | null> {
  try {
    return (await recoverMessageAddress({ message: { raw: message }, signature: signature as Hex })).toLowerCase();
  } catch {
    return null;
  }
}

export function createLaunchRoutes(deps: LaunchRelayDeps): Hono {
  const now = deps.now ?? (() => Date.now());
  const nowS = () => Math.floor(now() / 1000);
  const caps: LaunchCaps = { ...DEFAULT_LAUNCH_CAPS, ...(deps.caps ?? {}) };
  const topicsByOwner = hourly(now);
  const topicsAll = hourly(now);
  const ordersByTopic = hourly(now);
  const sealedByClient = hourly(now);
  const sealedAll = hourly(now);
  /** Topic requests and orders already used, until they expire. */
  const usedTopicRequests = new Map<string, number>();
  const usedNonces = new Map<string, number>();
  /** Topics this relay created, and for whom. */
  const topicOwners = new Map<string, string>();
  let hostAddress: { address: string; aiModel: string | null; at: number } | null = null;
  const app = new Hono();

  const forget = (map: Map<string, number>) => {
    const t = nowS();
    for (const [k, until] of map) if (until < t) map.delete(k);
  };

  /** The EVM address of the account's current ECDSA key (what a browser wallet signs with). */
  async function walletOf(accountId: string): Promise<string> {
    let key: OwnerAccountKey | null;
    try {
      key = await deps.ownerKey(accountId);
    } catch {
      throw new Refusal(502, "the owner account cannot be read on the mirror node now");
    }
    if (key === null) throw new Refusal(404, "this account does not exist on Hedera testnet");
    if (key.keyType !== "ecdsa" || key.publicKey === null) throw new Refusal(401, "this account has no single ECDSA key: a browser wallet cannot sign for it");
    const address = deps.ecdsaAddress(key.publicKey);
    if (address === null) throw new Refusal(401, "this account's key cannot be read");
    return address;
  }

  async function ownerOfTopic(topicId: string): Promise<string> {
    const known = topicOwners.get(topicId);
    if (known !== undefined) return known;
    let owner: string | null = null;
    try {
      owner = deps.topicOwner ? await deps.topicOwner(topicId) : null;
    } catch {
      throw new Refusal(502, "the topic cannot be read on the mirror node now");
    }
    if (owner === null) throw new Refusal(404, "this relay did not create that orders topic");
    if (topicOwners.size >= MAX_CLIENTS) topicOwners.delete(topicOwners.keys().next().value!);
    topicOwners.set(topicId, owner);
    return owner;
  }

  const answer = (c: Context, e: unknown) => {
    if (e instanceof Refusal) {
      if (e.retryAfter !== null) c.header("Retry-After", String(e.retryAfter));
      return c.json({ error: e.message }, e.status);
    }
    return c.json({ error: "the relay failed" }, 502);
  };

  /** The host's address (its attestation) and the one AI model it buys (its `/health`), for 5 minutes. */
  async function readHost(): Promise<{ address: string; aiModel: string | null } | null> {
    if (deps.fleetHostUrl === null) return null;
    if (hostAddress !== null && now() - hostAddress.at < 5 * 60_000) return hostAddress;
    try {
      const r = await deps.fetch(`${deps.fleetHostUrl}/attestation`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      const doc = r.ok ? ((await r.json()) as { address?: unknown; role?: unknown }) : null;
      if (doc?.role !== "fleet-host" || typeof doc.address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(doc.address)) return null;
      let aiModel: string | null = null;
      try {
        const h = await deps.fetch(`${deps.fleetHostUrl}/health`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
        const health = h.ok ? ((await h.json()) as { aiModel?: unknown }) : null;
        aiModel = typeof health?.aiModel === "string" && /^[a-z0-9][a-z0-9._/-]{0,99}$/i.test(health.aiModel) ? health.aiModel : null;
      } catch {
        aiModel = null;
      }
      hostAddress = { address: doc.address.toLowerCase(), aiModel, at: now() };
      return hostAddress;
    } catch {
      return null;
    }
  }

  app.get("/health", async (c) => {
    const host = await readHost();
    return c.json({
      ok: true,
      configured: { topics: deps.hcs !== null, host: deps.fleetHostUrl !== null },
      host: host === null ? null : { address: host.address, role: "fleet-host", aiModel: host.aiModel },
      caps,
    });
  });

  app.post("/topic", bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "body too large" }, 413) }), async (c) => {
    try {
      if (deps.hcs === null) throw new Refusal(503, "the launch relay is not configured");
      const parsed = TopicRequestSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new Refusal(400, "expected { ownerAccount, expiresAt, signature }");
      const { ownerAccount, expiresAt, signature } = parsed.data;
      const t = nowS();
      if (expiresAt <= t) throw new Refusal(401, "this request's signature has expired: sign again");
      if (expiresAt > t + TOPIC_REQUEST_MAX_VALIDITY_SECONDS) throw new Refusal(401, "this request is signed for too long (10 minutes at most)");
      const id = keccak256CanonicalJson({ domain: RELAY_TOPIC_DOMAIN, ownerAccount, expiresAt });
      forget(usedTopicRequests);
      if (usedTopicRequests.has(id)) throw new Refusal(409, "this signed request was already used: sign again");
      // The caps before any read (a refused request costs no mirror-node read).
      const ownerWait = topicsByOwner.wait(ownerAccount, caps.topicsPerOwnerHour);
      if (ownerWait !== null) throw new Refusal(429, "this account created its orders topics for this hour", ownerWait);
      const allWait = topicsAll.wait("all", caps.topicsPerHour);
      if (allWait !== null) throw new Refusal(429, "the relay's orders topics for this hour are used up: try again later", allWait);
      const wallet = await walletOf(ownerAccount);
      if ((await recover(topicRequestMessage(ownerAccount, expiresAt), signature)) !== wallet) {
        throw new Refusal(401, "this request is not signed by the wallet of that account");
      }
      // Claimed before the await: concurrent requests see it.
      if (usedTopicRequests.has(id)) throw new Refusal(409, "this signed request was already used: sign again");
      usedTopicRequests.set(id, expiresAt);
      topicsByOwner.add(ownerAccount);
      topicsAll.add("all");
      const memo = ordersTopicMemo(ownerAccount);
      let created: { topicId: string; txId: string };
      try {
        created = await deps.hcs.createTopic(memo);
      } catch {
        topicsByOwner.remove(ownerAccount);
        topicsAll.remove("all");
        throw new Refusal(502, "the orders topic could not be created on Hedera now");
      }
      if (topicOwners.size >= MAX_CLIENTS) topicOwners.delete(topicOwners.keys().next().value!);
      topicOwners.set(created.topicId, ownerAccount);
      return c.json({ topicId: created.topicId, txId: created.txId, memo, ownerAccount }, 201);
    } catch (e) {
      return answer(c, e);
    }
  });

  app.post("/order", bodyLimit({ maxSize: 12 * 1024, onError: (c) => c.json({ error: "body too large" }, 413) }), async (c) => {
    try {
      if (deps.hcs === null) throw new Refusal(503, "the launch relay is not configured");
      const parsed = OrderRequestSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new Refusal(400, "expected { ordersTopic, message }");
      const { ordersTopic, message } = parsed.data;
      const { ownerSig: rawSig, ...order } = message;
      const sig = OwnerSigSchema.safeParse(rawSig);
      if (!sig.success) throw new Refusal(400, "the order carries no ownerSig { v, nonce, expiresAt, signature }");
      if (!OrderMessageSchema.safeParse(order).success) throw new Refusal(400, "this is not an order");
      const t = nowS();
      if (sig.data.expiresAt <= t) throw new Refusal(401, "this order's signature has expired: sign again");
      if (sig.data.expiresAt > t + ORDER_MAX_VALIDITY_SECONDS) throw new Refusal(401, "this order is signed for too long (1 hour at most)");
      forget(usedNonces);
      const nonceKey = `${ordersTopic}|${sig.data.nonce}`;
      if (usedNonces.has(nonceKey)) throw new Refusal(409, "this signed order was already posted");
      const wait = ordersByTopic.wait(ordersTopic, caps.ordersPerTopicHour);
      if (wait !== null) throw new Refusal(429, "this topic's orders for this hour are used up", wait);
      const owner = await ownerOfTopic(ordersTopic);
      const wallet = await walletOf(owner);
      let signed: Uint8Array;
      try {
        signed = orderAuthMessage(ordersTopic, sig.data.nonce, sig.data.expiresAt, order);
      } catch {
        throw new Refusal(400, "this order cannot be written as canonical JSON");
      }
      if ((await recover(signed, sig.data.signature)) !== wallet) throw new Refusal(401, "this order is not signed by the wallet of the topic's owner");
      if (usedNonces.has(nonceKey)) throw new Refusal(409, "this signed order was already posted");
      usedNonces.set(nonceKey, sig.data.expiresAt);
      ordersByTopic.add(ordersTopic);
      try {
        const sent = await deps.hcs.submit(ordersTopic, canonicalJsonBytes({ ...order, ownerSig: sig.data }));
        return c.json({ ordersTopic, txId: sent.txId }, 200);
      } catch {
        usedNonces.delete(nonceKey);
        ordersByTopic.remove(ordersTopic);
        throw new Refusal(502, "the order could not be posted on Hedera now");
      }
    } catch (e) {
      return answer(c, e);
    }
  });

  app.post("/sealed", bodyLimit({ maxSize: LAUNCH_SEALED_MAX, onError: (c) => c.json({ error: "body too large" }, 413) }), async (c) => {
    try {
      if (deps.fleetHostUrl === null) throw new Refusal(503, "the launch relay has no fleet host");
      const client = limitKeyOf(deps.clientKey(c));
      const clientWait = sealedByClient.wait(client, caps.sealedPerClientHour);
      if (clientWait !== null) throw new Refusal(429, "too many launches from this visitor this hour", clientWait);
      const allWait = sealedAll.wait("all", caps.sealedPerHour);
      if (allWait !== null) throw new Refusal(429, "the relay's launches for this hour are used up: try again later", allWait);
      const body = new Uint8Array(await c.req.arrayBuffer());
      if (body.length < 32) throw new Refusal(400, "expected sealed bytes");
      sealedByClient.add(client);
      sealedAll.add("all");
      let r: Response;
      try {
        r = await deps.fetch(`${deps.fleetHostUrl}/sealed/v1`, {
          method: "POST",
          headers: { "content-type": "application/octet-stream" },
          body,
          signal: AbortSignal.timeout(LAUNCH_RELAY_TIMEOUT_MS),
        });
      } catch (e) {
        throw (e as { name?: string } | null)?.name === "TimeoutError" ? new Refusal(504, "the fleet host did not answer in time") : new Refusal(503, "the fleet host cannot be reached now");
      }
      const bytes = new Uint8Array(await r.arrayBuffer());
      const headers: Record<string, string> = { "content-type": r.headers.get("content-type") ?? "application/octet-stream" };
      const retry = r.headers.get("retry-after");
      if (retry !== null) headers["retry-after"] = retry;
      return new Response(bytes, { status: r.status, headers });
    } catch (e) {
      return answer(c, e);
    }
  });

  return app;
}
