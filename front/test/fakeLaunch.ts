// The fake world of a browser launch, shared by test/launch.test.ts and test/chatlaunch.test.tsx: a fake EIP-1193 wallet
// (a viem key: its signatures are real), a fake launch relay and a fake fleet host behind it (it really opens the HPKE
// envelope, checks the owner's EIP-191 launch signature and signs a real birth certificate), and the public mirror node
// (the owner's account, and its balances for the Chat's plan card).
import { expect } from "vitest";
import {
  DEFAULT_HPKE_INFO,
  HEDERA_TESTNET_EXTERNAL,
  buildBirthCertificate,
  canonicalJsonBytes,
  deriveHpkeKeyPair,
  openRequest,
  signBirthCertificate,
} from "@am/sdk";
import { bytesToHex, decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, keccak256, recoverMessageAddress, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { FACTORY_ABI, QUOTE_ABI, launchAuthMessage, orderAuthMessage, topicRequestMessage, type LaunchDeps } from "@/lib/launch";
import { MIRROR_NODE, type Eip1193 } from "@/lib/wallet";

export const NOW = 1_796_319_600_000;
export const owner = privateKeyToAccount(keccak256(toBytes("browser launch test: owner")));
export const OWNER = owner.address.toLowerCase() as `0x${string}`;
export const ACCOUNT = "0.0.7020100";
export const hostKey = privateKeyToAccount(keccak256(toBytes("browser launch test: host")));
export const HOST = hostKey.address.toLowerCase() as `0x${string}`;
export const AGENT = "0x00000000000000000000000000000000000a6e17";
export const VAULT = "0x000000000000000000000000000000000000b10b";
export const FACTORY = "0x00000000000000000000000000000000000fac70";
export const REGISTRY = "0x00000000000000000000000000000000006b1a01";
export const TOPIC = "0.0.9000";

export type Sent = { to: string; data?: string; value?: string; gas?: string };

export type WorldOptions = {
  rejectSign?: number;
  revertTo?: string;
  hostModel?: string;
  /** The relay without a fleet host (`configured.host: false`, `host: null`). */
  noHost?: boolean;
  /** The owner's balances on the mirror node: tinybars and token units; absent: 100 HBAR and no token. */
  balances?: { hbar: number; tokens?: Record<string, number> };
  /** The host has no room for this owner (`/health?owner=`): its reason. */
  full?: string;
  /** The relay's clock minus the test's, in seconds. */
  serverSkew?: number;
  /** The born agent as the host sees it (`GET /agents/<address>`): its phase, or "unknown" (forgotten). Default born. */
  phase?: string | (() => string);
  /** The agent once activated, as the host sees it before `registerAgent`: its phase, or "unknown" (the host restarted). Default active. */
  phaseAfterActivation?: string | (() => string);
  /** The host's activation refuses: the agent expired. */
  activateExpired?: boolean;
  /** The agent's `activateBefore` (default: two days after NOW). */
  activateBefore?: string;
  /** No receipt yet for a transaction to this address (mutable: a test clears it, then resumes). */
  pendingTo?: string;
  /** Tokens (0.0.x) the owner's account is not associated with: the mirror node's token relationship is empty until `associate()`. */
  unassociated?: string[];
};

export async function world(options: WorldOptions = {}) {
  const hpke = await deriveHpkeKeyPair(toBytes(keccak256(toBytes("browser launch test: hpke"))));
  const sent: Sent[] = [];
  const receipts = new Map<string, unknown>();
  const notAssociated = new Set(options.unassociated ?? []);
  const txOf = new Map<string, Sent>();
  const signed: string[] = [];
  const orders: Array<Record<string, unknown>> = [];
  const hostCalls: Array<{ path: string; body: Record<string, unknown> | undefined }> = [];
  const healthCalls: string[] = [];
  let signCount = 0;
  /** Whether the agent of the last birth was activated (a new birth is not). */
  let activated = false;
  const pick = (o: string | (() => string) | undefined, fallback: string) => (typeof o === "function" ? o() : (o ?? fallback));

  const wallet: Eip1193 = {
    async request({ method, params }) {
      switch (method) {
        case "eth_requestAccounts":
        case "eth_accounts":
          return [owner.address];
        case "eth_chainId":
          return "0x128";
        case "personal_sign": {
          signCount += 1;
          if (options.rejectSign === signCount) throw Object.assign(new Error("User rejected"), { code: 4001 });
          const [message] = params as [Hex, string];
          signed.push(message);
          return owner.signMessage({ message: { raw: message } });
        }
        case "eth_sendTransaction": {
          const [tx] = params as [Sent];
          sent.push(tx);
          const hash = keccak256(toBytes(`tx ${sent.length}`));
          const logs =
            tx.to === FACTORY
              ? [{ address: FACTORY, topics: encodeEventTopics({ abi: FACTORY_ABI, eventName: "VaultCreated", args: { owner: OWNER, vault: VAULT } }), data: encodeAbiParameters([{ type: "bytes32" }], [`0x${"00".repeat(32)}`]) }]
              : [];
          receipts.set(hash, { status: tx.to === options.revertTo ? "0x0" : "0x1", logs });
          // HIP-719 associate() on a token's EVM address: the account now holds the token; an approval of a token it does not hold reverts.
          const token = Object.values(HEDERA_TESTNET_EXTERNAL).find((t) => typeof t === "object" && t !== null && "address" in t && (t as { address: string }).address === tx.to) as { tokenId: string } | undefined;
          if (token && tx.data === "0x0a754de6") notAssociated.delete(token.tokenId);
          else if (token && notAssociated.has(token.tokenId)) receipts.set(hash, { status: "0x0", logs: [] });
          txOf.set(hash, tx);
          return hash;
        }
        case "eth_getTransactionReceipt": {
          const hash = (params as [string])[0];
          if (options.pendingTo !== undefined && txOf.get(hash)?.to === options.pendingTo) return null;
          return receipts.get(hash) ?? null;
        }
        case "eth_call": {
          const [call] = params as [{ to: string; data: Hex }];
          if (call.to === HEDERA_TESTNET_EXTERNAL.saucerswap.quoterV2.address) {
            const { args } = decodeFunctionData({ abi: QUOTE_ABI, data: call.data });
            return encodeFunctionResult({ abi: QUOTE_ABI, functionName: "quoteExactInput", result: [(args[1] as bigint) * 20n, [], [], 0n] });
          }
          if (call.to === HEDERA_TESTNET_EXTERNAL.saucerswap.routerV1.address) {
            const { args } = decodeFunctionData({ abi: QUOTE_ABI, data: call.data });
            return encodeFunctionResult({ abi: QUOTE_ABI, functionName: "getAmountsOut", result: [args[0] as bigint, (args[0] as bigint) * 16n] as never });
          }
          return "0x";
        }
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
  };

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
    if (url === `${MIRROR_NODE}/api/v1/accounts/${OWNER}?transactions=false`) return json({ account: ACCOUNT, key: { _type: "ECDSA_SECP256K1", key: "02aa" } });
    if (url === `${MIRROR_NODE}/api/v1/accounts/${ACCOUNT}?transactions=false`) {
      const b = options.balances ?? { hbar: 10_000_000_000 };
      return json({ account: ACCOUNT, balance: { balance: b.hbar, tokens: Object.entries(b.tokens ?? {}).map(([token_id, balance]) => ({ token_id, balance })) } });
    }
    const rel = /^https:\/\/[^/]+\/api\/v1\/accounts\/(0\.0\.\d+)\/tokens\?token\.id=(0\.0\.\d+)$/.exec(url);
    if (rel && url.startsWith(MIRROR_NODE)) {
      const token = rel[2]!;
      return json({ tokens: notAssociated.has(token) ? [] : [{ token_id: token, balance: 0 }] });
    }
    if (url === "/demo-runner/launch/health" || url.startsWith("/demo-runner/launch/health?")) {
      healthCalls.push(url);
      const now = NOW / 1000 + (options.serverSkew ?? 0);
      if (options.noHost) return json({ ok: true, now, configured: { topics: true, host: false }, host: null });
      const owner = new URL(url, "https://site.example").searchParams.get("owner");
      const room = owner === null ? {} : { owner: { account: owner, canLaunch: options.full === undefined, code: options.full === undefined ? null : "owner-limit", reason: options.full ?? null } };
      return json({ ok: true, now, configured: { topics: true, host: true }, host: { address: HOST, role: "fleet-host", aiModel: options.hostModel ?? "deepseek/deepseek-v4.1-flash-1017", ...room } });
    }
    if (url === "/demo-runner/launch/topic") {
      const b = JSON.parse(String(init!.body)) as { ownerAccount: string; expiresAt: number; signature: Hex };
      const who = await recoverMessageAddress({ message: { raw: topicRequestMessage(b.ownerAccount, b.expiresAt) }, signature: b.signature });
      if (who.toLowerCase() !== OWNER || b.ownerAccount !== ACCOUNT) return json({ error: "not the owner" }, 401);
      return json({ topicId: TOPIC, txId: "0.0.6001-1796319600-000000001" }, 201);
    }
    if (url === "/demo-runner/launch/order") {
      const b = JSON.parse(String(init!.body)) as { ordersTopic: string; message: Record<string, unknown> };
      const { ownerSig, ...order } = b.message as { ownerSig: { nonce: string; expiresAt: number; signature: Hex } };
      const who = await recoverMessageAddress({ message: { raw: orderAuthMessage(b.ordersTopic, ownerSig.nonce, ownerSig.expiresAt, order) }, signature: ownerSig.signature });
      if (who.toLowerCase() !== OWNER) return json({ error: "not the owner" }, 401);
      orders.push(b.message);
      return json({ ordersTopic: b.ordersTopic, txId: "0.0.6001-1796319600-000000002" });
    }
    if (url === "/demo-runner/launch/sealed") {
      // The fleet host, behind the relay: opens the envelope, checks the owner's signature, answers sealed.
      const opened = await openRequest(hpke, new Uint8Array(init!.body as Uint8Array), { info: DEFAULT_HPKE_INFO, aad: new TextEncoder().encode("POST /sealed/v1") });
      const inner = JSON.parse(new TextDecoder().decode(opened.plaintext)) as { method?: string; path: string; body?: Record<string, unknown> };
      hostCalls.push({ path: inner.path, body: inner.body });
      let answer: unknown;
      if (inner.method === "GET" && /^\/agents\/0x[0-9a-f]{40}$/.test(inner.path)) {
        const phase = activated ? pick(options.phaseAfterActivation, "active") : pick(options.phase, "born");
        answer = phase === "unknown"
          ? { v: 1, status: 404, headers: {}, body: { v: 1, error: { code: "unknown-agent", message: "no agent with this address on this host" } }, receipt: null }
          : { v: 1, status: 200, headers: {}, body: { v: 1, name: "dca-1", address: AGENT, phase }, receipt: null };
      } else if (inner.path.endsWith("/activate") && options.activateExpired) {
        answer = { v: 1, status: 409, headers: {}, body: { v: 1, error: { code: "wrong-phase", message: "the agent was not activated in time; launch it again" } }, receipt: null };
      } else if (inner.path === "/agents") {
        const { auth, ...body } = inner.body as { auth: { scheme: string; host: string; expiresAt: number; signature: Hex } } & Record<string, unknown>;
        const who = await recoverMessageAddress({ message: { raw: launchAuthMessage(body, auth.host, auth.expiresAt) }, signature: auth.signature });
        if (auth.scheme !== "eip191" || who.toLowerCase() !== OWNER || auth.host !== HOST || body.ordersSigned !== true) {
          answer = { v: 1, status: 401, headers: {}, body: { v: 1, error: { code: "unauthorized", message: "not signed by the owner" } }, receipt: null };
        } else {
          const certificate = await signBirthCertificate(
            buildBirthCertificate({ agent: AGENT, owner: OWNER, templateId: String(body.template), rulesHash: keccak256(toBytes(String(body.rulesJson))), vault: VAULT, bornAt: NOW / 1000 }),
            hostKey,
          );
          activated = false;
          answer = { v: 1, status: 201, headers: {}, body: { v: 1, agent: { name: body.name, address: AGENT, phase: "born", certificate, activateBefore: options.activateBefore ?? "2026-12-05T23:30:00Z" } }, receipt: null };
        }
      } else {
        if (inner.path.endsWith("/activate")) activated = true;
        answer = { v: 1, status: 200, headers: {}, body: { v: 1, agent: { name: "dca-1", address: AGENT, account: "0.0.7020300", journalTopic: "0.0.9001", ledgerTopic: "0.0.9002", erc8004AgentId: "212" } }, receipt: null };
      }
      return new Response(await opened.sealResponse(canonicalJsonBytes(answer as never)) as Uint8Array<ArrayBuffer>, { status: 200 });
    }
    return json({ error: "not found" }, 404);
  };

  const deps: LaunchDeps = {
    wallet,
    fetch: fetchFn,
    readAdmission: async (registry, address, role) => {
      expect([registry, address, role]).toEqual([REGISTRY, HOST, "fleet-host"]);
      return { admitted: true, hpkeKey: bytesToHex(hpke.publicKey), expiresAt: NOW / 1000 + 30 * 86_400 };
    },
    registry: REGISTRY,
    factory: FACTORY,
    now: () => NOW,
    sleep: async () => undefined,
    nonce: (() => {
      let n = 0;
      return () => `0x${(++n).toString(16).padStart(32, "0")}`;
    })(),
    receiptTries: 2,
  };
  return { deps, sent, signed, orders, hostCalls, healthCalls };
}
