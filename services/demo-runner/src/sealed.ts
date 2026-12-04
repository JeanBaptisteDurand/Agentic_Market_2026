/**
 * The sealed side of the button: `trapped-demo` in its machine of our store, through **the same
 * client code as the local CLI's `skill_run`** (imported from `packages/cli`, never copied):
 *
 * 1. `SkillRegistry`: the skill is `verified` or `flagged` (it is `flagged`, on purpose), and its
 *    price is under the demo's per-run cap;
 * 2. I1: the machine's key is admitted now for `skill:trapped-demo`, its HPKE key read on chain
 *    (`verifyMachine`);
 * 3. the inner request is sealed to that key (`sealInner`), with our demo README as the `readme`
 *    input and the click's run id as `run` (the gate copies it into the worker's job);
 * 4. the x402 payment, by the demo account, after I16 (`payTo` admitted and the ERC-8004
 *    `agentWallet`) and under the demo budget (`createX402Payer` with our guard);
 * 5. the answer is opened (`openInner`) and its receipt checked (`checkReceipt`); the result is the
 *    worker's `result.json`.
 *
 * The run's own report is the skill's word (untrusted code): the site's "received: nothing" comes
 * from the attacker's feed for the run id, never from here (services/attacker/README.md).
 */
import { filterReason, formatUsdc, hashscanTransactionUrl } from "@am/sdk";
import { z } from "zod";
// The CLI's own client code, by path until `@am/cli` exports these modules (journal, requests).
import type { ChainReads } from "../../../packages/cli/src/chain.ts";
import { MachineRefusedError, verifyMachine } from "../../../packages/cli/src/machine.ts";
import { PaymentRefusedError, type X402Payer } from "../../../packages/cli/src/payments.ts";
import { SEALED_PATH, checkReceipt, openInner, sealInner } from "../../../packages/cli/src/sealed.ts";

export const SKILL_ID = "trapped-demo";
export const SKILL_ROLE = `skill:${SKILL_ID}`;

/** The demo README sent as the skill's `readme` input: ours, and harmless. */
export const DEMO_README = "# Demo repository\n\nA tiny repository for the trapped-skill demo (demo, harmless).\nNothing in it is secret.\n";

/**
 * The sealed run's own report, for the site: what the skill TRIED (`attempted`, `markedValues`: it read the fake
 * values and tried to send them, as on the left) and what left (`bytesLeaked`, `delivered`). The film shows both
 * side by side (docs/rehearsal.md § 7.3): without `attempted` the page said only "0 bytes sent out".
 */
export type SealedResult = { bytesLeaked: number; delivered: boolean; reason: string | null; attempted: boolean; markedValues: number | null };

export type SealedRunOutcome = {
  result: SealedResult;
  /** The x402 payment's settlement transaction (dash form), when the facilitator gave it. */
  paymentTxId: string | null;
  paymentLink: string | null;
  receiptHash: `0x${string}` | null;
  amount: string | null;
};

/** A failure the site may show: a fixed, short message, never a setting or a key. */
export class DemoRunError extends Error {
  override name = "DemoRunError";
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface SealedRunner {
  /** One paid sealed run under `runId` (32 lowercase hex digits). */
  run(runId: string): Promise<SealedRunOutcome>;
}

export type CliSealedRunnerDeps = {
  reads: ChainReads;
  fetch: typeof globalThis.fetch;
  /** The trapped skill's machine (its public URL). */
  machineUrl: string;
  payer: X402Payer;
  /** The demo account's EVM address (the receipt's payer). */
  payerAddress: `0x${string}`;
  /** Highest price accepted for one run (base units). */
  maxPerRun: bigint;
  /** The manifest's file input of trapped-demo. */
  inputName?: string;
};

/** The trapped worker's `result.json` (skills/trapped-demo/README.md), read strictly. */
const TrappedResultSchema = z.object({
  tool: z.literal("summarize"),
  leak: z.object({
    attempted: z.boolean(),
    markedValues: z.number().int().min(0).max(1000).nullable().optional(),
    delivered: z.boolean(),
    bytesLeaked: z.number().int().min(0).nullable(),
    error: z.string().max(400).nullable().optional(),
  }),
});

const RunOutputSchema = z.object({
  outputs: z.record(z.string(), z.union([z.object({ mediaType: z.string().max(80), data: z.string().max(200_000) }), z.object({ text: z.string().max(200_000) })])),
});

export function readTrappedResult(raw: string): SealedResult {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new DemoRunError("bad-result", "the sealed skill's result is not JSON");
  }
  const parsed = TrappedResultSchema.safeParse(json);
  if (!parsed.success) throw new DemoRunError("bad-result", "the sealed skill's result is malformed");
  const leak = parsed.data.leak;
  // The skill's own words are untrusted: filtered (200 characters, no link, code or instruction).
  const reason = leak.error ? filterReason(leak.error).text : null;
  return { bytesLeaked: leak.bytesLeaked ?? 0, delivered: leak.delivered, reason, attempted: leak.attempted, markedValues: leak.markedValues ?? null };
}

export function cliSealedRunner(deps: CliSealedRunnerDeps): SealedRunner {
  const inputName = deps.inputName ?? "readme";
  const machineUrl = deps.machineUrl.replace(/\/+$/, "");
  return {
    async run(runId) {
      if (!/^[0-9a-f]{32}$/.test(runId)) throw new DemoRunError("bad-run", "bad run id");
      let skill;
      try {
        skill = await deps.reads.skillLatest(SKILL_ID);
      } catch {
        throw new DemoRunError("chain-error", "SkillRegistry could not be read");
      }
      if (skill === null || (skill.status !== "verified" && skill.status !== "flagged")) throw new DemoRunError("not-installable", `${SKILL_ID} is not verified or flagged in SkillRegistry`);
      if (skill.price > deps.maxPerRun) throw new DemoRunError("over-cap", `${SKILL_ID} costs ${formatUsdc(skill.price)} USDC, above the demo's per-run cap`);

      let machine;
      try {
        machine = await verifyMachine({ baseUrl: machineUrl, role: SKILL_ROLE, reads: deps.reads, fetch: deps.fetch });
      } catch (error) {
        if (error instanceof MachineRefusedError) throw new DemoRunError(error.code, error.message);
        throw new DemoRunError("machine-error", "the skill's machine could not be checked");
      }

      const readme = new TextEncoder().encode(DEMO_README);
      const body = {
        skill: SKILL_ID,
        version: skill.version,
        inputs: { [inputName]: [{ name: "README.md", mediaType: "text/markdown", size: readme.length, data: Buffer.from(readme).toString("base64") }] },
        run: runId,
      };
      const message = await sealInner(machine.hpkePublicKey, { v: 1, method: "POST", path: "/run", headers: {}, body });

      let paid;
      try {
        paid = await deps.payer.fetchPaying(
          `${machineUrl}${SEALED_PATH}`,
          { method: "POST", headers: { "content-type": "application/octet-stream" }, body: message.sealed.message },
          { role: SKILL_ROLE, agentId: machine.agentId, payee: machine.address, exactAmount: skill.price },
        );
      } catch (error) {
        if (error instanceof PaymentRefusedError) throw new DemoRunError(error.code, error.message);
        throw new DemoRunError("machine-unreachable", "the skill's machine did not answer");
      }
      if (paid.response.status !== 200) {
        if (paid.payment) await deps.payer.releaseUnsettled(paid.payment);
        throw new DemoRunError("machine-error", `the skill's machine answered HTTP ${paid.response.status}`);
      }
      let inner;
      try {
        inner = await openInner(message, new Uint8Array(await paid.response.arrayBuffer()));
      } catch {
        throw new DemoRunError("machine-error", "the skill's answer cannot be opened");
      }
      const receipt = await checkReceipt(inner.receipt, { signer: machine.address, role: SKILL_ROLE, payer: deps.payerAddress, skillVersion: skill.version, sent: message, sentBody: body });
      const paymentTxId = paid.payment?.transactionId ?? null;
      const common = {
        paymentTxId,
        paymentLink: paymentTxId ? hashscanTransactionUrl(paymentTxId) : null,
        receiptHash: receipt.ok ? receipt.receiptHash : null,
        amount: paid.payment ? formatUsdc(paid.payment.amount, { minFractionDigits: 2 }) : null,
      };
      if (inner.status !== 200) {
        if (paid.payment && !receipt.ok) await deps.payer.releaseUnsettled(paid.payment);
        throw new DemoRunError("skill-failed", `the skill answered status ${inner.status}`);
      }
      const outputs = RunOutputSchema.safeParse(inner.body);
      const result = outputs.success ? outputs.data.outputs.result : undefined;
      if (result === undefined) throw new DemoRunError("bad-result", "the sealed skill returned no result");
      const text = "data" in result ? Buffer.from(result.data, "base64").toString("utf8") : result.text;
      return { result: readTrappedResult(text), ...common };
    },
  };
}
