import { hashscanTransactionUrl, isHashscanUrl, verifyReceipt } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { callRun, CREATOR, createSkillTestMachine, echoSkill, fakeReads, fileEntry, ledgerLines, OPERATOR, PLATFORM, workerScript } from "./helpers.ts";

const node = process.execPath;

/** The creator's worker of the echo skill: /out/copy.txt = the first doc, then the note; refuses "refuse"; sleeps on "slow". */
const ECHO = `
import { readFileSync, writeFileSync } from "node:fs";
const [inDir, outDir] = process.argv.slice(2);
const job = JSON.parse(readFileSync(inDir + "/job.json", "utf8"));
const text = readFileSync(inDir + "/" + job.docs[0], "utf8");
if (text === "refuse") process.exit(2);
if (text === "crash") process.exit(1);
if (text === "slow") await new Promise((r) => setTimeout(r, 600));
writeFileSync(outDir + "/copy.txt", text + "|" + (job.note ?? "") + "|" + (job.run ?? ""));
`;

async function echoMachine(options: { reads?: ReturnType<typeof fakeReads>; config?: Record<string, unknown>; logSink?: (line: string) => void } = {}) {
  const skill = echoSkill(options.config ?? {});
  const script = await workerScript(ECHO);
  return createSkillTestMachine({
    skill,
    commands: ({ inDir, outDir }) => ({ run: [node, script, inDir, outDir] }),
    reads: options.reads ?? fakeReads({ manifestHash: skill.manifestHash }),
    ...(options.logSink ? { logSink: options.logSink } : {}),
  });
}

const body = (text: string, extra: Record<string, unknown> = {}) => ({ skill: "echo-skill", version: "1.0.0", inputs: { docs: [fileEntry("notes.txt", "text/plain", text)], note: "n" }, ...extra });

describe("a sealed run through the gate", () => {
  it("round-trips files through /run: 402, payment, worker, outputs, receipt, revenue and split lines", async () => {
    const t = await echoMachine();
    const first = await callRun(t.machine, body("hello"), { pay: false });
    expect(first.response.status).toBe(402);
    const { response, inner, plaintext } = await callRun(t.machine, body("hello", { run: "c".repeat(32) }));
    expect(response.status).toBe(200);
    expect(inner!.status).toBe(200);
    const copy = (inner!.body as { outputs: { copy: { mediaType: string; data: string } } }).outputs.copy;
    expect(copy.mediaType).toBe("text/plain");
    expect(Buffer.from(copy.data, "base64").toString()).toBe(`hello|n|${"c".repeat(32)}`);
    // the machine's receipt (I9)
    const receipt = await verifyReceipt(inner!.receipt, { expectedSigner: t.keys.address });
    expect(receipt.ok).toBe(true);
    expect(inner!.receipt!.receipt).toMatchObject({ role: "skill:echo-skill", skillVersion: "1.0.0", payer: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4", amount: "50000" });
    void plaintext;
    // the split: one transfer, three recipients, from the chain
    await t.splitter.flush();
    expect(t.transfers.sent).toHaveLength(1);
    expect(t.transfers.sent[0]!.legs.map((l) => [l.account, l.amount])).toEqual([
      [CREATOR.account, 42_500n],
      [OPERATOR.account, 5_000n],
      [PLATFORM.account, 2_500n],
    ]);
    await t.machine.ledger.flush();
    // the split may be written before the revenue: both follow the same settlement
    const lines = ledgerLines(t.hedera).filter((l) => l.kind !== "hbar-fee").sort((a, b) => a.kind.localeCompare(b.kind));
    expect(lines.map((l) => [l.kind, l.amount, l.counterparty])).toEqual([
      ["revenue", "50000", "0.0.8001"],
      ["usdc-cost", "50000", CREATOR.account],
    ]);
    for (const line of lines) {
      const link = hashscanTransactionUrl(line.txId!);
      expect(isHashscanUrl(link)).toBe(true);
    }
    // the folders are empty again
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(t.inDir)).toEqual([]);
    // GET /skill: public facts, with HashScan links without @
    const described = (await (await t.machine.app.request("/skill")).json()) as { splits: Array<{ link: string }>; price: string; registry: { status: string } };
    expect(described.price).toBe("0.05");
    expect(described.registry.status).toBe("verified");
    expect(described.splits[0]!.link).not.toContain("@");
  });

  it("refuses bad inputs inside the seal before asking for any payment", async () => {
    const t = await echoMachine();
    const { response, inner } = await callRun(t.machine, { skill: "echo-skill", version: "1.0.0", inputs: { docs: [fileEntry("x.exe", "application/x-msdownload", "MZ")] } });
    expect(response.status).toBe(200);
    expect(inner).toMatchObject({ status: 400, receipt: null });
    expect(t.facilitator.verified).toHaveLength(0);
  });

  it("does not serve (503, nothing charged) a skill that is not verified or flagged, or whose manifest differs on chain (I5)", async () => {
    for (const reads of [fakeReads({ record: { status: "pending" } }), fakeReads({ record: { status: "revoked" } }), fakeReads({ manifestHash: `0x${"11".repeat(32)}` }), fakeReads({ record: null })]) {
      const skill = echoSkill();
      const fixed = reads.skill;
      // keep the record's hash only when the case does not change it
      reads.skill = async (id, version) => {
        const r = await fixed.call(reads, id, version);
        return r && r.manifestHash === `0x${"00".repeat(32)}` ? { ...r, manifestHash: skill.manifestHash } : r;
      };
      const t = await echoMachine({ reads });
      const { response } = await callRun(t.machine, body("hello"));
      expect(response.status).toBe(503);
      expect(t.facilitator.verified).toHaveLength(0);
    }
  });

  it("charges nothing when the worker refuses or fails", async () => {
    const t = await echoMachine();
    const refused = await callRun(t.machine, body("refuse"));
    expect(refused.inner).toMatchObject({ status: 422, receipt: null });
    const crashed = await callRun(t.machine, body("crash"));
    expect(crashed.inner).toMatchObject({ status: 500, receipt: null });
    expect(t.facilitator.settled).toHaveLength(0);
    await t.splitter.flush();
    expect(t.transfers.sent).toHaveLength(0);
  });

  it("runs one call per payer, and one at a time on the worker (busy beyond the queue)", async () => {
    const t = await echoMachine({ config: { maxWaiting: 0 } });
    const [a, b] = await Promise.all([callRun(t.machine, body("slow")), callRun(t.machine, body("slow"))]);
    const statuses = [a.inner!.status, b.inner!.status].sort();
    expect(statuses).toEqual([200, 429]);
    const [c, d] = await Promise.all([callRun(t.machine, body("slow"), { payer: "0.0.8001" }), callRun(t.machine, body("slow"), { payer: "0.0.8002" })]);
    expect([c.inner!.status, d.inner!.status].sort()).toEqual([200, 503]);
    // a refused call is not charged
    expect(t.facilitator.settled).toHaveLength(2);
  });

  it("never logs the inputs or the outputs", async () => {
    const logs: string[] = [];
    const t = await echoMachine({ logSink: (line) => logs.push(line) });
    const secret = "TOP-SECRET-CONTENT-4242";
    const { inner } = await callRun(t.machine, body(secret));
    expect(inner!.status).toBe(200);
    await t.splitter.flush();
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join("\n")).not.toContain(secret);
    expect(logs.join("\n")).not.toContain(Buffer.from(secret).toString("base64"));
  });

  it("serves a payment once: the same payment on a second call is refused", async () => {
    const t = await echoMachine();
    const { sealInnerRequest } = await import("@am/enclave-kit");
    const { payFor } = await import("@am/enclave-kit/testing");
    const post = async (message: Uint8Array, headers: Record<string, string> = {}) =>
      t.machine.app.request("/sealed/v1", { method: "POST", body: message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers } });
    const one = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: body("one") });
    const { header } = payFor(await post(one.message));
    expect((await post(one.message, { "payment-signature": header })).status).toBe(200);
    const two = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/run", body: body("two") });
    expect((await post(two.message, { "payment-signature": header })).status).toBe(402);
    expect(t.facilitator.settled).toHaveLength(1);
  });
});
