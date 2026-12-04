/**
 * Offline fakes: an x402 paywall, a signer that records whether it signed, a chain world for
 * the admission and payTo reads, and a sealed machine (the gateway or a skill gate) that
 * speaks the wire format of COMMON.md.
 */
import {
  BRAND,
  DEFAULT_HPKE_INFO,
  buildReceipt,
  canonicalJson,
  generateHpkeKeyPair,
  hashBody,
  openRequest,
  signReceipt,
  signedReceiptToJson,
  type HpkeKeyPair,
} from "@am/sdk";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { ClientHederaSigner } from "@x402/hedera";
import { bytesToHex, keccak256, recoverMessageAddress, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { vi } from "vitest";
import type { ChainReads, SkillOnChain } from "../src/chain.ts";
import { testSecret } from "./helpers.ts";

export const PAYER_ACCOUNT = "0.0.7019200";
export const FEE_PAYER = "0.0.5000";

/** A signer that never touches a network and records each signature. */
export function fakeSigner(accountId = PAYER_ACCOUNT) {
  const sign = vi.fn(async () => Buffer.from("signed transfer").toString("base64"));
  const signer: ClientHederaSigner = { accountId, createPartiallySignedTransferTransaction: sign };
  return { signer, sign };
}

export type Offer = { amount: string; payTo: string; asset?: string; network?: string; scheme?: string };

export function paymentRequiredHeader(url: string, offer: Offer): string {
  return encodePaymentRequiredHeader({
    x402Version: 2,
    resource: { url, description: "test resource", mimeType: "application/json" },
    accepts: [
      {
        scheme: offer.scheme ?? "exact",
        network: (offer.network ?? "hedera:testnet") as `${string}:${string}`,
        asset: offer.asset ?? "0.0.429274",
        amount: offer.amount,
        payTo: offer.payTo,
        maxTimeoutSeconds: 60,
        extra: { feePayer: FEE_PAYER },
      },
    ],
  });
}

export function settledHeader(transaction = "0.0.7019200@1796900000.123456789"): string {
  return encodePaymentResponseHeader({ success: true, transaction, network: "hedera:testnet", payer: PAYER_ACCOUNT });
}

/** True when the request carries an x402 payment. */
export function paymentOf(request: Request): unknown | null {
  const header = request.headers.get("PAYMENT-SIGNATURE") ?? request.headers.get("X-PAYMENT");
  return header === null ? null : decodePaymentSignatureHeader(header);
}

/** A paid endpoint: 402 until paid, then `body`. */
export function paywall(offer: Offer, body: unknown) {
  const calls = { unpaid: 0, paid: 0 };
  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (paymentOf(request) === null) {
      calls.unpaid++;
      return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": paymentRequiredHeader(request.url, offer), "content-type": "application/json" } });
    }
    calls.paid++;
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", "PAYMENT-RESPONSE": settledHeader() } });
  };
  return { fetchFn: fetchFn as typeof globalThis.fetch, calls };
}

// ---------------------------------------------------------------- the chain world

export const GATEWAY_ACCOUNT = "0.0.7019010";
export const GATEWAY_AGENT_ID = "212";
export const SKILL_ACCOUNT = "0.0.7019020";
export const SKILL_AGENT_ID = "213";

export type Machine = {
  role: string;
  account: string;
  agentId: string;
  signer: ReturnType<typeof privateKeyToAccount>;
  address: `0x${string}`;
  hpke: HpkeKeyPair;
  hpkePublicHex: `0x${string}`;
};

export async function makeMachine(label: string, role: string, account: string, agentId: string): Promise<Machine> {
  const signer = privateKeyToAccount(testSecret(label));
  const hpke = await generateHpkeKeyPair();
  return { role, account, agentId, signer, address: signer.address.toLowerCase() as `0x${string}`, hpke, hpkePublicHex: bytesToHex(hpke.publicKey) };
}

export type World = {
  admitted: Map<string, { role: string; hpke: `0x${string}`; expiresAt: number }>;
  accounts: Map<string, string>;
  agentWallets: Map<string, string>;
  skills: Map<string, SkillOnChain>;
  usedReceipts: Set<string>;
  /** `ReceiptVotes` deployments' links (`successor`, `previous`) by lowercase address; absent: none. */
  voteLinks: Map<string, { successor: `0x${string}` | null; previous: `0x${string}` | null }>;
  calls: string[];
};

export function emptyWorld(): World {
  return { admitted: new Map(), accounts: new Map(), agentWallets: new Map(), skills: new Map(), usedReceipts: new Set(), voteLinks: new Map(), calls: [] };
}

/** Registers a machine: its account, its ERC-8004 agent wallet, and (unless `admitted: false`) its admission. */
export function addMachine(world: World, machine: Machine, options: { admitted?: boolean; expiresAt?: number } = {}): void {
  world.accounts.set(machine.account, machine.address);
  world.agentWallets.set(machine.agentId, machine.address);
  if (options.admitted !== false) {
    world.admitted.set(`${machine.address}|${machine.role}`, { role: machine.role, hpke: machine.hpkePublicHex, expiresAt: options.expiresAt ?? 4_102_444_800 });
  }
}

export function fakeChain(world: World): ChainReads {
  return {
    chainId: async () => 296,
    evmAddressOf: async (accountId) => {
      world.calls.push(`evmAddressOf ${accountId}`);
      return world.accounts.get(accountId) ?? null;
    },
    isAdmitted: async (address, role) => {
      world.calls.push(`isAdmitted ${address} ${role}`);
      const a = world.admitted.get(`${address.toLowerCase()}|${role}`);
      return a !== undefined && a.expiresAt * 1000 > Date.now();
    },
    agentWalletOf: async (agentId) => world.agentWallets.get(agentId.toString()) ?? null,
    admissionOf: async (address, role) => {
      const a = world.admitted.get(`${address.toLowerCase()}|${role}`);
      return a === undefined ? null : { hpkeKey: a.hpke, admittedAt: 1_796_900_000, expiresAt: a.expiresAt };
    },
    skillLatest: async (id) => world.skills.get(id) ?? null,
    skillGet: async (id, version) => {
      const s = world.skills.get(id);
      return s !== undefined && s.version === version ? s : null;
    },
    receiptUsed: async (hash, at) => {
      world.calls.push(`receiptUsed ${hash}${at === undefined ? "" : ` at ${at.toLowerCase()}`}`);
      return world.usedReceipts.has(hash);
    },
    averageRatingX100: async () => 0n,
    receiptVotesLinks: async (address) => {
      world.calls.push(`receiptVotesLinks ${address.toLowerCase()}`);
      return world.voteLinks.get(address.toLowerCase()) ?? { successor: null, previous: null };
    },
  };
}

// ---------------------------------------------------------------- a sealed machine

export type SealedCall = { path: string; body: unknown; headers: Record<string, string>; plaintext: string };

export type MachineBehaviour = {
  /** The inner response body for a call (default: echo). */
  respond?: (call: SealedCall) => { status?: number; body: unknown };
  /** An x402 offer: the sealed endpoint answers 402 until paid (skills). */
  offer?: Offer;
  /** The payer's EVM address written in receipts. */
  payer: string;
  /** Amount written in receipts (base units). */
  amount?: string;
  /** Tamper with the receipt (tests of the receipt check). */
  tamperReceipt?: (receipt: Record<string, unknown>) => void;
  /** `/model-attestation` body; default: a valid one signed by the machine. */
  modelAttestation?: (machine: Machine) => Promise<unknown>;
  /** Credit packs (gateway): the x402 offer of `POST /v1/credits`. */
  creditOffer?: Offer;
  /** Skill version written in receipts. */
  skillVersion?: string;
};

export type MachineLog = {
  requests: Array<{ method: string; path: string; bytes: number }>;
  sealedCalls: SealedCall[];
  /** For each sealed call with a credit proof: did it recover to the payer? */
  proofs: boolean[];
};

/** A credit token in the gateway's form: base64url of its JSON (with the pack id), a dot, a signature. */
export function creditToken(n: number): string {
  return `${Buffer.from(JSON.stringify({ v: 1, id: n.toString(16).padStart(32, "0") })).toString("base64url")}.0x${"00".repeat(65)}`;
}

const AAD = new TextEncoder().encode("POST /sealed/v1");

/** A valid `/model-attestation`, signed by the machine over the canonical JSON of the other fields (EIP-191). */
export async function signedModelAttestation(machine: Machine, overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const fields: Record<string, unknown> = {
    v: 1,
    provider: "redpill",
    model: "deepseek/deepseek-v4.1-flash-1017",
    verifiedAt: new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
    reportHash: keccak256(toBytes("report")),
    verifier: "@phala/aci-verifier@0.11.1",
    ok: true,
    ...overrides,
  };
  const signature = await machine.signer.signMessage({ message: canonicalJson(fields) });
  return { ...fields, signature };
}

/** Serves `/attestation`, `/model-attestation`, `/v1/credits` (gateway) and `/sealed/v1` for one machine. */
export function sealedMachine(machine: Machine, baseUrl: string, behaviour: MachineBehaviour) {
  const log: MachineLog = { requests: [], sealedCalls: [], proofs: [] };
  let creditCount = 0;
  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const raw = new Uint8Array(await request.clone().arrayBuffer());
    log.requests.push({ method: request.method, path: url.pathname, bytes: raw.length });
    if (!request.url.startsWith(baseUrl)) return new Response("not found", { status: 404 });

    if (request.method === "GET" && url.pathname === "/attestation") {
      return Response.json({
        v: 1,
        role: machine.role,
        address: machine.address,
        hpkePublicKey: machine.hpkePublicHex,
        reportData: `0x${"00".repeat(32)}`,
        quote: "0x00",
        eventLog: [],
        composeHash: `0x${"00".repeat(32)}`,
        dstack: "0.6.6",
        erc8004: { agentId: machine.agentId },
        ledgerTopic: null,
        version: "test",
      });
    }
    if (request.method === "GET" && url.pathname === "/model-attestation") {
      return Response.json(await (behaviour.modelAttestation ?? signedModelAttestation)(machine));
    }
    if (request.method === "POST" && url.pathname === "/v1/credits") {
      const offer = behaviour.creditOffer;
      if (offer !== undefined && paymentOf(request) === null) {
        return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": paymentRequiredHeader(request.url, offer) } });
      }
      creditCount++;
      const body = JSON.parse(new TextDecoder().decode(raw)) as { model: string };
      return new Response(
        JSON.stringify({ token: creditToken(creditCount), requests: 10, model: body.model, payer: behaviour.payer, expiresAt: new Date(Date.now() + 86_400_000).toISOString() }),
        { status: 200, headers: { "content-type": "application/json", "PAYMENT-RESPONSE": settledHeader() } },
      );
    }
    if (request.method === "POST" && url.pathname === "/sealed/v1") {
      if (behaviour.offer !== undefined && paymentOf(request) === null) {
        return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": paymentRequiredHeader(request.url, behaviour.offer) } });
      }
      let opened;
      try {
        opened = await openRequest(machine.hpke, raw, { info: DEFAULT_HPKE_INFO, aad: AAD });
      } catch {
        return new Response("cannot open", { status: 400 });
      }
      const plaintext = new TextDecoder().decode(opened.plaintext);
      const inner = JSON.parse(plaintext) as { v: number; method: string; path: string; headers: Record<string, string>; body: unknown };
      const call: SealedCall = { path: inner.path, body: inner.body, headers: inner.headers, plaintext };
      log.sealedCalls.push(call);
      const proof = inner.headers["x-credit-proof"];
      const token = inner.headers["x-credit-token"];
      if (proof !== undefined && token !== undefined) {
        const id = JSON.parse(Buffer.from(token.slice(0, token.lastIndexOf(".")), "base64url").toString("utf8")).id as string;
        const message = `${BRAND.name} credit v1\n${id}\n${hashBody(JSON.stringify(inner.body ?? null))}`;
        const signer = await recoverMessageAddress({ message, signature: proof as Hex });
        log.proofs.push(signer.toLowerCase() === behaviour.payer.toLowerCase());
      }
      const answer = behaviour.respond?.(call) ?? { body: { echo: inner.body } };
      const responseBody = answer.body;
      const receipt = buildReceipt({
        role: machine.role,
        skillVersion: machine.role === "inference" ? "" : (behaviour.skillVersion ?? "1.0.0"),
        payer: behaviour.payer,
        amount: behaviour.amount ?? "15000",
        payment: "credit:test-credit-1",
        requestHash: hashBody(opened.plaintext),
        responseHash: hashBody(JSON.stringify(responseBody)),
      });
      const tampered = { ...receipt } as Record<string, unknown>;
      behaviour.tamperReceipt?.(tampered);
      const signed = await signReceipt(receipt, machine.signer);
      const signedJson = JSON.parse(signedReceiptToJson(signed)) as Record<string, unknown>;
      if (behaviour.tamperReceipt) signedJson.receipt = tampered;
      // As the enclave kit does: an error answer is not paid and carries no receipt.
      const status = answer.status ?? 200;
      const innerResponse = { v: 1, status, headers: { "content-type": "application/json" }, body: responseBody, receipt: status >= 400 ? null : signedJson };
      const sealed = await opened.sealResponse(new TextEncoder().encode(JSON.stringify(innerResponse)));
      // Settled only after a successful run (the kit's order): no settlement header on an error answer.
      const outerHeaders: Record<string, string> = { "content-type": "application/octet-stream" };
      if (status < 400) outerHeaders["PAYMENT-RESPONSE"] = settledHeader();
      return new Response(sealed, { status: 200, headers: outerHeaders });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetchFn: fetchFn as typeof globalThis.fetch, log };
}

/** Routes requests by URL prefix to several fakes. */
export function router(routes: Array<[string, typeof globalThis.fetch]>): typeof globalThis.fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    for (const [prefix, handler] of routes) if (url.startsWith(prefix)) return handler(input, init);
    return new Response("no route", { status: 404 });
  }) as typeof globalThis.fetch;
}

export const hex = (value: string): Hex => value as Hex;
