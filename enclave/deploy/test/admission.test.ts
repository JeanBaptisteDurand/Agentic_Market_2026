import { decodeHcsMessage, MachineProofMessageSchema, MachinesTopicMessageSchema, quoteKey } from "@am/sdk";
import { createMockAttester, parseTdxQuote, runtimeEventDigest, DSTACK_EVENT_TAG, type AttestationDocument, type Machine } from "@am/enclave-kit";
import { createTestMachine } from "@am/enclave-kit/testing";
import { bytesToHex, concat, hexToBytes, keccak256, recoverTypedDataAddress, sha256, stringToBytes, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import {
  ADMISSION_DOMAIN,
  ADMISSION_TYPE_STRING,
  ADMISSION_TYPES,
  checkIdentity,
  fetchAttestation,
  imageIdOf,
  machineProofMessage,
  renewQuote,
  MACHINE_FUNDING_TINYBARS,
  osIdOf,
  planAdmission,
  runAdmission,
  type AdmissionReads,
  type AdmissionWrites,
  type AttestedAdmission,
} from "../src/admission.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appComposeFor, deterministicJson, gatewayCompose } from "../src/compose.ts";

const REGISTRY = "0x00000000000000000000000000000000006b1a01" as const;
const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

const compose = gatewayCompose({
  name: "sealcell-gateway",
  image: `ghcr.io/example/sealcell-gateway@sha256:${"a".repeat(64)}`,
  imageVersion: "0.1.0",
  enclaveRegistry: `0x${"1".repeat(40)}`,
  redpillAcceptedComposeHashes: ["c".repeat(64)],
});

async function machineDoc(options: Parameters<typeof createMockAttester>[0] = {}): Promise<{ doc: AttestationDocument; machine: Machine }> {
  const t = await createTestMachine({ attester: createMockAttester({ appCompose: compose.appComposeJson, ...options }) });
  machines.push(t.machine);
  const doc = await fetchAttestation("https://gateway.example", async (url) => t.machine.app.request(new URL(url).pathname));
  return { doc, machine: t.machine };
}

/** A route C verifier that "verifies" the quote: its status, REPORTDATA and measurements as parsed. */
function verifierFor(doc: AttestationDocument, status = "UpToDate", overrides: { rtMr3?: Hex } = {}) {
  return {
    async verify(quote: Uint8Array) {
      const r = parseTdxQuote(quote);
      return { status, reportData: `${doc.reportData}${"00".repeat(32)}` as Hex, measurements: { mrTd: r.mrTd, rtMr0: r.rtMr0, rtMr1: r.rtMr1, rtMr2: r.rtMr2, rtMr3: overrides.rtMr3 ?? r.rtMr3 } };
    },
  };
}

function mockReads(
  overrides: Partial<Record<"osAllowed" | "imageAllowed" | "admitted" | "quoteUsed", boolean>> & { account?: string | null; wallet?: string | null; operator?: string | null; until?: number } = {},
): AdmissionReads & { expiry: number } {
  return {
    expiry: 1_797_600_000,
    osAllowed: async () => overrides.osAllowed ?? true,
    imageAllowed: async () => overrides.imageAllowed ?? true,
    quoteUsed: async () => overrides.quoteUsed ?? false,
    operatorOf: async () => overrides.operator ?? null,
    isAdmitted: async () => overrides.admitted ?? false,
    admissionExpiry: async () => overrides.until ?? 0,
    accountOf: async () => (overrides.account === undefined ? null : overrides.account),
    agentWalletOf: async () => overrides.wallet ?? null,
  };
}

function mockWrites() {
  const calls: Array<{ op: string; args: unknown }> = [];
  let seq = 40;
  const writes: AdmissionWrites = {
    async fund(evmAddress, tinybars) {
      calls.push({ op: "fund", args: { evmAddress, tinybars } });
      return { txId: "0.0.7019001-1796374800-000000001" };
    },
    async publish(topicId, message) {
      calls.push({ op: "publish", args: { topicId, message } });
      return { sequenceNumber: ++seq, txId: "0.0.7019001-1796374801-000000001" };
    },
    async admitRouteA(input) {
      calls.push({ op: "admitRouteA", args: input });
      return { txHash: `0x${"0a".repeat(32)}` as Hex };
    },
    async admitRouteC(input) {
      calls.push({ op: "admitRouteC", args: input });
      return { txHash: `0x${"0c".repeat(32)}` as Hex };
    },
  };
  return { writes, calls };
}

describe("the image fingerprints", () => {
  it("osId and imageId follow the contract's formulas (vectors from chisel)", () => {
    const m = { mrTd: `0x${"a1".repeat(48)}`, rtMr0: `0x${"b0".repeat(48)}`, rtMr1: `0x${"b1".repeat(48)}`, rtMr2: `0x${"b2".repeat(48)}` } as const;
    // chisel eval 'keccak256(abi.encodePacked(hex"a1…", hex"b0…", hex"b1…", hex"b2…", bytes32(0xcc…)))'
    expect(imageIdOf(m, `0x${"cc".repeat(32)}`)).toBe("0x89ce0f97efeefa94a9e9a57422a7036cafd45f6b8095c9d19dcd2e520069166c");
    expect(osIdOf(m)).toBe("0x050cd1ba5093dbbe64556fe7d3b48ffd2e6e72e27ecdcb7eff19ea58f4d0b587");
  });
});

describe("the admission plan", () => {
  it("passes every check for a machine that binds its keys, runs dstack 0.6.6 and our compose", async () => {
    const { doc } = await machineDoc();
    const plan = await planAdmission(doc, { machineUrl: "https://gateway.example", role: "inference", route: "A", vmSize: "tdx.small", reads: mockReads() });
    expect(plan.checks.filter((c) => !c.ok)).toEqual([]);
    expect(plan.ok).toBe(true);
    expect(plan.machine.composeHash).toBe(compose.composeHash);
    expect(plan.steps.map((s) => s.name)).toEqual(["fund", "admit-route-a", "publish-verdict", "operator", "erc8004"]);
    expect(plan.imageId).toBe(imageIdOf(plan.measurements!, compose.composeHash));
  });

  it("refuses REPORTDATA of other keys, a dev-box compose, dstack 0.6.7, a debug TD, an image not allowed", async () => {
    const { doc } = await machineDoc();
    const otherKeys = { ...doc, hpkePublicKey: `0x${"77".repeat(32)}` };
    const failed = async (d: AttestationDocument, reads = mockReads()) =>
      (await planAdmission(d, { machineUrl: "x", role: "inference", route: "A", vmSize: "tdx.small", reads })).checks.filter((c) => !c.ok).map((c) => c.name);
    expect(await failed(otherKeys)).toEqual(expect.arrayContaining(["reportdata", "quote-binds-keys"]));
    expect(await failed({ ...doc, dstack: "0.6.7" })).toEqual(["dstack-version"]);
    expect(await failed(doc, mockReads({ imageAllowed: false }))).toEqual(["image-allowed"]);
    expect(await failed({ ...doc, role: "fleet-host" })).toContain("role");

    const devCompose = parse(compose.dockerCompose) as { services: Record<string, unknown> };
    devCompose.services["dev-box"] = { image: `ghcr.io/example/dev@sha256:${"f".repeat(64)}`, privileged: true, pid: "host", network_mode: "host", uts: "host" };
    const devApp = JSON.stringify({ ...compose.appCompose, docker_compose_file: stringify(devCompose) });
    expect(await failed((await machineDoc({ appCompose: devApp })).doc)).toEqual(["compose-i14"]);
    expect(await failed({ ...doc, appCompose: compose.appComposeJson.replace("\"public_logs\":false", "\"public_logs\":true") })).toEqual(expect.arrayContaining(["compose-measured", "compose-i14"]));

    const debugDoc = (await machineDoc({ measurements: {} })).doc;
    const quote = toBytes(debugDoc.quote as Hex);
    quote[48 + 120] = 1;
    expect(await failed({ ...debugDoc, quote: `0x${Buffer.from(quote).toString("hex")}` })).toEqual(["not-debug"]);
  });

  it("asks for route C when MRCONFIGID does not bind the compose", async () => {
    const { doc } = await machineDoc({ bindComposeInMrConfigId: false });
    const a = await planAdmission(doc, { machineUrl: "x", role: "inference", route: "A", vmSize: "tdx.small", reads: mockReads() });
    expect(a.checks.find((c) => c.name === "mrconfigid")).toMatchObject({ ok: false });
    const c = await planAdmission(doc, { machineUrl: "x", role: "inference", route: "C", vmSize: "tdx.small", reads: mockReads() });
    expect(c.ok).toBe(true);
  });
});

describe("running the admission", () => {
  it("sends nothing in a dry run", async () => {
    const { doc } = await machineDoc();
    const plan = await planAdmission(doc, { machineUrl: "x", role: "inference", route: "A", vmSize: "tdx.small", reads: mockReads() });
    const { writes, calls } = mockWrites();
    const result = await runAdmission(doc, plan, { dryRun: true, reads: mockReads(), writes, machinesTopic: "0.0.7019020" });
    expect(result.dryRun).toBe(true);
    expect(calls).toEqual([]);
  });

  it("refuses to send anything when a check failed", async () => {
    const { doc } = await machineDoc();
    const plan = await planAdmission({ ...doc, dstack: "0.6.7" }, { machineUrl: "x", role: "inference", route: "A", vmSize: "tdx.small", reads: mockReads() });
    const { writes, calls } = mockWrites();
    await expect(runAdmission(doc, plan, { dryRun: false, reads: mockReads(), writes })).rejects.toThrow(/dstack-version/);
    expect(calls).toEqual([]);
  });

  it("route A: funds 25 HBAR, publishes the proof, admits with the exact quote and keys, publishes the verdict", async () => {
    const { doc } = await machineDoc();
    const plan = await planAdmission(doc, { machineUrl: "x", role: "inference", route: "A", vmSize: "tdx.small", reads: mockReads() });
    const { writes, calls } = mockWrites();
    const result = await runAdmission(doc, plan, { dryRun: false, reads: mockReads({ until: 1_797_600_000 }), writes, machinesTopic: "0.0.7019020" });
    expect(calls.map((c) => c.op)).toEqual(["fund", "publish", "admitRouteA", "publish"]);
    expect(calls[0]!.args).toEqual({ evmAddress: doc.address, tinybars: MACHINE_FUNDING_TINYBARS });
    expect(calls[2]!.args).toEqual({ quote: doc.quote, role: "inference", address: doc.address, hpkeKey: doc.hpkePublicKey });
    const proof = decodeHcsMessage(MachinesTopicMessageSchema, (calls[1]!.args as { message: Uint8Array }).message);
    expect(proof.ok && proof.message).toMatchObject({ type: "machine-proof", role: "inference", address: doc.address, osImage: "dstack-0.6.6", vmSize: "tdx.small" });
    const verdict = decodeHcsMessage(MachinesTopicMessageSchema, (calls[3]!.args as { message: Uint8Array }).message);
    expect(verdict.ok && verdict.message).toMatchObject({ type: "machine-verdict", route: "A", verdict: "admitted", proofSequence: 41, expiresAt: 1_797_600_000, imageId: plan.imageId });
    expect(result).toMatchObject({ funded: { tinybars: "2500000000" }, proofSequence: 41, verdictSequence: 42, admission: { route: "A" } });
  });

  it("route C: verifies the quote off chain, then the verifier signs the EIP-712 Admission for admitAttested", async () => {
    const { doc } = await machineDoc({ bindComposeInMrConfigId: false });
    const plan = await planAdmission(doc, { machineUrl: "x", role: "inference", route: "C", vmSize: "tdx.small", reads: mockReads({ account: "0.0.7019029" }) });
    const { writes, calls } = mockWrites();
    const verifierAccount = privateKeyToAccount(keccak256(toBytes("admission test: verifier key")));
    const signer = { address: verifierAccount.address.toLowerCase() as `0x${string}`, signTypedData: (args: Parameters<typeof verifierAccount.signTypedData>[0]) => verifierAccount.signTypedData(args) };
    const verified: Uint8Array[] = [];
    const inner = verifierFor(doc);
    const verifier = {
      async verify(quote: Uint8Array) {
        verified.push(quote);
        return inner.verify(quote);
      },
    };
    await runAdmission(doc, plan, { dryRun: false, reads: mockReads(), writes, machinesTopic: "0.0.7019020", enclaveRegistry: REGISTRY, verifier, signer, now: () => 1_796_900_000_000 });
    expect(calls.map((c) => c.op)).toEqual(["publish", "admitRouteC", "publish"]);
    expect(verified).toHaveLength(1);
    const { attested, signature } = calls[1]!.args as { attested: AttestedAdmission; signature: Hex };
    expect(attested).toMatchObject({ key: doc.address, role: "inference", hpkeKey: doc.hpkePublicKey, imageId: plan.imageId, quoteHash: plan.quoteHash, hcsTopic: 7_019_020n, hcsSequence: 41n, registry: REGISTRY });
    expect(attested.expiresAt).toBe(BigInt(1_796_900_000 + 8 * 86_400 - 600));
    const recovered = await recoverTypedDataAddress({ domain: ADMISSION_DOMAIN, types: ADMISSION_TYPES, primaryType: "Admission", message: attested, signature });
    expect(recovered).toBe(verifierAccount.address);
  });

  it("route C refuses a quote whose TCB status is not accepted", async () => {
    const { doc } = await machineDoc({ bindComposeInMrConfigId: false });
    const plan = await planAdmission(doc, { machineUrl: "x", role: "inference", route: "C", vmSize: "tdx.small", reads: mockReads({ account: "0.0.7019029" }) });
    const { writes, calls } = mockWrites();
    const signer = privateKeyToAccount(keccak256(toBytes("admission test: verifier key")));
    await expect(
      runAdmission(doc, plan, {
        dryRun: false,
        reads: mockReads(),
        writes,
        machinesTopic: "0.0.7019020",
        enclaveRegistry: REGISTRY,
        verifier: verifierFor(doc, "OutOfDate"),
        signer: { address: signer.address, signTypedData: (args) => signer.signTypedData(args) },
      }),
    ).rejects.toThrow(/OutOfDate/);
    expect(calls.map((c) => c.op)).toEqual([]); // verified before anything is paid or published
  });
});

describe("route C binds the compose through RTMR3 (I13, I14)", () => {
  const devCompose = (() => {
    const d = parse(compose.dockerCompose) as { services: Record<string, unknown> };
    d.services["dev-box"] = { image: `ghcr.io/example/dev@sha256:${"f".repeat(64)}`, privileged: true };
    return JSON.stringify({ ...compose.appCompose, docker_compose_file: stringify(d) });
  })();
  const devHash = sha256(stringToBytes(devCompose));
  const signer = privateKeyToAccount(keccak256(toBytes("admission test: verifier key")));
  const run = (doc: AttestationDocument, plan: Awaited<ReturnType<typeof planAdmission>>, verifier = verifierFor(doc)) => {
    const { writes, calls } = mockWrites();
    const promise = runAdmission(doc, plan, {
      dryRun: false,
      reads: mockReads(),
      writes,
      machinesTopic: "0.0.7019020",
      enclaveRegistry: REGISTRY,
      verifier,
      signer: { address: signer.address, signTypedData: (args) => signer.signTypedData(args) },
      now: () => 1_796_900_000_000,
    });
    return { promise, calls };
  };

  it("refuses a machine whose RTMR3 measured another compose than the one it serves", async () => {
    // the VM runs the dev-box compose (RTMR3 measures it) but serves our good compose and its hash
    const { doc } = await machineDoc({ bindComposeInMrConfigId: false, eventComposeHash: devHash });
    expect(doc.composeHash).toBe(compose.composeHash);
    const plan = await planAdmission(doc, { machineUrl: "x", role: "inference", route: "C", vmSize: "tdx.small", reads: mockReads() });
    expect(plan.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(["rtmr3-compose"]);
    expect(plan.imageId).not.toBe(imageIdOf(plan.measurements!, compose.composeHash));
    const { promise, calls } = run(doc, plan);
    await expect(promise).rejects.toThrow(/rtmr3-compose/);
    expect(calls).toEqual([]);
  });

  it("refuses an event log rewritten to name the good compose (it no longer replays to RTMR3)", async () => {
    const { doc } = await machineDoc({ bindComposeInMrConfigId: false, eventComposeHash: devHash });
    const payload = toBytes(compose.composeHash);
    const forged = (doc.eventLog as Array<Record<string, unknown>>).map((e) =>
      e["event"] === "compose-hash" ? { ...e, event_payload: Buffer.from(payload).toString("hex"), digest: Buffer.from(runtimeEventDigest(DSTACK_EVENT_TAG, "compose-hash", payload)).toString("hex") } : e,
    );
    const plan = await planAdmission({ ...doc, eventLog: forged }, { machineUrl: "x", role: "inference", route: "C", vmSize: "tdx.small", reads: mockReads() });
    expect(plan.checks.find((c) => c.name === "rtmr3-compose")).toMatchObject({ ok: false, detail: expect.stringMatching(/RTMR3/) });
    // only the payload changed, the digest kept: the digest no longer matches its payload
    const kept = (doc.eventLog as Array<Record<string, unknown>>).map((e) => (e["event"] === "compose-hash" ? { ...e, event_payload: Buffer.from(payload).toString("hex") } : e));
    const plan2 = await planAdmission({ ...doc, eventLog: kept }, { machineUrl: "x", role: "inference", route: "C", vmSize: "tdx.small", reads: mockReads() });
    expect(plan2.checks.find((c) => c.name === "rtmr3-compose")).toMatchObject({ ok: false, detail: expect.stringMatching(/digest/) });
  });

  it("takes RTMR3 from the verified quote, not from the parse: a mismatch signs nothing", async () => {
    const { doc } = await machineDoc({ bindComposeInMrConfigId: false });
    const plan = await planAdmission(doc, { machineUrl: "x", role: "inference", route: "C", vmSize: "tdx.small", reads: mockReads() });
    expect(plan.ok).toBe(true);
    const { promise, calls } = run(doc, plan, verifierFor(doc, "UpToDate", { rtMr3: `0x${"b3".repeat(48)}` }));
    await expect(promise).rejects.toThrow(/does not measure the compose/);
    expect(calls).toEqual([]);
  });
});

describe("the reviewed EnclaveRegistry (a quote admits once, admissions bound to their registry)", () => {
  it("signs exactly the contract's Admission type, with the registry address", () => {
    expect(ADMISSION_TYPE_STRING).toBe(
      "Admission(address key,string role,bytes32 hpkeKey,bytes32 imageId,bytes32 quoteHash,uint64 hcsTopic,uint64 hcsSequence,uint64 expiresAt,address registry)",
    );
  });

  it("refuses a used quote, and the machine gives a new one over the same keys", async () => {
    const { doc, machine } = await machineDoc();
    const used = await planAdmission(doc, { machineUrl: "x", role: "inference", route: "A", vmSize: "tdx.small", reads: mockReads({ quoteUsed: true }) });
    expect(used.ok).toBe(false);
    expect(used.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(["quote-unused"]);
    const fresh = await renewQuote("https://gateway.example", async (url, init) => machine.app.request(new URL(url).pathname, init));
    expect(fresh.quote).not.toBe(doc.quote);
    expect(fresh).toMatchObject({ address: doc.address, hpkePublicKey: doc.hpkePublicKey, reportData: doc.reportData });
    const reads = { ...mockReads(), quoteUsed: async (h: Hex) => h === used.quoteHash };
    const plan = await planAdmission(fresh, { machineUrl: "x", role: "inference", route: "A", vmSize: "tdx.small", reads });
    expect(plan.ok).toBe(true);
    expect(plan.quoteHash).toBe(keccak256(fresh.quote as Hex));
  });

  it("checks and signs the contract's quoteKey: appended bytes or another s are not a new quote (REGISTRY-2)", async () => {
    const { doc } = await machineDoc();
    // The mock's quote has no signature: give it the auth data size and a signature r ‖ s, as a real one has.
    const signed = concat([hexToBytes(doc.quote as Hex), new Uint8Array([128, 0, 0, 0]), toBytes(keccak256(toBytes("r"))), toBytes(keccak256(toBytes("s")))]);
    const seen: Hex[] = [];
    const reads = { ...mockReads(), quoteUsed: async (h: Hex) => (seen.push(h), false) };
    const plan = await planAdmission({ ...doc, quote: bytesToHex(signed) }, { machineUrl: "x", role: "inference", route: "A", vmSize: "tdx.small", reads });
    expect(plan.ok).toBe(true);
    expect(plan.quoteHash).toBe(quoteKey(signed));
    expect(plan.quoteHash).not.toBe(keccak256(signed));
    expect(seen).toEqual([plan.quoteHash]);
    const padded = concat([signed, new Uint8Array([0])]);
    const other = await planAdmission({ ...doc, quote: bytesToHex(padded) }, { machineUrl: "x", role: "inference", route: "A", vmSize: "tdx.small", reads });
    expect(other.quoteHash).toBe(plan.quoteHash);
  });

  it("sends nothing for a key admitted now, unless --renew; a renewal never ends before the current admission", async () => {
    const { doc } = await machineDoc({ bindComposeInMrConfigId: false });
    const reads = mockReads({ admitted: true, account: "0.0.7019029", quoteUsed: true, operator: "0x00000000000000000000000000000000000a11ce" });
    const plan = await planAdmission(doc, { machineUrl: "x", role: "inference", route: "C", vmSize: "tdx.small", reads });
    expect(plan).toMatchObject({ ok: true, admits: false, machine: { operator: "0x00000000000000000000000000000000000a11ce" } });
    const { writes, calls } = mockWrites();
    await runAdmission(doc, plan, { dryRun: false, reads, writes, machinesTopic: "0.0.7019020", enclaveRegistry: REGISTRY });
    expect(calls).toEqual([]);

    const later = mockReads({ admitted: true, account: "0.0.7019029", until: 1_796_900_000 + 9 * 86_400 });
    const renew = await planAdmission(doc, { machineUrl: "x", role: "inference", route: "C", vmSize: "tdx.small", reads: later, renew: true });
    expect(renew).toMatchObject({ ok: true, admits: true });
    const signer = privateKeyToAccount(keccak256(toBytes("admission test: verifier key")));
    await expect(
      runAdmission(doc, renew, {
        dryRun: false,
        reads: later,
        writes,
        machinesTopic: "0.0.7019020",
        enclaveRegistry: REGISTRY,
        verifier: verifierFor(doc),
        signer: { address: signer.address, signTypedData: (args) => signer.signTypedData(args) },
        now: () => 1_796_900_000_000,
      }),
    ).rejects.toThrow(/later than a new admission/);
    expect(calls.map((c) => c.op)).toEqual(["publish"]);
  });
});

describe("the identity after the admission", () => {
  it("wants the machine's own address as its ERC-8004 agent wallet", async () => {
    const { doc } = await machineDoc();
    const withId = { ...doc, erc8004: { agentId: "212" } };
    expect((await checkIdentity(withId, mockReads({ wallet: doc.address }))).ok).toBe(true);
    expect((await checkIdentity(withId, mockReads({ wallet: `0x${"9".repeat(40)}` }))).ok).toBe(false);
    expect((await checkIdentity(doc, mockReads())).ok).toBe(false);
  });
});

describe("the admission script never prints a key", () => {
  it("neither the verifier key nor the operator key is in the plan, the result or the signer", async () => {
    const { createAdmissionSigner } = await import("../src/adapters.ts");
    const verifierKey = keccak256(toBytes("admission test: verifier key, printed nowhere")).slice(2);
    const signer = createAdmissionSigner(verifierKey);
    const { doc } = await machineDoc({ bindComposeInMrConfigId: false });
    const plan = await planAdmission(doc, { machineUrl: "x", role: "inference", route: "C", vmSize: "tdx.small", reads: mockReads() });
    const { writes } = mockWrites();
    const result = await runAdmission(doc, plan, {
      dryRun: false,
      reads: mockReads({ until: 1_797_600_000 }),
      writes,
      machinesTopic: "0.0.7019020",
      enclaveRegistry: REGISTRY,
      verifier: verifierFor(doc),
      signer,
      now: () => 1_796_900_000_000,
    });
    const printed = JSON.stringify([result, signer, plan], (_k, v) => (typeof v === "bigint" ? v.toString() : v)).toLowerCase();
    expect(printed).not.toContain(verifierKey.toLowerCase());
    expect(result.admission?.route).toBe("C");
  });
});

describe("the admission of a skill machine (skill:<id>)", () => {
  const fixture = readFileSync(join(import.meta.dirname, "fixtures/skill-trapped-demo.docker-compose.yml"), "utf8");
  const skillApp = (dockerCompose: string) => appComposeFor("sealcell-trapped-demo", dockerCompose, ["HEDERA_JSON_RPC_BACKUP_URL", "MACHINE_OPERATOR", "PUBLIC_URL"]);
  const hashOf = (app: Record<string, unknown>) => sha256(stringToBytes(deterministicJson(app)));

  async function skillDoc(dockerCompose: string) {
    const t = await createTestMachine({ role: "skill:trapped-demo", config: { skillVersion: "1.0.0" }, attester: createMockAttester({ appCompose: deterministicJson(skillApp(dockerCompose)) }) });
    machines.push(t.machine);
    return fetchAttestation("https://skill.example", async (url) => t.machine.app.request(new URL(url).pathname));
  }
  const failed = (plan: Awaited<ReturnType<typeof planAdmission>>) => plan.checks.filter((c) => !c.ok).map((c) => c.name);

  it("is refused without the compose built from the registered inputs, and passes with it", async () => {
    const doc = await skillDoc(fixture);
    const options = { machineUrl: "x", role: "skill:trapped-demo", route: "A" as const, vmSize: "tdx.small", reads: mockReads() };
    expect(failed(await planAdmission(doc, options))).toContain("compose-expected");
    const expected = hashOf(skillApp(fixture));
    expect(doc.composeHash).toBe(expected);
    const plan = await planAdmission(doc, { ...options, expectedComposeHash: expected });
    expect(failed(plan)).not.toContain("compose-expected");
    expect(failed(plan)).not.toContain("compose-i14");
    // another compose (another worker image, or other inputs): refused
    expect(failed(await planAdmission(doc, { ...options, expectedComposeHash: `0x${"0".repeat(64)}` }))).toContain("compose-expected");
  });

  it("runs the skill machine's checks on the served app-compose: a worker that skips the supervisor is refused even when its hash is the expected one", async () => {
    const doc0 = parse(fixture) as { services: { worker: Record<string, unknown> } };
    doc0.services.worker["entrypoint"] = ["node", "/app/src/cli.ts"];
    const bad = stringify(doc0);
    const doc = await skillDoc(bad);
    const plan = await planAdmission(doc, { machineUrl: "x", role: "skill:trapped-demo", route: "A", vmSize: "tdx.small", reads: mockReads(), expectedComposeHash: hashOf(skillApp(bad)) });
    expect(failed(plan)).toContain("compose-i14");
    expect(plan.checks.find((c) => c.name === "compose-i14")!.detail).toContain("worker: entrypoint is not allowed");
    await expect(runAdmission(doc, plan, { dryRun: true, reads: mockReads() })).rejects.toThrow(/compose-i14/);
  });
});

describe("the machine-proof message names the machine's public URL (discovery)", () => {
  async function proofWith(publicUrl: string | null | undefined) {
    const { doc } = await machineDoc();
    const plan = await planAdmission(doc, { machineUrl: "x", role: "inference", route: "A", vmSize: "tdx.small", reads: mockReads() });
    const { writes, calls } = mockWrites();
    await runAdmission(doc, plan, { dryRun: false, reads: mockReads({ until: 1_797_600_000 }), writes, machinesTopic: "0.0.7019020", ...(publicUrl !== undefined ? { publicUrl } : {}) });
    const proof = decodeHcsMessage(MachinesTopicMessageSchema, (calls[1]!.args as { message: Uint8Array }).message);
    if (!proof.ok || proof.message.type !== "machine-proof") throw new Error("the machine-proof message does not parse with the sdk schema");
    return { doc, message: proof.message, raw: machineProofMessage(doc, "tdx.small", publicUrl) };
  }

  it("a public https host name is published, normalized, and parses with the sdk schema", async () => {
    const { message, raw } = await proofWith("https://Seller.Example-Host.org/base/");
    expect(message.publicUrl).toBe("https://seller.example-host.org/base");
    expect(MachineProofMessageSchema.parse(message).publicUrl).toBe("https://seller.example-host.org/base");
    expect(decodeHcsMessage(MachinesTopicMessageSchema, raw)).toMatchObject({ ok: true, message: { publicUrl: "https://seller.example-host.org/base" } });
    expect((await proofWith("https://abc123-8080.dstack-prod5.phala.network")).message.publicUrl).toBe("https://abc123-8080.dstack-prod5.phala.network");
  });

  it("an http, IP, keyed, special-use or odd URL is left out (the message still parses)", async () => {
    for (const url of [
      "http://seller.example-host.org",
      "https://203.0.113.7",
      "https://203.0.113.7:8443/x",
      "https://[2001:db8::1]",
      "https://user:pass@seller.example-host.org",
      "https://seller.example-host.org/?key=abc",
      "https://seller.example-host.org/#frag",
      "https://localhost:8080",
      "https://machine.internal",
      "https://seller.example",
      "https://seller.test",
      "https://seller.local",
      "https://seller.example-host.org/a/../b",
      "ftp://seller.example-host.org",
      "",
      null,
    ]) {
      const { message, raw } = await proofWith(url);
      expect(message.publicUrl, String(url)).toBeUndefined();
      expect(new TextDecoder().decode(raw)).not.toContain("publicUrl");
    }
    expect((await proofWith(undefined)).message.publicUrl).toBeUndefined();
  });
});
