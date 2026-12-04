/**
 * Tests written by the mutation lane (docs/mutation.md): each kills a mutant of a guard that
 * survived every other test of this package. The mutant's id is in the test's name.
 */
import { sealInnerRequest, type Machine } from "@am/enclave-kit";
import { payFor } from "@am/enclave-kit/testing";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { workBudgetMs } from "../src/budget.ts";
import { decodeSkillCreditToken, skillCreditProofMessage, type SkillCreditPurchase } from "../src/credit.ts";
import { SplitError, splitAmounts } from "../src/split.ts";
import { createSkillTestMachine, echoSkill, fakeReads, fileEntry, TEST_GRACE_MS, workerScript } from "./helpers.ts";

// Remix's public test account 0.0.8001 (the payer the mock directory knows): not a secret.
const PAYER = privateKeyToAccount("0x503f38a9c967ed597e47fe25643985f032b072db8075426a92110f82df48dfcb");

describe("the split, the cases the other tests left open", () => {
  it("M113: a negative amount is never split", () => {
    expect(() => splitAmounts(-1n, { creator: 9_000, operator: 500, platform: 500 })).toThrow(SplitError);
  });
});

describe("the payment window check of a skill call (red team 2, G1), the cases the other tests left open", () => {
  it("M124: a credit's call is not refused by the per-call window, even when its request limit is exactly the skill's worst case", async () => {
    // the gate's own budget: the test worker's grace (TEST_GRACE_MS), not the default one, or the
    // request limit would exceed the gate's budget and the mutant's window check would never fire
    const budget = workBudgetMs(echoSkill().config, TEST_GRACE_MS);
    const skill = echoSkill({ requestTimeoutMs: budget });
    const script = await workerScript(`
import { readFileSync, writeFileSync } from "node:fs";
const [inDir, outDir] = process.argv.slice(2);
const job = JSON.parse(readFileSync(inDir + "/job.json", "utf8"));
writeFileSync(outDir + "/copy.txt", readFileSync(inDir + "/" + job.docs[0], "utf8"));
`);
    // a clock that moves a millisecond at each read: the call has a little less than its limit when it starts
    let t = Date.now();
    const m = await createSkillTestMachine({ skill, commands: ({ inDir, outDir }) => ({ run: [process.execPath, script, inDir, outDir] }), reads: fakeReads({ manifestHash: skill.manifestHash }), now: () => ++t });
    const machine: Machine = m.machine;
    const ask = (headers: Record<string, string> = {}) => machine.app.request("/v1/credits", { method: "POST", body: "{}", headers: { "content-type": "application/json", ...headers } });
    const bought = await ask({ "payment-signature": payFor(await ask()).header });
    expect(bought.status).toBe(200);
    const { token } = (await bought.json()) as SkillCreditPurchase;
    const body = { skill: "echo-skill", version: "1.0.0", inputs: { docs: [fileEntry("notes.txt", "text/plain", "hello")], note: "n" } };
    const proof = await PAYER.signMessage({ message: skillCreditProofMessage(decodeSkillCreditToken(token)!.id, body) });
    const sealed = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body, headers: { "x-credit-token": token, "x-credit-proof": proof } });
    const response = await machine.app.request("/sealed/v1", { method: "POST", body: sealed.message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream" } });
    expect(response.status).toBe(200);
    const inner = await sealed.openResponse(new Uint8Array(await response.arrayBuffer()));
    expect(inner.status).toBe(200);
    expect(inner.receipt).not.toBeNull();
  });
});
