/**
 * Credit packs (spec S2 § 2; COMMON.md "Credit token"): `POST /v1/credits` sells 10 size units in
 * one x402 payment (Blocky402 lets about 50 paid calls a minute through for the whole gateway). A call
 * takes as many units as its sealed size in started units of 1 MB + 16 KiB (`aiSizeUnits` of the
 * sdk): a usual call one, a 3.2 MB call four. The token's `requests` counts units. The gateway
 * returns a signed token bound to the payer:
 *
 *   { "token": "<base64url of canonical JSON>.<signature>", "requests": 10, "model": "…", "payer": "0x…", "expiresAt": ISO-8601 }
 *
 * The token's JSON holds the pack: its id, this machine's address, the payer (EVM address and
 * account), the model, the size, the price of one request, the purchase transaction and the times.
 * The signature is EIP-191 by the machine key over those canonical bytes. The token rides in the
 * sealed inner request, header `x-credit-token`.
 *
 * Bound to the payer: every receipt of a call served from the pack names the token's payer, and
 * the ledger line names its account. Proof of possession: the inner request carries
 * `x-credit-proof`, the payer's EIP-191 signature over
 * `<name> credit v1\n<pack id>\n<sha256 of JSON.stringify(body)>`. A proof signed by another key
 * is refused (the token of another payer); with `requireProof` (the default, `CREDIT_PROOF=required`),
 * a token without proof is refused too: a stolen token alone spends nothing.
 *
 * Proof v2, single use (6/12, for a payer that hands its proofs to others: the site's chat, whose
 * shared demo payer signs for every visitor). A pack bought with `{ "proof": "v2" }` records
 * `proof: "v2"` in its token, and every call on it must carry a v2 proof: the payer's EIP-191
 * signature over `<name> credit v2\n<pack id>\n<sha256 of JSON.stringify(body)>\n<enc>\n<units>`,
 * `enc` being the sealed message's HPKE `enc` (`0x` + 64 lowercase hex, its first 32 bytes, as the
 * kit opened it) and `units` the size units this call takes (the size the gateway measured). The
 * kit's replay guard serves one message per `enc` (its own bytes again get the kept answer, never a
 * second charge), so a v2 proof spends once: the same body sealed again has another `enc`, and
 * the proof no longer matches. The pack does not rest on that guard alone (it holds 2 000 000
 * messages, oldest dropped first, free answers included: whoever kept a spent message's ephemeral
 * key could flush it, then send a new message under the same `enc`): a v2 pack remembers the
 * `enc`s it spent or is serving, and refuses a known one (`credit proof v2 already spent on this
 * sealed message`); a call that fails gives its `enc` back with its units. At most `requests` of
 * them (each holds a unit at least), gone with the pack. A v1 proof, or none, on such a pack is
 * refused (`credit proof v2 required`). A pack bought without the option is a v1 pack: it accepts
 * v1 proofs exactly as before (the bridge, whose payer only ever spends its own pack).
 *
 * A call larger than what is left in its pack is refused (`402` with `X-Credit-Refused`: the units
 * left and the units needed): the client buys a new pack, or pays this call in x402. Every receipt
 * of a pack names its units in `payment` (`credit:<pack id>-<units>u`) and its `amount` is units ×
 * the unit price, so its ledger line carries the amount of the units used.
 *
 * Packs live in memory: a restarted VM has new keys, so its old tokens are refused anyway.
 */
import { BRAND, canonicalJsonBytes, EntityIdSchema, hashBody, recoverDigestSigner } from "@am/sdk";
import { signDocumentFields, type JsonSigner, type PayerIdentity, type PrepaidUse } from "@am/enclave-kit";
import { bytesToHex, hashMessage } from "viem";
import { z } from "zod";

export const CREDIT_TOKEN_HEADER = "x-credit-token";
export const CREDIT_PROOF_HEADER = "x-credit-proof";
/** How long a pack stays usable. */
export const CREDIT_PACK_TTL_SECONDS = 7 * 86_400;

const Address = z.string().regex(/^0x[0-9a-f]{40}$/);

export const CreditFieldsSchema = z.strictObject({
  v: z.literal(1),
  id: z.string().regex(/^[0-9a-f]{32}$/),
  machine: Address,
  payer: Address,
  payerAccount: EntityIdSchema,
  model: z.string().min(1).max(80),
  /** Size units in the pack (a call of 1 MB or less takes one). */
  requests: z.number().int().min(1).max(1000),
  /** Base units of one size unit. */
  perRequest: z.string().regex(/^[1-9]\d{0,17}$/),
  /** The x402 settlement that bought the pack (dash form). */
  purchaseTx: z.string().regex(/^\d+\.\d+\.\d+-\d{1,12}-\d{9}$/),
  issuedAt: z.number().int().min(0),
  expiresAt: z.number().int().min(0),
  /** `v2`: every call on this pack needs a proof v2 (single use, bound to its sealed message). Absent: a v1 pack. */
  proof: z.literal("v2").optional(),
});
export type CreditFields = z.infer<typeof CreditFieldsSchema>;
/** The proof a pack requires: `v2` when bought with `{ "proof": "v2" }`, else `v1`. */
export type CreditProofVersion = "v1" | "v2";

export type CreditPurchase = {
  token: string;
  requests: number;
  model: string;
  payer: string;
  expiresAt: string;
};

const base64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

/** The message a payer signs to prove it holds the token, for one request body. */
export function creditProofMessage(packId: string, body: unknown): string {
  return `${BRAND.name} credit v1\n${packId}\n${hashBody(JSON.stringify(body ?? null))}`;
}

/**
 * The message of a proof v2: one request body, in one sealed message (`enc`: its HPKE `enc`,
 * `0x` + 64 lowercase hex), taking `units` size units of the pack.
 */
export function creditProofMessageV2(packId: string, body: unknown, enc: string, units: number): string {
  return `${BRAND.name} credit v2\n${packId}\n${hashBody(JSON.stringify(body ?? null))}\n${enc}\n${units}`;
}

/** The refusal of a v1 proof (or none) on a pack that requires v2 (`X-Credit-Refused`). */
export const CREDIT_PROOF_V2_REQUIRED = "credit proof v2 required";
/** The refusal of a v2 proof that does not name this call (another message's `enc`, other units, another body or payer). */
export const CREDIT_PROOF_V2_MISMATCH = "credit proof v2 does not match this sealed call";
/** The refusal of a v2 proof whose sealed message (`enc`) the pack spent or is serving: a proof v2 spends once, whatever the kit's replay guard still holds. */
export const CREDIT_PROOF_V2_SPENT = "credit proof v2 already spent on this sealed message";

type Pack = {
  fields: CreditFields;
  used: number;
  reserved: number;
  /**
   * The sealed messages (`enc`, lowercase) a v2 pack spent or is serving: added when a use starts,
   * kept at `commit()`, removed at `release()`. Each holds one unit at least, so at most `requests`
   * of them. Never used by a v1 pack (its proofs name no message).
   */
  encs: Set<string>;
};

export class CreditBook {
  readonly #machine: `0x${string}`;
  readonly #signer: JsonSigner;
  readonly #now: () => number;
  readonly #requireProof: boolean;
  readonly #packs = new Map<string, Pack>();

  constructor(options: { machine: `0x${string}`; signer: JsonSigner; now?: () => number; requireProof?: boolean }) {
    this.#machine = options.machine;
    this.#signer = options.signer;
    this.#now = options.now ?? Date.now;
    // bound to the payer by default (spec S2 § 2): a token without the payer's proof is refused
    this.#requireProof = options.requireProof ?? true;
  }

  /** Issues the token of a paid pack (`proof: "v2"`: a pack whose calls need a proof v2). */
  async issue(input: { payer: PayerIdentity; model: string; requests: number; perRequest: bigint; purchaseTx: string; proof?: CreditProofVersion }): Promise<CreditPurchase> {
    const issuedAt = Math.floor(this.#now() / 1000);
    const fields = CreditFieldsSchema.parse({
      v: 1,
      id: bytesToHex(crypto.getRandomValues(new Uint8Array(16))).slice(2),
      machine: this.#machine,
      payer: input.payer.evmAddress,
      payerAccount: input.payer.accountId,
      model: input.model,
      requests: input.requests,
      perRequest: input.perRequest.toString(),
      purchaseTx: input.purchaseTx,
      issuedAt,
      expiresAt: issuedAt + CREDIT_PACK_TTL_SECONDS,
      // only in a v2 pack's token: a v1 token is byte for byte what it was before
      ...(input.proof === "v2" ? { proof: "v2" } : {}),
    });
    const signature = await signDocumentFields(fields, this.#signer);
    this.#packs.set(fields.id, { fields, used: 0, reserved: 0, encs: new Set() });
    return {
      token: `${base64url(canonicalJsonBytes(fields))}.${signature}`,
      requests: fields.requests,
      model: fields.model,
      payer: fields.payer,
      expiresAt: new Date(fields.expiresAt * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
    };
  }

  /** Units left in a pack (tests, `/health`). */
  remaining(packId: string): number | null {
    const pack = this.#packs.get(packId);
    return pack ? pack.fields.requests - pack.used - pack.reserved : null;
  }

  /**
   * Reads a token and takes `units` from its pack (to commit after a successful answer; one by
   * default). The units come from the size the gateway measured, never from the caller. `enc`: the
   * sealed message's HPKE `enc` as the kit opened it (a v2 pack's proof names it).
   */
  async use(token: string, request: { model: string; body: unknown; proof?: string | undefined; units?: number; enc?: string | undefined }): Promise<{ use: PrepaidUse } | { refused: string }> {
    const units = request.units ?? 1;
    if (!Number.isSafeInteger(units) || units < 1) return { refused: "invalid call size" };
    const dot = token.lastIndexOf(".");
    if (dot <= 0) return { refused: "invalid credit token" };
    let fields: CreditFields;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(Buffer.from(token.slice(0, dot), "base64url"));
      const parsed = CreditFieldsSchema.safeParse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
      if (!parsed.success) return { refused: "invalid credit token" };
      fields = parsed.data;
    } catch {
      return { refused: "invalid credit token" };
    }
    const signer = await recoverDigestSigner(hashMessage({ raw: canonicalJsonBytes(fields) }), token.slice(dot + 1));
    if (!signer.ok || signer.signer !== this.#machine) return { refused: "credit token not signed by this machine" };
    const pack = this.#packs.get(fields.id);
    if (!pack) return { refused: "unknown credit pack" };
    if (Math.floor(this.#now() / 1000) >= fields.expiresAt) return { refused: "credit pack expired" };
    if (fields.model !== request.model) return { refused: `this credit pack is for ${fields.model}` };
    /** A v2 call's sealed message, held by this pack from here until `release()` (never for a v1 pack). */
    let enc: string | null = null;
    if (fields.proof === "v2") {
      // a proof v2 or nothing, whatever `requireProof` says: this pack's payer signs for others
      if (request.proof === undefined) return { refused: CREDIT_PROOF_V2_REQUIRED };
      // fails closed: without the sealed message's enc (a way in that does not give it), no v2 proof can match
      const opened = request.enc;
      const v2 = opened === undefined ? null : await recoverDigestSigner(hashMessage(creditProofMessageV2(fields.id, request.body, opened, units)), request.proof);
      if (opened === undefined || v2 === null || !v2.ok || v2.signer !== fields.payer) {
        // the payer's v1 proof for this body: say what is missing
        const v1 = await recoverDigestSigner(hashMessage(creditProofMessage(fields.id, request.body)), request.proof);
        return { refused: v1.ok && v1.signer === fields.payer ? CREDIT_PROOF_V2_REQUIRED : CREDIT_PROOF_V2_MISMATCH };
      }
      // single use on the pack itself, not only in the kit's replay guard (which a flood of free
      // sealed requests can make forget a message): a message spent or being served is refused
      enc = opened.toLowerCase();
      if (pack.encs.has(enc)) return { refused: CREDIT_PROOF_V2_SPENT };
    } else if (request.proof !== undefined) {
      const proofSigner = await recoverDigestSigner(hashMessage(creditProofMessage(fields.id, request.body)), request.proof);
      if (!proofSigner.ok || proofSigner.signer !== fields.payer) return { refused: "credit token of another payer" };
    } else if (this.#requireProof) {
      return { refused: "credit proof required" };
    }
    const left = fields.requests - pack.used - pack.reserved;
    if (left <= 0) return { refused: "credit pack used up" };
    if (units > left) return { refused: `credit pack has ${left} units left, this call needs ${units} (one per started MB): buy a new pack` };
    // taken before any await: two calls at the same time cannot both spend the last units, nor one message twice
    pack.reserved += units;
    if (enc !== null) pack.encs.add(enc);
    let settled = false;
    return {
      use: {
        payer: { accountId: fields.payerAccount, evmAddress: fields.payer as `0x${string}` },
        amount: BigInt(fields.perRequest) * BigInt(units),
        payment: creditPayment(fields.id, units),
        txId: fields.purchaseTx,
        // the pack is paid: a caller who hangs up after the answer spends its units, and never
        // counts as unpaid work (a shared demo payer would otherwise be stopped for the day by 5
        // hang-ups of anyone holding one of its credits; 5/12, gwvc)
        chargedWhenCallerGone: true,
        commit() {
          if (settled) return;
          settled = true;
          pack.reserved -= units;
          pack.used += units;
          // the message's `enc` stays in `pack.encs`: spent
        },
        release() {
          if (settled) return;
          settled = true;
          pack.reserved -= units;
          // nothing was charged: the same message may be served later
          if (enc !== null) pack.encs.delete(enc);
        },
      },
    };
  }
}

/** A receipt's `payment` for a call served from a pack: `credit:<pack id>-<units>u` (the receipt's amount is units × the unit price). */
export function creditPayment(packId: string, units: number): string {
  return `credit:${packId}-${units}u`;
}

/** For callers that want the token's fields without checking it (display, tests). */
export function decodeCreditToken(token: string): CreditFields | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  try {
    return CreditFieldsSchema.parse(JSON.parse(Buffer.from(token.slice(0, dot), "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

