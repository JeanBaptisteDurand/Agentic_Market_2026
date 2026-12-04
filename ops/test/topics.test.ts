import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTopicsCli } from "../src/cli/createTopics.ts";
import { mirrorKeyMatches, type MirrorTopic, type TopicCreator, type TopicReader } from "../src/topics.ts";
import { readPrivateKey } from "../src/keys.ts";
import { FAKE_MACHINE_VERIFIER_KEY, FAKE_PLATFORM_KEY, FAKE_VERIFIER_KEY, REPO_ROOT, capture, keyForms, tempDeployments } from "./helpers.ts";

const ENV = {
  PLATFORM_ACCOUNT_ID: "0.0.7001",
  PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY,
  VERIFIER_PRIVATE_KEY: FAKE_VERIFIER_KEY,
  VERIFIER_KEY: FAKE_MACHINE_VERIFIER_KEY,
};
const pub = (key: string) => readPrivateKey({ K: key }, "K")!.publicKey;

/** A fake Hedera: topics created in memory, read back as the mirror node shows them. */
function fakeHedera() {
  const topics = new Map<string, MirrorTopic>();
  let next = 7019020;
  const creator: TopicCreator = {
    async create({ memo, adminKey, submitKeys }) {
      const id = `0.0.${next++}`;
      const submitKey = submitKeys.length === 1 ? { type: "ECDSA_SECP256K1", key: submitKeys[0]! } : { type: "ProtobufEncoded", key: `2a${submitKeys.map((k) => `3a21${k}`).join("")}` };
      topics.set(id, { memo, adminKey: { type: "ECDSA_SECP256K1", key: adminKey }, submitKey, deleted: false });
      return { topicId: id, txId: `0.0.7001-1796380000-00000000${next % 10}` };
    },
  };
  const reader: TopicReader = { get: async (id) => topics.get(id) ?? null };
  return { topics, creator, reader, factory: () => ({ creator, close: () => {} }) };
}

describe("create-topics", () => {
  it("dry run: prints the plan, sends nothing, writes nothing, and never prints a key", async () => {
    const d = tempDeployments();
    const before = readFileSync(d.path, "utf8");
    const io = capture();
    const hedera = fakeHedera();
    const code = await createTopicsCli(["--dry-run", "--deployments", d.path], { env: ENV, ...io }, { creator: hedera.factory, reader: hedera.reader });
    expect(code).toBe(0);
    expect(hedera.topics.size).toBe(0);
    expect(readFileSync(d.path, "utf8")).toBe(before);
    const text = io.text();
    expect(text).toContain('machines: create, memo "sealcell:machines"');
    expect(text).toContain('skills: create, memo "hcs-2:0:86400"');
    expect(text).toContain("verify: create");
    expect(text).toContain("submit key (any one of): platform (from PLATFORM_PRIVATE_KEY), machine verifier (from VERIFIER_KEY)");
    expect(text).toContain("submit key (any one of): skill verifier (from VERIFIER_PRIVATE_KEY)");
    for (const key of [FAKE_PLATFORM_KEY, FAKE_VERIFIER_KEY, FAKE_MACHINE_VERIFIER_KEY]) for (const form of keyForms(key)) expect(text).not.toContain(form);
  });

  it("dry run without the skill verifier: the plan is incomplete (exit 1) and names the missing setting", async () => {
    const d = tempDeployments();
    const io = capture();
    const code = await createTopicsCli(["--dry-run", "--deployments", d.path], { env: { PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY }, ...io });
    expect(code).toBe(1);
    expect(io.text()).toContain("missing: SKILL_VERIFIER_PUBLIC_KEY or VERIFIER_PRIVATE_KEY");
  });

  it("creates the three topics and changes only `topics` in the deployments file", async () => {
    const d = tempDeployments();
    const before = d.read();
    const hedera = fakeHedera();
    const io = capture();
    const code = await createTopicsCli(["--deployments", d.path], { env: ENV, ...io }, { creator: hedera.factory, reader: hedera.reader, checkOptions: { attempts: 1, delayMs: 0 } });
    expect(code).toBe(0);
    const after = d.read();
    expect(after.topics).toEqual({ machines: "0.0.7019020", skills: "0.0.7019021", verify: "0.0.7019022" });
    const { topics: _a, ...restAfter } = after;
    const { topics: _b, ...restBefore } = before;
    expect(restAfter).toEqual(restBefore);
    expect(Object.keys(after)).toEqual(Object.keys(before));
    // the keys on the topics are the ones of the spec
    const machines = hedera.topics.get("0.0.7019020")!;
    expect(mirrorKeyMatches(machines.submitKey!, [pub(FAKE_PLATFORM_KEY), pub(FAKE_MACHINE_VERIFIER_KEY)])).toBe(true);
    expect(hedera.topics.get("0.0.7019021")!.submitKey).toEqual({ type: "ECDSA_SECP256K1", key: pub(FAKE_PLATFORM_KEY) });
    expect(hedera.topics.get("0.0.7019022")!.submitKey).toEqual({ type: "ECDSA_SECP256K1", key: pub(FAKE_VERIFIER_KEY) });
    expect(io.text()).toContain("https://hashscan.io/testnet/topic/0.0.7019022");
    expect(io.text()).not.toContain("@");
    for (const key of [FAKE_PLATFORM_KEY, FAKE_VERIFIER_KEY]) for (const form of keyForms(key)) expect(io.text()).not.toContain(form);
  });

  it("keeps a topic already in the file (never a second one)", async () => {
    const d = tempDeployments((doc) => (doc.topics.machines = "0.0.6000001"));
    const hedera = fakeHedera();
    hedera.topics.set("0.0.6000001", { memo: "sealcell:machines", adminKey: { type: "ECDSA_SECP256K1", key: pub(FAKE_PLATFORM_KEY) }, submitKey: { type: "ECDSA_SECP256K1", key: pub(FAKE_PLATFORM_KEY) }, deleted: false });
    const io = capture();
    const code = await createTopicsCli(["--deployments", d.path, "--only", "machines,skills"], { env: ENV, ...io }, { creator: hedera.factory, reader: hedera.reader, checkOptions: { attempts: 1, delayMs: 0 } });
    expect(code).toBe(0);
    expect(d.read().topics).toEqual({ machines: "0.0.6000001", skills: "0.0.7019020", verify: "" });
    expect(io.text()).toContain("machines: keep 0.0.6000001");
  });

  it("fails the check when the mirror node shows another submit key", async () => {
    const d = tempDeployments();
    const hedera = fakeHedera();
    const reader: TopicReader = { get: async (id) => ({ ...(await hedera.reader.get(id))!, submitKey: null }) };
    const io = capture();
    const code = await createTopicsCli(["--deployments", d.path, "--only", "skills"], { env: ENV, ...io }, { creator: hedera.factory, reader, checkOptions: { attempts: 1, delayMs: 0 } });
    expect(code).toBe(1);
    expect(io.text()).toContain("no submit key");
  });

  it("refuses mainnet: HEDERA_NETWORK, a mainnet mirror node, a deployments file for another chain", async () => {
    const d = tempDeployments();
    for (const env of [{ ...ENV, HEDERA_NETWORK: "mainnet" }, { ...ENV, MIRROR_NODE_URL: "https://mainnet.mirrornode.hedera.com" }]) {
      const io = capture();
      expect(await createTopicsCli(["--dry-run", "--deployments", d.path], { env, ...io })).toBe(1);
      expect(io.text()).toMatch(/testnet only/);
    }
    const other = tempDeployments((doc) => (doc.chainId = 295));
    const io = capture();
    expect(await createTopicsCli(["--dry-run", "--deployments", other.path], { env: ENV, ...io })).toBe(1);
    expect(io.text()).toContain("not for Hedera testnet");
  });

  it("says 'not deployed yet' without a deployments file", async () => {
    const io = capture();
    expect(await createTopicsCli(["--dry-run", "--deployments", "/nonexistent/hedera-testnet.json"], { env: ENV, ...io })).toBe(1);
    expect(io.text()).toContain("not deployed yet");
  });

  it("a key that cannot be read is named, never quoted", async () => {
    const d = tempDeployments();
    const bad = `zz${"5e".repeat(31)}`;
    const io = capture();
    expect(await createTopicsCli(["--dry-run", "--deployments", d.path], { env: { ...ENV, PLATFORM_PRIVATE_KEY: bad }, ...io })).toBe(1);
    expect(io.text()).toContain("PLATFORM_PRIVATE_KEY is not an ECDSA secp256k1 private key");
    expect(io.text()).not.toContain("5e5e5e5e");
  });

  it("the script itself runs its dry run (node, type stripping)", () => {
    const d = tempDeployments();
    const out = execFileSync(process.execPath, [join(REPO_ROOT, "ops/scripts/create-topics.ts"), "--dry-run", "--deployments", d.path], {
      env: { PATH: process.env.PATH ?? "", ...ENV },
      encoding: "utf8",
    });
    expect(out).toContain("dry run: nothing sent; the plan is complete");
    for (const form of keyForms(FAKE_PLATFORM_KEY)) expect(out).not.toContain(form);
  });
});

describe("mirrorKeyMatches", () => {
  it("one key: exact; a key list: each key inside the protobuf bytes", () => {
    expect(mirrorKeyMatches({ type: "ECDSA_SECP256K1", key: "03ab" }, ["03ab"])).toBe(true);
    expect(mirrorKeyMatches({ type: "ECDSA_SECP256K1", key: "03ab" }, ["03ac"])).toBe(false);
    expect(mirrorKeyMatches({ type: "ProtobufEncoded", key: "2a3a2103ab3a2102cd" }, ["03ab", "02cd"])).toBe(true);
    expect(mirrorKeyMatches({ type: "ProtobufEncoded", key: "2a3a2103ab" }, ["03ab", "02cd"])).toBe(false);
  });
});
