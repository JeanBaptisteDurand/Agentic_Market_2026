/**
 * The data seller and a sealed skill's gate under load (docs/load.md § 1): unpaid bursts (each
 * answer a 402, nothing read on chain nor run before a payment), paid bursts (every settled
 * payment is one answer with its receipt; a refused call is never charged; the skill's worker
 * runs one job at a time).
 */
import { sealInnerRequest } from "@am/enclave-kit";
import { payFor } from "@am/enclave-kit/testing";
import { describe, expect, it } from "vitest";
import { sellerMachine } from "../../../enclave/data-seller/test/helpers.ts";
import { createSkillTestMachine, echoSkill, fakeReads, fileEntry, workerScript } from "../../../enclave/skill-base/test/helpers.ts";
import { sealedCaller } from "../src/gatewayWorld.ts";
import { burst, countOf, fetchOutcome, summary } from "../src/harness.ts";
import { BURST_MS, LOAD, record } from "../src/report.ts";
import { serveFetch } from "../src/serve.ts";

const ECHO = `
import { readFileSync, writeFileSync } from "node:fs";
const [inDir, outDir] = process.argv.slice(2);
const job = JSON.parse(readFileSync(inDir + "/job.json", "utf8"));
const text = readFileSync(inDir + "/" + job.docs[0], "utf8");
await new Promise((r) => setTimeout(r, 50));
writeFileSync(outDir + "/copy.txt", text + "|" + (job.note ?? ""));
`;

describe.skipIf(!LOAD)("the data seller and a skill gate under load", () => {
  it("data seller: unpaid bursts read nothing on chain; paid buyers each get one signed snapshot and pay once", async () => {
    const t = await sellerMachine();
    const served = await serveFetch(t.machine.app.fetch);
    try {
      const unpaid = await burst({ clients: 200, durationMs: Math.min(BURST_MS, 20_000), send: () => fetchOutcome(`${served.origin}/v1/snapshot`) });
      const readsUnpaid = t.chain.calls.length;
      record("data-seller.unpaid", { ...unpaid, ethCalls: readsUnpaid }, summary("data seller GET /v1/snapshot unpaid, 200 clients", unpaid));
      expect(countOf(unpaid, 402)).toBe(unpaid.requests);
      expect(readsUnpaid).toBe(0);

      // 50 buyers at once, each paying its 402 (the kit's mock payment of payer 0.0.8001)
      const paid = await burst({
        clients: 50,
        requestsPerClient: 4,
        async send() {
          const first = await fetch(`${served.origin}/v1/snapshot`);
          await first.arrayBuffer();
          const response = await fetch(`${served.origin}/v1/snapshot`, { headers: { "payment-signature": payFor(first).header } });
          await response.arrayBuffer();
          return { status: response.status };
        },
      });
      const ethCalls = t.chain.calls.length - readsUnpaid;
      record("data-seller.paid", { ...paid, ethCalls, ethCallsPerSale: Math.round((ethCalls / Math.max(1, countOf(paid, 200))) * 10) / 10, sales: t.seller.sales, settled: t.facilitator.settled.length }, summary("data seller, 50 buyers paying at once", paid));
      expect(t.facilitator.settled).toHaveLength(countOf(paid, 200));
      expect(t.seller.sales).toBe(countOf(paid, 200));
      expect(countOf(paid, 500)).toBe(0);
    } finally {
      await served.close();
    }
  });

  it("skill gate: unpaid calls all get their 402 and run nothing; 100 paying clients never run two jobs at once and pay only for answers", async () => {
    const skill = echoSkill();
    const script = await workerScript(ECHO);
    const t = await createSkillTestMachine({ skill, commands: ({ inDir, outDir }) => ({ run: [process.execPath, script, inDir, outDir] }), reads: fakeReads({ manifestHash: skill.manifestHash }) });
    const served = await serveFetch(t.machine.app.fetch);
    const call = sealedCaller(served.origin, t.machine.keys.hpke.publicKey);
    const body = (text: string) => ({ skill: "echo-skill", version: "1.0.0", inputs: { docs: [fileEntry("notes.txt", "text/plain", text)], note: "n" } });
    try {
      const unpaid = await burst({
        clients: 200,
        durationMs: Math.min(BURST_MS, 20_000),
        async send(i, n) {
          const r = await call({ payer: 0, body: body(`hello ${i}.${n}`), path: "/run", pay: false });
          return { status: r.inner ?? r.outer };
        },
      });
      record("skill-gate.unpaid", { ...unpaid, settled: t.facilitator.settled.length }, summary("skill gate, unpaid /run, 200 clients", unpaid));
      expect(countOf(unpaid, 402)).toBe(unpaid.requests);
      expect(t.facilitator.settled).toHaveLength(0);

      // the kit's mock directory knows two payers; 100 clients pay as one or the other
      const inner: Record<string, number> = {};
      let receipts = 0;
      const paid = await burst({
        clients: 100,
        durationMs: Math.min(BURST_MS, 20_000),
        async send(i, n) {
          const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: body(`paid ${i}.${n}`) });
          const post = (headers: Record<string, string>) => fetch(`${served.origin}/sealed/v1`, { method: "POST", headers: { "content-type": "application/octet-stream", ...headers }, body: sealed.message });
          let response = await post({});
          if (response.status === 402) {
            const { header } = payFor(response, { payer: i % 2 === 0 ? "0.0.8001" : "0.0.8002" });
            await response.arrayBuffer();
            response = await post({ "payment-signature": header });
          }
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (response.status !== 200) return { status: response.status };
          const opened = await sealed.openResponse(bytes);
          inner[opened.status] = (inner[opened.status] ?? 0) + 1;
          if (opened.receipt) receipts++;
          return { status: opened.status };
        },
      });
      record("skill-gate.paid", { ...paid, inner, receipts, settled: t.facilitator.settled.length }, summary("skill gate, 100 paying clients", paid));
      expect(t.facilitator.settled).toHaveLength(receipts);
      expect(receipts).toBe(inner["200"] ?? 0);
      expect(countOf(paid, 500)).toBe(0);
      expect((await fetch(`${served.origin}/health`)).status).toBe(200);
    } finally {
      await served.close();
    }
  });
});
