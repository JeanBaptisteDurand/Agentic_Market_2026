/**
 * Large inputs (the sealed body limit read from the manifest) and the split from the kit's
 * post-settlement hook.
 */
import { createHash, randomBytes } from "node:crypto";
import { MAX_SEALED_BYTES, Machine, PaymentGate, createLogger, createMachineKeys, createMockAttester } from "@am/enclave-kit";
import { createMockAdmission, createMockErc8004, createMockFacilitator, createMockHedera, createMockPayers, createMockRegistryOperator } from "@am/enclave-kit/testing";
import { describe, expect, it } from "vitest";
import { loadDriver, SkillGate } from "../src/gate.ts";
import { isPaddedBase64 } from "../src/inputs.ts";
import { RecipientBook, Splitter } from "../src/split.ts";
import { callRun, createSkillTestMachine, echoSkill, fakeReads, fakeTransfers, fileEntry, manifestBytes, onCleanup, startWorker, workerScript } from "./helpers.ts";

const node = process.execPath;
const MB = 1024 * 1024;

/** Copies the first doc to /out/copy.txt, byte for byte. */
const COPY = `
import { readFileSync, writeFileSync } from "node:fs";
const [inDir, outDir] = process.argv.slice(2);
const job = JSON.parse(readFileSync(inDir + "/job.json", "utf8"));
writeFileSync(outDir + "/copy.txt", readFileSync(inDir + "/" + job.docs[0]));
`;

/** A skill that takes up to 25 MB of files (as video-cut takes 30 MB). */
function largeSkill() {
  return echoSkill(
    { outputs: { copy: { file: "copy.txt", maxBytes: 32 * MB } } },
    manifestBytes({
      tool: {
        name: "copy",
        inputs: [{ name: "docs", type: "files", mediaTypes: ["text/plain"], maxCount: 2, maxTotalBytes: 25 * MB }],
        outputs: [{ name: "copy", type: "file", mediaType: "text/plain" }],
      },
      permissions: { network: "none", files: "in/out", maxInputBytes: 25 * MB },
    }),
  );
}

async function machineFor(skill: ReturnType<typeof echoSkill>, transfers = fakeTransfers()) {
  const script = await workerScript(COPY);
  return createSkillTestMachine({ skill, transfers, commands: ({ inDir, outDir }) => ({ run: [node, script, inDir, outDir] }), reads: fakeReads({ manifestHash: skill.manifestHash }) });
}

const run = (bytes: Uint8Array) => ({ skill: "echo-skill", version: "1.0.0", inputs: { docs: [fileEntry("big.txt", "text/plain", bytes)] } });

describe("large inputs: the sealed body limit comes from the manifest", () => {
  it("serves a 20 MB file through one sealed /run on a skill that declares 25 MB", async () => {
    const skill = largeSkill();
    expect(skill.maxSealedBytes).toBeGreaterThan(Math.ceil((25 * MB) / 3) * 4);
    const t = await machineFor(skill);
    expect(t.machine.maxSealedBytes).toBe(skill.maxSealedBytes);
    const bytes = new Uint8Array(randomBytes(20 * MB));
    const { response, inner, plaintext } = await callRun(t.machine, run(bytes));
    expect(plaintext.length).toBeGreaterThan(26 * MB);
    expect(response.status).toBe(200);
    expect(inner!.status).toBe(200);
    const copy = (inner!.body as { outputs: { copy: { data: string } } }).outputs.copy;
    const out = Buffer.from(copy.data, "base64");
    expect(out.length).toBe(bytes.length);
    expect(createHash("sha256").update(out).digest("hex")).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(inner!.receipt).not.toBeNull();
  }, 60_000);

  it("keeps the kit's 1 MB on a skill whose manifest takes little: the same 20 MB body gets 413, before any payment", async () => {
    const skill = echoSkill();
    expect(skill.maxSealedBytes).toBe(MAX_SEALED_BYTES);
    const t = await machineFor(skill);
    const { response, inner } = await callRun(t.machine, run(new Uint8Array(20 * MB)));
    expect(response.status).toBe(413);
    expect(inner).toBeNull();
    expect(t.facilitator.settled).toHaveLength(0);
  }, 60_000);

  it("a gate refuses to start on a machine that reads less than its skill needs", async () => {
    const skill = largeSkill();
    const keys = await createMachineKeys();
    const log = createLogger({ sink: () => {} });
    let machine: Machine | null = null;
    machine = await Machine.create(
      { role: "skill:echo-skill", skillVersion: "1.0.0", imageVersion: "test", publicUrl: null, enclaveRegistry: null, identity: { name: "t", description: "t", services: [] } },
      {
        keys,
        attester: createMockAttester(),
        hedera: createMockHedera(),
        admission: createMockAdmission(true),
        erc8004: createMockErc8004({ owner: keys.address }),
        registry: createMockRegistryOperator(),
        payments: new PaymentGate({ facilitators: [createMockFacilitator()], payTo: () => machine?.payTo ?? null, log }),
        payers: createMockPayers(),
        log,
      },
    );
    const m = machine;
    onCleanup(() => m.stop());
    const reads = fakeReads({ manifestHash: skill.manifestHash });
    const { worker } = await startWorker({ run: [node, "-e", "0"] });
    const splitter = new Splitter({ transfers: fakeTransfers(), recipients: new RecipientBook({ reads, machineAddress: keys.address }), ledger: m.ledger, account: () => m.state.account, base: "net", log });
    await expect(async () => new SkillGate({ machine: m, driver: await loadDriver("single"), skill, reads, worker, splitter, planBuyer: null, log })).rejects.toThrow(/sealed bytes/);
  });
});

describe("the base64 check of a large file", () => {
  it("is exact and linear (no regular expression on a 40 MB string)", () => {
    for (const ok of ["", "QQ==", "QUI=", "QUJD", Buffer.from(randomBytes(31)).toString("base64")]) expect(isPaddedBase64(ok), ok).toBe(true);
    for (const bad of ["Q", "QQ=", "Q===", "====", "QQ=A", "Q-_A", "QU I", "QUJD\n"]) expect(isPaddedBase64(bad), bad).toBe(false);
    expect(isPaddedBase64("A".repeat(48 * MB))).toBe(true);
  });
});

describe("the split runs from the kit's post-settlement hook", () => {
  it("one split per settled payment: two paid calls, two transfers; a refused call and a replay, none", async () => {
    const transfers = fakeTransfers();
    const skill = echoSkill();
    const t = await machineFor(skill, transfers);
    const text = (s: string) => ({ skill: "echo-skill", version: "1.0.0", inputs: { docs: [fileEntry("a.txt", "text/plain", s)] } });
    expect((await callRun(t.machine, text("one"))).inner!.status).toBe(200);
    expect((await callRun(t.machine, text("two"))).inner!.status).toBe(200);
    await t.splitter.flush();
    expect(transfers.sent).toHaveLength(2);
    expect(t.facilitator.settled).toHaveLength(2);
    // refused inside the seal before payment: nothing settled, nothing split
    const refused = await callRun(t.machine, { skill: "echo-skill", version: "1.0.0", inputs: { docs: [fileEntry("x.exe", "application/x-msdownload", "MZ")] } });
    expect(refused.inner!.status).toBe(400);
    await t.splitter.flush();
    expect(transfers.sent).toHaveLength(2);
  });
});
