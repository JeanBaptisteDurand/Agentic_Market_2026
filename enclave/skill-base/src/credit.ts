/**
 * The prepaid credit of a skill machine (red team goal 5; docs/contracts/enclave-api.md, "Prepaid skill credit"):
 * one call of the skill, bought in x402 **before** the call's upload and work, then spent by the
 * sealed `/run` call that carries it.
 *
 * Why: an x402 transfer on Hedera is valid about 112 to 117 s from its signature (`@x402/hedera`
 * 2.33.0 signs with the SDK's defaults), and the kit stops a paid call's work 15 s before that, so
 * a call paid per call has about 97 s of work, less its second upload. video-cut's worst case is
 * 232 s. A credit is settled at once (its purchase does no work), so the call that spends it has
 * the skill's whole request limit.
 *
 * - `POST /v1/credits` (in the clear, x402 at **the price registered on chain** now, the same
 *   amount as one call: I11's per-call cap is unchanged) answers
 *   `{ "token": "<base64url of canonical JSON>.<signature>", "requests": 1, "skill": "…", "version": "…", "payer": "0x…", "expiresAt": ISO-8601 }`.
 * - The token's JSON holds the credit: its id, this machine, the payer (EVM address and account),
 *   the skill and version, its price, the purchase transaction, its times; signed EIP-191 by the
 *   machine key (as the gateway's packs).
 * - **Bound to its payer**: the inner request carries `x-credit-token` and `x-credit-proof`, the
 *   payer's EIP-191 signature over `<name> credit v1\n<credit id>\n<sha256 of JSON.stringify(body)>`
 *   (the gateway's format); a token without the proof, or with another key's, is refused.
 * - **One call per credit**, held while the call runs (two calls at once cannot both spend it),
 *   consumed only by a charged answer, given back on a refused or failed call (the kit). So one
 *   purchase pays exactly one call: the receipt's `payment` is the purchase's transaction, the
 *   revenue line names it, the split is done once per purchase (I12's sums are those of x402).
 * - Kept in memory, `SKILL_CREDIT_TTL_SECONDS` (one day): a restarted machine has new keys, so its
 *   old tokens are refused anyway. At most `SKILL_CREDITS_HELD` unspent credits, and
 *   `SKILL_CREDITS_PER_PAYER` of them per payer (a purchase past either gets `503` before any
 *   payment). A spent credit is remembered until its expiry (so it is refused as spent) but takes
 *   no room: otherwise one payer buying and spending, or buying the whole room, would stop the
 *   machine selling to anyone for a day (red team 2, goal 1, C1).
 */
import { BRAND, canonicalJsonBytes, EntityIdSchema, hashBody, recoverDigestSigner } from "@am/sdk";
import { signDocumentFields, type JsonSigner, type PayerIdentity, type PrepaidUse } from "@am/enclave-kit";
import { bytesToHex, hashMessage } from "viem";
import { z } from "zod";

export const SKILL_CREDIT_PATH = "/v1/credits";
export const CREDIT_TOKEN_HEADER = "x-credit-token";
export const CREDIT_PROOF_HEADER = "x-credit-proof";
/** How long an unspent credit stays usable (a failed call gives it back for a retry). */
export const SKILL_CREDIT_TTL_SECONDS = 86_400;
/** Unspent credits a machine holds at most. */
export const SKILL_CREDITS_HELD = 10_000;
/** Unspent credits one payer holds at most on one machine (a credit is one call; a client keeps one or two). */
export const SKILL_CREDITS_PER_PAYER = 20;
/** The body of `POST /v1/credits`: `{}` or `{ "skill": "…", "version": "…" }`. */
export const SKILL_CREDIT_BODY_MAX_BYTES = 1024;

const Address = z.string().regex(/^0x[0-9a-f]{40}$/);

export const SkillCreditFieldsSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal("skill-credit"),
  id: z.string().regex(/^[0-9a-f]{32}$/),
  machine: Address,
  payer: Address,
  payerAccount: EntityIdSchema,
  skill: z.string().min(1).max(64),
  version: z.string().min(1).max(32),
  /** Base units paid for the one call. */
  price: z.string().regex(/^[1-9]\d{0,17}$/),
  /** The x402 settlement that bought it (dash form). */
  purchaseTx: z.string().regex(/^\d+\.\d+\.\d+-\d{1,12}-\d{9}$/),
  issuedAt: z.number().int().min(0),
  expiresAt: z.number().int().min(0),
});
export type SkillCreditFields = z.infer<typeof SkillCreditFieldsSchema>;

export type SkillCreditPurchase = { token: string; requests: 1; skill: string; version: string; payer: string; expiresAt: string };

/** The message a payer signs to prove it holds the token, for one request body (the gateway's format). */
export function skillCreditProofMessage(creditId: string, body: unknown): string {
  return `${BRAND.name} credit v1\n${creditId}\n${hashBody(JSON.stringify(body ?? null))}`;
}

type Credit = { fields: SkillCreditFields; state: "unused" | "held" | "used" };

export class SkillCreditBook {
  readonly #machine: `0x${string}`;
  readonly #signer: JsonSigner;
  readonly #skill: string;
  readonly #version: string;
  readonly #now: () => number;
  readonly #maxHeld: number;
  readonly #maxPerPayer: number;
  readonly #credits = new Map<string, Credit>();

  constructor(options: { machine: `0x${string}`; signer: JsonSigner; skill: string; version: string; now?: () => number; maxHeld?: number; maxPerPayer?: number }) {
    this.#machine = options.machine.toLowerCase() as `0x${string}`;
    this.#signer = options.signer;
    this.#skill = options.skill;
    this.#version = options.version;
    this.#now = options.now ?? Date.now;
    this.#maxHeld = options.maxHeld ?? SKILL_CREDITS_HELD;
    this.#maxPerPayer = options.maxPerPayer ?? SKILL_CREDITS_PER_PAYER;
  }

  /** Unspent credits (unused or held by a call) the machine holds now. */
  get held(): number {
    this.#prune();
    let n = 0;
    for (const credit of this.#credits.values()) if (credit.state !== "used") n++;
    return n;
  }

  /** True when no new credit can be sold now (the machine holds its most unspent credits). */
  get full(): boolean {
    return this.held >= this.#maxHeld;
  }

  /** Why no new credit can be sold to this payer now (null: it can), checked before any payment. */
  refusal(payer: string): string | null {
    if (this.full) return "this machine holds too many unspent credits: try again later; nothing was charged";
    const key = payer.toLowerCase();
    let mine = 0;
    for (const credit of this.#credits.values()) if (credit.state !== "used" && credit.fields.payer === key) mine++;
    return mine >= this.#maxPerPayer ? `this payer holds ${this.#maxPerPayer} unspent credits on this machine: spend one first; nothing was charged` : null;
  }

  /** The state of a credit (tests, logs): null when unknown or expired. */
  stateOf(id: string): Credit["state"] | null {
    this.#prune();
    return this.#credits.get(id)?.state ?? null;
  }

  /** Issues the token of a paid credit. */
  async issue(input: { payer: PayerIdentity; price: bigint; purchaseTx: string }): Promise<SkillCreditPurchase> {
    const issuedAt = Math.floor(this.#now() / 1000);
    const fields = SkillCreditFieldsSchema.parse({
      v: 1,
      kind: "skill-credit",
      id: bytesToHex(crypto.getRandomValues(new Uint8Array(16))).slice(2),
      machine: this.#machine,
      payer: input.payer.evmAddress.toLowerCase(),
      payerAccount: input.payer.accountId,
      skill: this.#skill,
      version: this.#version,
      price: input.price.toString(),
      purchaseTx: input.purchaseTx,
      issuedAt,
      expiresAt: issuedAt + SKILL_CREDIT_TTL_SECONDS,
    });
    const signature = await signDocumentFields(fields, this.#signer);
    this.#credits.set(fields.id, { fields, state: "unused" });
    return {
      token: `${Buffer.from(canonicalJsonBytes(fields)).toString("base64url")}.${signature}`,
      requests: 1,
      skill: fields.skill,
      version: fields.version,
      payer: fields.payer,
      expiresAt: new Date(fields.expiresAt * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
    };
  }

  /** Reads a token and holds its call (to commit after a charged answer, or release). */
  async use(token: string, request: { body: unknown; proof: string | undefined }): Promise<{ use: PrepaidUse } | { refused: string }> {
    const dot = token.lastIndexOf(".");
    if (dot <= 0 || token.length > 4096) return { refused: "invalid credit token" };
    let fields: SkillCreditFields;
    try {
      const bytes = new Uint8Array(Buffer.from(token.slice(0, dot), "base64url"));
      const parsed = SkillCreditFieldsSchema.safeParse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
      if (!parsed.success) return { refused: "invalid credit token" };
      fields = parsed.data;
    } catch {
      return { refused: "invalid credit token" };
    }
    const signer = await recoverDigestSigner(hashMessage({ raw: canonicalJsonBytes(fields) }), token.slice(dot + 1));
    if (!signer.ok || signer.signer !== this.#machine) return { refused: "credit token not signed by this machine" };
    this.#prune();
    const credit = this.#credits.get(fields.id);
    if (!credit) return { refused: "unknown or expired credit" };
    if (fields.skill !== this.#skill || fields.version !== this.#version) return { refused: `this credit is for ${fields.skill} ${fields.version}` };
    if (request.proof === undefined) return { refused: "credit proof required" };
    const proofSigner = await recoverDigestSigner(hashMessage(skillCreditProofMessage(fields.id, request.body)), request.proof);
    if (!proofSigner.ok || proofSigner.signer !== fields.payer) return { refused: "credit token of another payer" };
    // held before any await of the call: two calls at once cannot both spend it
    if (credit.state === "used") return { refused: "this credit was spent: buy a new one" };
    if (credit.state === "held") return { refused: "this credit is being spent by another call" };
    credit.state = "held";
    let done = false;
    return {
      use: {
        payer: { accountId: fields.payerAccount, evmAddress: fields.payer as `0x${string}` },
        amount: BigInt(fields.price),
        // one purchase, one call: the receipt names the purchase's transaction, as an x402 call's names its settlement
        payment: fields.purchaseTx,
        txId: fields.purchaseTx,
        commit() {
          if (done) return;
          done = true;
          credit.state = "used";
        },
        release() {
          if (done) return;
          done = true;
          credit.state = "unused";
        },
      },
    };
  }

  #prune(): void {
    const now = Math.floor(this.#now() / 1000);
    for (const [id, credit] of this.#credits) {
      // a held credit stays until its call ends (its use commits or releases it)
      if (credit.fields.expiresAt <= now && credit.state !== "held") this.#credits.delete(id);
    }
  }
}

/** For callers that want the token's fields without checking it (display, tests). */
export function decodeSkillCreditToken(token: string): SkillCreditFields | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  try {
    return SkillCreditFieldsSchema.parse(JSON.parse(Buffer.from(token.slice(0, dot), "base64url").toString("utf8")));
  } catch {
    return null;
  }
}
