import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { associateUsdcCli } from "../src/cli/associateUsdc.ts";
import { createTopicsCli } from "../src/cli/createTopics.ts";
import { publishSkillCli } from "../src/cli/publishSkill.ts";
import { readDeployments } from "../src/deploymentsFile.ts";
import { NetworkRefused, assertNetwork, assertNetworkChainId, assertTestnet, mirrorNodeUrl } from "../src/env.ts";
import { assertLocalNetworkLive, type LocalLiveDeps } from "../src/localLive.ts";
import { networkClient } from "../src/hiero.ts";
import { readPrivateKey } from "../src/keys.ts";
import { HEDERA_LOCAL_CHAIN_ID, isLocalHostname, localRehearsal } from "../src/localRehearsal.ts";
import type { MirrorTopic, TopicCreator, TopicReader } from "../src/topics.ts";
import { FAKE_PLATFORM_KEY, FAKE_VERIFIER_KEY, capture, tempDeployments } from "./helpers.ts";

/** Every address on this machine, the setting on: the only combination that turns the local mode on. */
const LOCAL = {
  HEDERA_LOCAL_REHEARSAL: "1",
  HEDERA_JSON_RPC_URL: "http://127.0.0.1:7546",
  MIRROR_NODE_URL: "http://127.0.0.1:5551",
};

/** The local network's answers, faked: the relay's chain id and the mirror node's nodes. Records every URL asked. */
function fakeLocalNetwork(options: { chainId?: string; nodes?: string[] } = {}): LocalLiveDeps & { asked: string[] } {
  const asked: string[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  return {
    asked,
    fetch: async (url) => {
      asked.push(url);
      if (url === LOCAL.HEDERA_JSON_RPC_URL) return json({ jsonrpc: "2.0", id: 1, result: options.chainId ?? "0x12a" });
      if (url.startsWith(`${LOCAL.MIRROR_NODE_URL}/api/v1/network/nodes`)) return json({ nodes: (options.nodes ?? ["0.0.3"]).map((n) => ({ node_account_id: n })) });
      return new Response("not found", { status: 404 });
    },
  };
}

const localFile = () =>
  tempDeployments((doc) => {
    doc.network = "hedera-local";
    doc.chainId = 298;
  });

describe("guarded local mode (rehearsal)", () => {
  it("is off without the setting: chain 298 and an http mirror node are refused as before", () => {
    expect(localRehearsal({})).toBeNull();
    expect(localRehearsal({ HEDERA_LOCAL_REHEARSAL: "0" })).toBeNull();
    expect(() => assertNetworkChainId({}, HEDERA_LOCAL_CHAIN_ID)).toThrow(NetworkRefused);
    expect(() => assertNetworkChainId({ HEDERA_JSON_RPC_URL: LOCAL.HEDERA_JSON_RPC_URL, MIRROR_NODE_URL: LOCAL.MIRROR_NODE_URL }, 298)).toThrow(/not Hedera testnet/);
    expect(() => mirrorNodeUrl({ MIRROR_NODE_URL: "http://127.0.0.1:5551" })).toThrow(/https/);
    expect(() => assertNetworkChainId({}, 296)).not.toThrow();
  });

  it("is on only with the setting AND every address on this machine; then 298 is the only chain id accepted", () => {
    const local = localRehearsal(LOCAL);
    expect(local).toMatchObject({ chainId: 298, jsonRpcUrl: "http://127.0.0.1:7546", mirrorNodeUrl: "http://127.0.0.1:5551", consensusNode: "127.0.0.1:50211", nodeAccountId: "0.0.3", mirrorGrpc: "127.0.0.1:5600" });
    expect(mirrorNodeUrl(LOCAL)).toBe("http://127.0.0.1:5551");
    expect(() => assertNetworkChainId(LOCAL, 298)).not.toThrow();
    // a tunnel from localhost to a real network answers its own chain id: refused
    expect(() => assertNetworkChainId(LOCAL, 296)).toThrow(/not the local network/);
    expect(() => assertNetworkChainId(LOCAL, 295)).toThrow(NetworkRefused);
    expect(localRehearsal({ ...LOCAL, HEDERA_JSON_RPC_URL: "http://localhost:7546/", MIRROR_NODE_URL: "http://[::1]:5551", HEDERA_NETWORK: "local" })).not.toBeNull();
  });

  it("refuses, with the setting on, any address that is not on this machine (never falls back to testnet)", () => {
    const cases: Array<Record<string, string>> = [
      { ...LOCAL, HEDERA_JSON_RPC_URL: "https://testnet.hashio.io/api" },
      { ...LOCAL, MIRROR_NODE_URL: "https://testnet.mirrornode.hedera.com" },
      { ...LOCAL, HEDERA_MIRROR_NODE_URL: "https://mainnet-public.mirrornode.hedera.com" },
      { ...LOCAL, HEDERA_JSON_RPC_URL: "http://localhost.attacker.example:7546" },
      { ...LOCAL, HEDERA_JSON_RPC_URL: "http://127.0.0.1.nip.io:7546" },
      { ...LOCAL, HEDERA_JSON_RPC_URL: "http://user:pass@127.0.0.1:7546" },
      { ...LOCAL, HEDERA_LOCAL_NODE: "0.testnet.hedera.com:50211" },
      { ...LOCAL, HEDERA_LOCAL_MIRROR_GRPC: "hcs.testnet.mirrornode.hedera.com:5600" },
      { ...LOCAL, HEDERA_JSON_RPC_BACKUP_URL: "http://127.0.0.1:9999" },
      { ...LOCAL, HEDERA_NETWORK: "testnet" },
      { ...LOCAL, HEDERA_LOCAL_REHEARSAL: "true" },
      { HEDERA_LOCAL_REHEARSAL: "1", MIRROR_NODE_URL: LOCAL.MIRROR_NODE_URL },
      { HEDERA_LOCAL_REHEARSAL: "1", HEDERA_JSON_RPC_URL: LOCAL.HEDERA_JSON_RPC_URL },
    ];
    for (const env of cases) {
      expect(() => localRehearsal(env), JSON.stringify(env)).toThrow(NetworkRefused);
      expect(() => assertNetworkChainId(env, 298), JSON.stringify(env)).toThrow(NetworkRefused);
      expect(() => mirrorNodeUrl(env), JSON.stringify(env)).toThrow(NetworkRefused);
    }
    expect(isLocalHostname("localhost")).toBe(true);
    expect(isLocalHostname("localhost.example")).toBe(false);
  });

  it("errors never quote the value of a setting", () => {
    try {
      localRehearsal({ ...LOCAL, HEDERA_JSON_RPC_URL: "https://secret-key-123456@relay.example/abc" });
    } catch (e) {
      expect(String(e)).not.toContain("secret-key-123456");
      expect(String(e)).toContain("HEDERA_JSON_RPC_URL");
    }
  });

  it("reads a local deployments file only in local mode, and never the testnet one in local mode", () => {
    const local = localFile();
    const testnet = tempDeployments();
    expect(readDeployments(local.path, LOCAL).deployments.contracts.EnclaveRegistry?.contractId).toBe("0.0.7019009");
    expect(() => readDeployments(local.path, {})).toThrow(/not for Hedera testnet/);
    expect(() => readDeployments(testnet.path, LOCAL)).toThrow(/not for the local network/);
    expect(() => assertNetwork(LOCAL, { network: "hedera-testnet", chainId: 296 })).toThrow(NetworkRefused);
    expect(() => assertNetwork(LOCAL, { network: "hedera-local", chainId: 298 })).not.toThrow();
    expect(() => assertNetwork({}, { network: "hedera-local", chainId: 298 })).toThrow(NetworkRefused);
    expect(() => assertNetwork({}, { network: "hedera-testnet", chainId: 296 })).not.toThrow();
  });

  it("the testnet-only guard refuses the local mode outright (scripts without a local mode sign with a testnet client)", () => {
    expect(() => assertTestnet(LOCAL)).toThrow(/no local mode/);
    expect(() => assertTestnet(LOCAL, { network: "hedera-local", chainId: 298 })).toThrow(/no local mode/);
    expect(() => assertTestnet({})).not.toThrow();
  });

  it("associate-usdc in local mode: refuses before any read or send unless the relay answers 298, then uses the local USDC stand-in (never testnet's 0.0.429274)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ops-assoc-local-"));
    const external = join(dir, "external.json");
    writeFileSync(external, JSON.stringify({ usdc: { tokenId: "0.0.1038", address: "0x000000000000000000000000000000000000040e", decimals: 6 } }));
    const env = { ...LOCAL, REHEARSAL_EXTERNAL_FILE: external, PLATFORM_ACCOUNT_ID: "0.0.1002", PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY };
    for (const tunnel of [fakeLocalNetwork({ chainId: "0x128" }), fakeLocalNetwork({ chainId: "0x127" }), fakeLocalNetwork({ nodes: ["0.0.4"] })]) {
      const io = capture();
      const touched: string[] = [];
      const code = await associateUsdcCli(["--only", "platform"], { env, ...io }, {
        usdcBalance: async () => {
          touched.push("read");
          return null;
        },
        associate: async () => {
          touched.push("send");
          return { txId: "0.0.1002-1796380000-000000001" };
        },
        live: tunnel,
        delayMs: 0,
      });
      expect(code).toBe(1);
      expect(touched).toEqual([]);
    }
    const io = capture();
    const tokens: string[] = [];
    let associated = false;
    const code = await associateUsdcCli(["--only", "platform"], { env, ...io }, {
      usdcBalance: async (_e, _id, tokenId) => {
        tokens.push(tokenId);
        return associated ? 0n : null;
      },
      associate: async (_e, _spec, tokenId) => {
        tokens.push(tokenId);
        associated = true;
        return { txId: "0.0.1002-1796380000-000000001" };
      },
      live: fakeLocalNetwork(),
      delayMs: 0,
    });
    expect(code, io.text()).toBe(0);
    expect(new Set(tokens)).toEqual(new Set(["0.0.1038"]));
    expect(io.text()).toContain("LOCAL Hedera network (rehearsal): Circle USDC stand-in 0.0.1038");
  });

  it("the Hedera SDK client is the local node only in local mode (no connection is opened here)", () => {
    const key = readPrivateKey({ K: FAKE_PLATFORM_KEY }, "K")!;
    const local = networkClient(LOCAL, "0.0.1002", key);
    expect(Object.keys(local.network)).toEqual(["127.0.0.1:50211"]);
    local.close();
    const testnet = networkClient({}, "0.0.1002", key);
    expect(Object.keys(testnet.network).some((n) => n.includes("127.0.0.1"))).toBe(false);
    testnet.close();
  });

  it("create-topics in local mode writes the topic ids into the local file, and says LOCAL", async () => {
    const d = localFile();
    const topics = new Map<string, MirrorTopic>();
    let next = 1050;
    const creator: TopicCreator = {
      async create({ memo, adminKey, submitKeys }) {
        const id = `0.0.${next++}`;
        topics.set(id, { memo, adminKey: { type: "ECDSA_SECP256K1", key: adminKey }, submitKey: { type: "ECDSA_SECP256K1", key: submitKeys[0]! }, deleted: false });
        return { topicId: id, txId: `0.0.1002-1796380000-00000000${next % 10}` };
      },
    };
    const reader: TopicReader = { get: async (id) => topics.get(id) ?? null };
    const io = capture();
    const env = { ...LOCAL, PLATFORM_ACCOUNT_ID: "0.0.1002", PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY, VERIFIER_PRIVATE_KEY: FAKE_VERIFIER_KEY };
    const code = await createTopicsCli(["--deployments", d.path], { env, ...io }, { creator: () => ({ creator, close: () => {} }), reader, checkOptions: { attempts: 1, delayMs: 0 }, local: fakeLocalNetwork() });
    expect(code, io.text()).toBe(0);
    expect(io.text()).toContain("local network checked: the relay answers chain id 298");
    expect(d.read().topics).toEqual({ machines: "0.0.1050", skills: "0.0.1051", verify: "0.0.1052" });
    expect(d.read().network).toBe("hedera-local");
    expect(io.text()).toContain("LOCAL Hedera network (rehearsal)");
    // the same run without the setting refuses the local file before anything is sent
    const io2 = capture();
    const refused = await createTopicsCli(["--deployments", d.path], { env: { PLATFORM_ACCOUNT_ID: "0.0.1002", PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY, VERIFIER_PRIVATE_KEY: FAKE_VERIFIER_KEY }, ...io2 }, { creator: () => ({ creator, close: () => {} }), reader });
    expect(refused).toBe(1);
    expect(io2.text()).toContain("not for Hedera testnet");
  });

  it("create-topics in local mode refuses before any creation when the relay is not chain 298 (a tunnel to testnet or mainnet), does not answer, or the mirror node lacks the local node", async () => {
    const env = { ...LOCAL, PLATFORM_ACCOUNT_ID: "0.0.1002", PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY, VERIFIER_PRIVATE_KEY: FAKE_VERIFIER_KEY };
    const cases: Array<{ local: LocalLiveDeps; says: RegExp }> = [
      // a tunnel from 127.0.0.1:7546 to testnet's relay
      { local: fakeLocalNetwork({ chainId: "0x128" }), says: /chain id 296, not the local network/ },
      { local: fakeLocalNetwork({ chainId: "0x127" }), says: /chain id 295/ },
      { local: fakeLocalNetwork({ nodes: ["0.0.4"] }), says: /does not list the local consensus node/ },
      { local: { fetch: async () => new Response("down", { status: 502 }) }, says: /did not answer eth_chainId/ },
    ];
    for (const { local, says } of cases) {
      const d = localFile();
      let created = 0;
      const creator: TopicCreator = {
        async create() {
          created++;
          return { topicId: "0.0.1050", txId: "0.0.1002-1796380000-000000001" };
        },
      };
      const io = capture();
      const code = await createTopicsCli(["--deployments", d.path], { env, ...io }, { creator: () => ({ creator, close: () => {} }), reader: { get: async () => null }, checkOptions: { attempts: 1, delayMs: 0 }, local });
      expect(code, io.text()).toBe(1);
      expect(created).toBe(0);
      expect(io.text()).toMatch(says);
      expect(d.read().topics).toEqual({ machines: "", skills: "", verify: "" });
    }
  });

  it("the live check asks only local URLs and runs only in local mode", async () => {
    const net = fakeLocalNetwork();
    await expect(assertLocalNetworkLive(LOCAL, net)).resolves.toMatchObject({ chainId: 298 });
    expect(net.asked).toHaveLength(2);
    expect(net.asked.every((u) => u.startsWith("http://127.0.0.1:"))).toBe(true);
    await expect(assertLocalNetworkLive({}, fakeLocalNetwork())).rejects.toThrow(NetworkRefused);
  });

  it("publish-skill in local mode refuses a relay that answers 296 before anything is signed", async () => {
    const d = localFile();
    const io = capture();
    let wrote = 0;
    const writer = {
      publish: async () => {
        wrote++;
        return { txId: "x" };
      },
      submit: async () => {
        wrote++;
        return { txId: "x", sequenceNumber: 1 };
      },
      close: () => {},
    };
    const env = { ...LOCAL, SKILL_CREATOR_ACCOUNT_ID: "0.0.1003", SKILL_CREATOR_PRIVATE_KEY: FAKE_PLATFORM_KEY };
    const code = await publishSkillCli(["skills/_template", "--image-id", `0x${"ab".repeat(32)}`, "--deployments", d.path], { env, ...io }, { writer: () => writer, local: fakeLocalNetwork({ chainId: "0x128" }) });
    expect(code).toBe(1);
    expect(wrote).toBe(0);
    expect(io.text()).toMatch(/not the local network/);
  });
});
