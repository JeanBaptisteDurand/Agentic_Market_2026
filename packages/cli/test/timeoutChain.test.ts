/**
 * The time limits a paid skill call goes through, read from the real configs, from the inside out
 * (docs/contracts/skill-machine.md § 2.1): each outer limit must end after the inner ones, so the
 * payer always gets the innermost report, and no client gives up while a machine may still settle.
 *
 *   worker's own deadline (video-cut) < supervisor's limit (`worker.timeoutMs`)
 *   < the gate's wait for one run (limit + `DEFAULT_GRACE_MS`), summed over the runs, plus the plan
 *     budget and the gate's steps (`workBudgetMs`)
 *   ≤ the kit's request limit (`requestTimeoutMs`, counted from the body's receipt: the payment's
 *     verification and the payer's look-up are inside it), capped by the payment's window on Hedera
 *   < the request limit plus the settlement (`FACILITATOR_TIMEOUT_MS`)
 *   < what the client waits once its body is sent: `skill_run`'s `SKILL_RUN_TIMEOUT_MS`, and Node's
 *     fetch, 300 s for the headers (undici's `headersTimeout`, counted after the body is sent).
 *
 * Not on the path of `skill_run`: the bridge (Claude Code's AI calls only) and our edge Caddy
 * (`ops/vps`, the site and its services; the demo runner answers 202 at once and is polled). Phala's
 * gateway in front of each machine: its time limits are not published (see the contract).
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { TransferTransaction } from "@hiero-ledger/sdk";
import { DEFAULT_REQUEST_TIMEOUT_MS, FACILITATOR_TIMEOUT_MS, SETTLEMENT_MARGIN_MS } from "@am/enclave-kit";
import { describe, expect, it } from "vitest";
import { GATE_STEPS_MS, PLAN_BUDGET_MS, workBudgetMs } from "../../../enclave/skill-base/src/budget.ts";
import { GateConfigSchema, type GateConfig } from "../../../enclave/skill-base/src/config.ts";
import { DEFAULT_GRACE_MS } from "../../../enclave/skill-base/src/worker.ts";
import { SKILL_CREDIT_PATH as GATE_CREDIT_PATH } from "../../../enclave/skill-base/src/credit.ts";
import { LIMITS as VIDEO_CUT_LIMITS } from "../../../skills/video-cut/src/limits.ts";
import { SKILL_CREDIT_PATH, SKILL_RUN_TIMEOUT_MS, skillRunWaitMs, transferAllowanceMs } from "../src/mcp/skills.ts";

const repo = path.resolve(import.meta.dirname, "../../..");

/** Node's fetch (undici) gives up waiting for response headers after 300 s by default, counted once the body is sent. */
const UNDICI_HEADERS_TIMEOUT_MS = 300_000;
/** The `@hiero-ledger/sdk` client backdates a transaction id's valid start by 3 to 8 s (`Timestamp.generate`). */
const HEDERA_MAX_JITTER_MS = 8_000;

/** The least queue a skill that lets calls wait (`maxWaiting` > 0) must keep: the time a waiting call may still wait. */
const MIN_QUEUE_MARGIN_MS = 30_000;

/** The payer's transfer as @x402/hedera 2.33.0 signs it: the SDK's default valid duration, less its backdating. */
const windowMs = new TransferTransaction().transactionValidDuration * 1000 - HEDERA_MAX_JITTER_MS;
/** What the kit lets the work use of that window (it stops the work `SETTLEMENT_MARGIN_MS` before its end). */
const usableWindowMs = windowMs - SETTLEMENT_MARGIN_MS;

const skills: Array<{ id: string; config: GateConfig }> = readdirSync(path.join(repo, "skills"))
  .filter((id) => existsSync(path.join(repo, "skills", id, "machine/gate.json")))
  .map((id) => ({ id, config: GateConfigSchema.parse(JSON.parse(readFileSync(path.join(repo, "skills", id, "machine/gate.json"), "utf8"))) }));

describe("the time limits of a paid skill call, inside out, on the real configs", () => {
  it("reads every shipped skill's gate config", () => {
    expect(skills.map((s) => s.id).sort()).toEqual(expect.arrayContaining(["_template", "trapped-demo", "video-cut"]));
  });

  it("video-cut's worker ends its own run (and says TIMEOUT) before the supervisor kills it", () => {
    const videoCut = skills.find((s) => s.id === "video-cut")!.config;
    expect(VIDEO_CUT_LIMITS.runTimeoutMs).toBeLessThan(videoCut.worker.timeoutMs);
  });

  for (const { id, config } of skills) {
    it(`${id}: the gate's worst case (every run, its grace, the plan, the gate's steps) fits in the request limit`, () => {
      const runs = config.driver === "video-cut" ? 2 : 1;
      expect(workBudgetMs(config)).toBe(runs * (config.worker.timeoutMs + DEFAULT_GRACE_MS) + (config.driver === "video-cut" ? PLAN_BUDGET_MS : 0) + GATE_STEPS_MS);
      expect(workBudgetMs(config)).toBeLessThanOrEqual(config.requestTimeoutMs);
    });

    it(`${id}: a call that waits for the worker keeps a useful queue (or the skill lets none wait)`, () => {
      // the kit gives a call the request limit or the payment's window, whichever ends sooner; a
      // call that waited is served only while that still covers the worst case (src/gate.ts)
      const margin = Math.min(config.requestTimeoutMs, usableWindowMs) - workBudgetMs(config);
      if (config.maxWaiting > 0) expect(margin, `${id}: ${margin} ms of queue for ${config.maxWaiting} waiting calls`).toBeGreaterThanOrEqual(MIN_QUEUE_MARGIN_MS);
    });

    it(`${id}: the request limit plus the settlement ends before every client deadline (no client leaves while the machine may settle)`, () => {
      // the request limit counts from the body's receipt, so the payment's verification is inside it; the settlement comes after
      const answeredBy = config.requestTimeoutMs + FACILITATOR_TIMEOUT_MS;
      expect(answeredBy).toBeLessThan(SKILL_RUN_TIMEOUT_MS);
      expect(answeredBy).toBeLessThan(UNDICI_HEADERS_TIMEOUT_MS);
      // what skill_run waits in all is that, plus the two uploads at the least pace the machine accepts
      expect(skillRunWaitMs(1_000_000) - 2 * transferAllowanceMs(1_000_000)).toBe(SKILL_RUN_TIMEOUT_MS);
    });
  }

  it("skill_run's own deadline fires before Node's (its clear machine-timeout, not undici's error)", () => {
    expect(SKILL_RUN_TIMEOUT_MS).toBeLessThan(UNDICI_HEADERS_TIMEOUT_MS);
    expect(DEFAULT_REQUEST_TIMEOUT_MS).toBeLessThan(SKILL_RUN_TIMEOUT_MS);
  });

  it("the payment's window on Hedera: the skills whose worst case passes it are known, and paid with the prepaid credit every gate sells", () => {
    expect(windowMs).toBe(112_000);
    // video-cut's worst case (≈ 232 s) cannot be paid by one x402 transfer (the kit would cut such a
    // call at the window: 504, not charged). skill_run buys the machine's one-call credit first
    // (`POST /v1/credits`, settled at once: it does no work), so the run itself has the skill's
    // whole request limit (docs/contracts/enclave-api.md, "Prepaid skill credit"). Closed on 4/12 (polish5's request 1).
    const overWindow = skills.filter(({ config }) => workBudgetMs(config) > usableWindowMs).map((s) => s.id);
    expect(overWindow).toEqual(["video-cut"]);
    // every gate registers the credit route (enclave/skill-base/src/gate.ts), and skill_run buys
    // one before every run when the machine sells it (packages/cli/test/skillCredit.test.ts, which
    // also covers an older machine without the route: paid per call). skill_run buys at the path
    // every gate sells at
    expect(SKILL_CREDIT_PATH).toBe(GATE_CREDIT_PATH);
  });

  it("our edge (ops/vps) is not on a skill call's path and sets no time limit that a long call could meet", () => {
    for (const file of ["ops/vps/Caddyfile.sealcell", "ops/vps/Caddyfile.front"]) {
      const caddy = readFileSync(path.join(repo, file), "utf8").replace(/^\s*#.*$/gm, "");
      expect(caddy, file).not.toMatch(/sealed/);
      // Caddy 2's reverse_proxy has no response timeout unless one is set
      expect(caddy, file).not.toMatch(/timeout/);
    }
  });
});
