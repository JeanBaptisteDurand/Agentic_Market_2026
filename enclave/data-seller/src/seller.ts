/**
 * The data seller's routes, on its kit machine (role `data-seller`, spec S6 § 2 ter):
 *
 * - `GET /v1/snapshot` (and `POST`, the same: the bazaar declaration of the kit names POST), paid in
 *   x402 `exact` (Circle USDC `0.0.429274`, 0.02 USDC by default, the `bazaar` extension in every
 *   402) on the request itself, with the kit's `paidClear` (its payment gate and replay guard): the
 *   snapshot is read, signed, then the payment settled, then the receipt signed and one revenue line
 *   written. The receipt rides in the `x-receipt` header (base64url of the sdk's signed receipt JSON).
 * - inner path `/v1/snapshot` of `POST /sealed/v1` (the same snapshot, sealed; the kit signs the
 *   receipt and writes the revenue line).
 * - `GET /v1/snapshot/status` (free, in the clear): the price now, why it does not sell, the last
 *   balance, the price changes, the sales, the AI summaries bought.
 *
 * A snapshot whose every fact is missing (the relays are down) is not sold: 503, nothing charged.
 * When the adaptive price has stopped the sales: 503 with the reason, before any payment.
 *
 * Buyers served at the same moment share one snapshot in flight (its 4 relay reads, its summary and
 * its signature): 50 buyers at once make 4 relay reads, not 200. Only a call whose own payment was
 * verified asks for it (the kit's `paidClear` and sealed route run the work after the verification),
 * each sale settles its own payment and gets its own receipt and revenue line; a snapshot is never
 * kept once it has been served: the next call after it reads the chain again.
 */
import { BRAND, formatUsdc, hashBody, HEDERA_TESTNET, ledgerLineFromReceipt, type SignedReceipt } from "@am/sdk";
import { responseHashOf, signDocument, signMachineReceipt, type InnerResult, type Logger, type Machine, type Price } from "@am/enclave-kit";
import type { EthCall } from "@am/fleet-host";
import type { Context } from "hono";
import type { Hex } from "viem";
import { priceChangeLine, type AdaptivePrice } from "./pricing.ts";
import { takeSnapshot, type SnapshotFacts, type SnapshotLimits, type SnapshotSources } from "./snapshot.ts";
import type { Summary, SummaryService } from "./summary.ts";

export const DATA_SELLER_ROLE = "data-seller";
export const SNAPSHOT_PATH = "/v1/snapshot";
export const STATUS_PATH = "/v1/snapshot/status";
export const RECEIPT_HEADER = "x-receipt";
export const SNAPSHOT_TYPE = "hedera-defi-snapshot";
export const NOTICE = "Hedera testnet measurements, read on chain by a sealed machine. Data, not advice.";

/** The signed answer (docs/contracts/data-seller.md). */
export type SnapshotDocument = {
  v: 1;
  type: typeof SNAPSHOT_TYPE;
  network: "hedera-testnet";
  chainId: number;
  seller: { address: string; account: string | null; role: typeof DATA_SELLER_ROLE; agentId: string | null };
  takenAt: string;
  facts: SnapshotFacts;
  summary: Summary;
  notice: string;
  signature: Hex;
};

export type DataSellerOptions = {
  machine: Machine;
  ethCall: EthCall;
  sources?: SnapshotSources;
  limits?: Partial<SnapshotLimits>;
  summary: SummaryService;
  pricing: AdaptivePrice;
  log: Logger;
  now?: () => number;
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

const usdc = (amount: bigint) => formatUsdc(amount, { minFractionDigits: 2 });

const OUTPUT_EXAMPLE = {
  v: 1,
  type: SNAPSHOT_TYPE,
  takenAt: "2026-12-04T10:00:00.000Z",
  facts: { chainlinkHbarUsd: { status: "ok", usd: "0.0502", ageSeconds: 240 }, saucerswapV2: { status: "ok", hbarOut: "0.4255" }, poolVsMarket: { ratio: "46.88" } },
  summary: { text: "…", source: "ai" },
  signature: "0x…",
};

/** Every fact missing: nothing to sell. */
function nothingRead(facts: SnapshotFacts): boolean {
  return facts.chainlinkHbarUsd.status === "missing" && facts.supraHbarUsd.status === "missing" && facts.saucerswapV2.status === "missing" && facts.saucerswapV1.status === "missing";
}

/** The receipt's `requestHash` of a call in the clear: sha256 of `"<METHOD> /v1/snapshot"`. */
export function clearRequestHash(method: string): Hex {
  return hashBody(`${method.toUpperCase()} ${SNAPSHOT_PATH}`);
}

export function encodeReceiptHeader(receipt: SignedReceipt): string {
  return Buffer.from(JSON.stringify(receipt), "utf8").toString("base64url");
}

export function decodeReceiptHeader(value: string): SignedReceipt {
  return JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as SignedReceipt;
}

export type DataSeller = {
  /** One signed snapshot (what a paid call returns), or null when nothing could be read; calls at the same moment share one. */
  snapshot(): Promise<SnapshotDocument | null>;
  sales: number;
};

export function installDataSeller(options: DataSellerOptions): DataSeller {
  const { machine, pricing, summary, log } = options;
  const now = options.now ?? Date.now;
  const state = { sales: 0 };

  // Every price change, stop and resume goes on the machine's own ledger (a service-change line: no money moves).
  pricing.onChange((change) => {
    try {
      machine.ledger.append(priceChangeLine(change, SNAPSHOT_PATH));
    } catch {
      log.error("ledger.line.invalid");
    }
  });

  const price = (resource: string, mimeType?: string): Price => ({
    amount: pricing.price,
    resource,
    description: `One ${BRAND.displayName} Hedera DeFi snapshot (testnet): Chainlink and Supra HBAR/USD with their age, SaucerSwap V1 and V2 quotes, the pool-vs-market and V1-V2 gaps, signed by a sealed machine; ${usdc(pricing.price)} USDC. Data, not advice.`,
    ...(mimeType === undefined ? {} : { mimeType }),
    discovery: {
      input: {},
      inputSchema: { type: "object", description: "No input: GET (or POST {}) the route, pay the 402 in x402 exact (Circle USDC on Hedera testnet), retry with PAYMENT-SIGNATURE.", properties: {} },
      output: OUTPUT_EXAMPLE,
    },
  });

  const available = async (): Promise<{ ok: true } | { ok: false; reason: string }> => {
    const stopped = pricing.stopped;
    return stopped === null ? { ok: true } : { ok: false, reason: stopped };
  };

  // The snapshot being taken now, shared by the paid calls that ask for it meanwhile; dropped once settled.
  let inFlight: Promise<SnapshotDocument | null> | null = null;

  function snapshot(): Promise<SnapshotDocument | null> {
    if (inFlight === null) {
      const taking = takeSigned();
      inFlight = taking;
      const clear = () => {
        if (inFlight === taking) inFlight = null;
      };
      taking.then(clear, clear);
    }
    return inFlight;
  }

  async function takeSigned(): Promise<SnapshotDocument | null> {
    const taken = await takeSnapshot(options.ethCall, { ...(options.sources ? { sources: options.sources } : {}), ...(options.limits ? { limits: options.limits } : {}), now });
    if (nothingRead(taken.facts)) {
      log.warn("snapshot.empty");
      return null;
    }
    const written = await summary.summaryFor(taken);
    const fields = {
      v: 1 as const,
      type: SNAPSHOT_TYPE,
      network: "hedera-testnet" as const,
      chainId: HEDERA_TESTNET.chainId,
      seller: { address: machine.keys.address, account: machine.state.account, role: DATA_SELLER_ROLE, agentId: machine.state.erc8004AgentId === null ? null : machine.state.erc8004AgentId.toString() },
      takenAt: new Date(taken.takenAt * 1000).toISOString(),
      facts: taken.facts,
      summary: written,
      notice: NOTICE,
    };
    return signDocument(fields, machine.keys.account) as Promise<SnapshotDocument>;
  }

  const sold = () => {
    state.sales++;
    pricing.noteSale();
  };

  const unavailable = { status: 503, body: { error: { message: "no fact could be read on Hedera right now; nothing was charged" } } } satisfies InnerResult;

  // In the clear: x402 on the request itself.
  const clear = async (c: Context): Promise<Response> => {
    const method = c.req.method;
    const p = price(machine.resourceUrl(SNAPSHOT_PATH));
    return machine.paidClear(c, p, {
      available,
      run: async () => {
        const doc = await snapshot();
        return doc === null ? { ok: false, response: json(unavailable.status, unavailable.body) } : { ok: true, value: doc };
      },
      finish: async (doc, paid) => {
        const receipt = await signMachineReceipt(
          machine.keys,
          { role: DATA_SELLER_ROLE, payer: paid.payer.evmAddress, amount: p.amount, payment: paid.txId, requestHash: clearRequestHash(method), responseHash: responseHashOf(doc) },
          now,
        );
        try {
          machine.ledger.append(ledgerLineFromReceipt(receipt, { kind: "revenue", counterparty: paid.payer.accountId }));
        } catch {
          log.error("ledger.line.invalid");
        }
        sold();
        log.info("snapshot.sold", { route: "clear", price: usdc(p.amount), summary: doc.summary.source });
        return json(200, doc, { [RECEIPT_HEADER]: encodeReceiptHeader(receipt) });
      },
    });
  };
  machine.app.get(SNAPSHOT_PATH, clear);
  machine.app.post(SNAPSHOT_PATH, clear);

  // Sealed: the kit pays, signs the receipt and writes the revenue line.
  machine.sealedRoute(SNAPSHOT_PATH, {
    price: () => price(machine.resourceUrl("/sealed/v1"), "application/octet-stream"),
    available,
    async handle() {
      const doc = await snapshot();
      return doc === null ? unavailable : { status: 200, body: doc };
    },
    settled() {
      sold();
      log.info("snapshot.sold", { route: "sealed" });
    },
  });

  machine.app.get(STATUS_PATH, (c) => c.json({ v: 1, role: DATA_SELLER_ROLE, sales: state.sales, aiSummariesBought: summary.purchases, ...pricing.status() }));

  return {
    snapshot,
    get sales() {
      return state.sales;
    },
  };
}
