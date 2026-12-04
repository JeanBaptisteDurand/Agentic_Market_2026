import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { AccountId, CustomFeeLimit, CustomFixedFee, Hbar, PrivateKey, TokenId, TopicMessageSubmitTransaction, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { describe, expect, it } from "vitest";
import { registerHolCli, type RegisterHolDeps } from "../src/hol/cli.ts";
import type { HolChain } from "../src/hol/hedera.ts";
import { readHolRecord } from "../src/hol/record.ts";
import { holRegistryUrl, httpHolRegistry, inspectRegistryTransaction, mirrorTopicCustomFees, topicFeesRefusal, type HolRegistry, type TopicFeeReader } from "../src/hol/registry.ts";
import { mirrorProfileReader, type ProfileReader } from "../src/hol/standards.ts";
import { hcs1Decode } from "../src/hol/formats.ts";
import { fakeMirrorFetch } from "./holMirror.ts";
import { FAKE_PLATFORM_KEY, REPO_ROOT, capture, keyForms, tempDeployments } from "./helpers.ts";

const FIXTURE = join(REPO_ROOT, "ops/test/fixtures/hol/public-data.example.json");
const FAKE_HOL_KEY = `0x${"3c".repeat(32)}`;
const ENV = { HOL_ACCOUNT_ID: "0.0.7019600", HOL_PRIVATE_KEY: FAKE_HOL_KEY, PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY };
const BASE_ARGS = ["--site", "https://sealcell.example.org", "--public-data", FIXTURE, "--skill", "video-cut", "--agent", "0.0.7019100/dca-1"];

function registerTx(payer: string, accountInMessage: string, options: { fee?: number; message?: string; limits?: CustomFeeLimit[]; nodes?: number[] } = {}): Uint8Array {
  const tx = new TopicMessageSubmitTransaction()
    .setTopicId("0.0.7019999")
    .setMessage(options.message ?? JSON.stringify({ p: "hcs-10", op: "register", account_id: accountInMessage, m: "Registering AI agent." }))
    .setTransactionId(TransactionId.generate(AccountId.fromString(payer)))
    .setNodeAccountIds((options.nodes ?? [3]).map((n) => new AccountId(n)))
    .setMaxTransactionFee(new Hbar(options.fee ?? 1));
  if (options.limits) tx.setCustomFeeLimits(options.limits);
  return tx.freeze().toBytes();
}

const hbarLimit = (hbar: number) => new CustomFeeLimit().setAccountId("0.0.7019601").setFees([new CustomFixedFee().setAmount(new Hbar(hbar).toTinybars())]);

/** The hiero protobuf codec (a dependency of the hiero SDK), to forge bytes the SDK would not build. */
const proto = createRequire(createRequire(import.meta.url).resolve("@hiero-ledger/sdk"))("@hiero-ledger/proto").proto;

/** A two-chunk register message whose second chunk is paid by another account (the hiero SDK accepts it). */
function twoChunksSecondPaidBy(listing: string, other: string): Uint8Array {
  const message = JSON.stringify({ p: "hcs-10", op: "register", account_id: listing, m: "x".repeat(1500) });
  const tx = new TopicMessageSubmitTransaction().setTopicId("0.0.7019999").setMessage(message).setMaxChunks(5)
    .setTransactionId(TransactionId.generate(AccountId.fromString(listing)))
    .setNodeAccountIds([new AccountId(3)]).setMaxTransactionFee(new Hbar(1)).freeze();
  const list = proto.TransactionList.decode(tx.toBytes());
  const entry = list.transactionList[1];
  const signed = proto.SignedTransaction.decode(entry.signedTransactionBytes);
  const body = proto.TransactionBody.decode(signed.bodyBytes);
  body.transactionID.accountID = AccountId.fromString(other)._toProtobuf();
  signed.bodyBytes = proto.TransactionBody.encode(body).finish();
  entry.signedTransactionBytes = proto.SignedTransaction.encode(signed).finish();
  return proto.TransactionList.encode(list).finish();
}

/** The machines of the fixture and their ERC-8004 ids, as the identity registry would answer. */
const FIXTURE_WALLETS: Record<string, string> = { "213": "0x1111111111111111111111111111111111111111", "214": "0x2222222222222222222222222222222222222222" };

/** A fake Hedera (accounts, topics with their messages, account memos) and a fake HOL (registry, reader). */
function fakeWorld(options: { registryTx?: (account: string) => Uint8Array | null; executeThrows?: boolean; topicFees?: TopicFeeReader; wallets?: Record<string, string> } = {}) {
  let next = 7019601;
  const accounts = new Map<string, { key: string; memo: string; hbar: number }>();
  const topics = new Map<string, { memo: string; adminKey: string | null; submitKey: string; messages: string[] }>();
  const executed: Uint8Array[] = [];
  const calls: string[] = [];
  const chain: HolChain = {
    async createAccount({ publicKey, initialHbar }) {
      calls.push("createAccount");
      const id = `0.0.${next++}`;
      accounts.set(id, { key: publicKey, memo: "", hbar: initialHbar });
      return { accountId: id, txId: `0.0.7019600-1796380000-00000000${next % 10}` };
    },
    async createTopic({ memo, adminKey, submitKey }) {
      calls.push("createTopic");
      const id = `0.0.${next++}`;
      topics.set(id, { memo, adminKey, submitKey, messages: [] });
      return { topicId: id, txId: `0.0.7019600-1796380001-00000000${next % 10}` };
    },
    async submitMessages(topicId, messages) {
      calls.push("submitMessages");
      topics.get(topicId)!.messages.push(...messages);
      return messages.map(() => "0.0.7019600-1796380002-000000000");
    },
    async setAccountMemo(accountId, memo) {
      calls.push("setAccountMemo");
      accounts.get(accountId)!.memo = memo;
      return { txId: "0.0.7019600-1796380003-000000000" };
    },
    async executeInspected(bytes) {
      calls.push("executeInspected");
      executed.push(bytes);
      // submitted, then the receipt never came: the transaction may well have reached consensus
      if (options.executeThrows) throw new Error("registry transaction failed: receipt timeout");
      return { txId: "0.0.7019601-1796380004-000000000" };
    },
    close() {},
  };
  const registered = new Set<string>();
  const registry: HolRegistry = {
    async request(accountId) {
      calls.push("request");
      registered.add(accountId);
      const tx = options.registryTx ? options.registryTx(accountId) : registerTx(accountId, accountId);
      return { transactionId: `req-${accountId}`, transaction: tx === null ? null : Buffer.from(tx).toString("base64") };
    },
    async confirm() {
      calls.push("confirm");
      return "success";
    },
  };
  // the real read-back, on a fake mirror node that serves this world's memos and topics
  const mirrorCalls: string[] = [];
  const readProfile: ProfileReader = mirrorProfileReader("https://mirror.test", fakeMirrorFetch({ accounts, topics }, mirrorCalls));
  const wallets = options.wallets ?? FIXTURE_WALLETS;
  const deps: RegisterHolDeps = {
    chain: () => chain,
    registry,
    readProfile,
    topicFees: options.topicFees ?? (async () => ({ hbarTinybars: 0n, tokenFees: 0 })),
    agentWallet: async (id) => wallets[id.toString()] ?? null,
    attempts: { resolve: 1, confirm: 1, delayMs: 0 },
    fetch: async () => {
      throw new Error("no network in tests");
    },
  };
  return { accounts, topics, executed, calls, registered, deps, mirrorCalls };
}

describe("the registry's transaction is checked before anything signs it", () => {
  it("accepts only the HCS-10 register message for this account, paid by it, with a capped fee", () => {
    const ok = inspectRegistryTransaction(registerTx("0.0.7019601", "0.0.7019601"), "0.0.7019601");
    expect(ok).toMatchObject({ ok: true, topicId: "0.0.7019999" });
    expect(inspectRegistryTransaction(registerTx("0.0.7019600", "0.0.7019601"), "0.0.7019601")).toMatchObject({ ok: false, reason: expect.stringContaining("not by the listing account") });
    expect(inspectRegistryTransaction(registerTx("0.0.7019601", "0.0.666"), "0.0.7019601")).toMatchObject({ ok: false, reason: expect.stringContaining("not the HCS-10 register") });
    expect(inspectRegistryTransaction(registerTx("0.0.7019601", "0.0.7019601", { message: "hello" }), "0.0.7019601")).toMatchObject({ ok: false, reason: expect.stringContaining("not JSON") });
    expect(inspectRegistryTransaction(registerTx("0.0.7019601", "0.0.7019601", { fee: 50 }), "0.0.7019601")).toMatchObject({ ok: false, reason: expect.stringContaining("network fee") });
    const transfer = new TransferTransaction()
      .addHbarTransfer("0.0.7019601", new Hbar(-3))
      .addHbarTransfer("0.0.98", new Hbar(3))
      .setTransactionId(TransactionId.generate(AccountId.fromString("0.0.7019601")))
      .setNodeAccountIds([new AccountId(3)])
      .freeze()
      .toBytes();
    expect(inspectRegistryTransaction(transfer, "0.0.7019601")).toMatchObject({ ok: false, reason: expect.stringContaining("not a topic message") });
    expect(inspectRegistryTransaction(new Uint8Array([1, 2, 3]), "0.0.7019601").ok).toBe(false);
  });

  it("one chunk only: a chunk paid by another account (the HOL base account) is refused, and so is any chunked message", () => {
    expect(inspectRegistryTransaction(twoChunksSecondPaidBy("0.0.7019601", "0.0.7019600"), "0.0.7019601")).toMatchObject({ ok: false, reason: expect.stringContaining("2 chunks") });
    const long = JSON.stringify({ p: "hcs-10", op: "register", account_id: "0.0.7019601", m: "y".repeat(1500) });
    expect(inspectRegistryTransaction(registerTx("0.0.7019601", "0.0.7019601", { message: long }), "0.0.7019601")).toMatchObject({ ok: false, reason: expect.stringContaining("chunks") });
    // one chunk sent to several nodes is still one transaction
    const ok = inspectRegistryTransaction(registerTx("0.0.7019601", "0.0.7019601", { nodes: [3, 4, 5] }), "0.0.7019601");
    expect(ok).toMatchObject({ ok: true });
    if (ok.ok) expect(ok.txId).toMatch(/^0\.0\.7019601-\d+-\d+$/);
  });

  it("custom fees (HIP-991): a limit must be HBAR only and small; without a limit, the topic's fees are read and checked", async () => {
    const capped = inspectRegistryTransaction(registerTx("0.0.7019601", "0.0.7019601", { limits: [hbarLimit(0.5)] }), "0.0.7019601");
    expect(capped).toMatchObject({ ok: true, customFeeCapHbar: "0.5 ℏ" });
    expect(inspectRegistryTransaction(registerTx("0.0.7019601", "0.0.7019601", { limits: [hbarLimit(5)] }), "0.0.7019601")).toMatchObject({ ok: false, reason: expect.stringContaining("custom fees over") });
    const tokenLimit = new CustomFeeLimit().setAccountId("0.0.7019601").setFees([new CustomFixedFee().setAmount(1).setDenominatingTokenId(TokenId.fromString("0.0.429274"))]);
    expect(inspectRegistryTransaction(registerTx("0.0.7019601", "0.0.7019601", { limits: [tokenLimit] }), "0.0.7019601")).toMatchObject({ ok: false, reason: expect.stringContaining("in a token") });
    expect(inspectRegistryTransaction(registerTx("0.0.7019601", "0.0.7019601"), "0.0.7019601")).toMatchObject({ ok: true, customFeeCapHbar: null });

    expect(topicFeesRefusal({ hbarTinybars: 0n, tokenFees: 0 }, "0.0.7019999")).toBeNull();
    expect(topicFeesRefusal({ hbarTinybars: 50_000_000n, tokenFees: 0 }, "0.0.7019999")).toBeNull();
    expect(topicFeesRefusal({ hbarTinybars: 500_000_000n, tokenFees: 0 }, "0.0.7019999")).toContain("over 1 HBAR");
    expect(topicFeesRefusal({ hbarTinybars: 0n, tokenFees: 1 }, "0.0.7019999")).toContain("in a token");
    expect(topicFeesRefusal(null, "0.0.7019999")).toContain("cannot be read");

    const seen: string[] = [];
    const mirror = (body: unknown, status = 200) => mirrorTopicCustomFees("https://testnet.mirrornode.hedera.com", async (url) => {
      seen.push(url);
      return new Response(JSON.stringify(body), { status });
    });
    expect(await mirror({ topic_id: "0.0.7019999", custom_fees: { fixed_fees: [] } })("0.0.7019999")).toEqual({ hbarTinybars: 0n, tokenFees: 0 });
    expect(seen[0]).toBe("https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.7019999");
    expect(await mirror({ custom_fees: { fixed_fees: [{ amount: 100, denominating_token_id: null }, { amount: 7, denominating_token_id: "0.0.429274" }] } })("0.0.7019999")).toEqual({ hbarTinybars: 100n, tokenFees: 1 });
    expect(await mirror({ topic_id: "0.0.7019999" })("0.0.7019999")).toBeNull();
    expect(await mirror({}, 404)("0.0.7019999")).toBeNull();
    expect(await mirror({})("not-a-topic")).toBeNull();
  });

  it("the registry is called over https with the testnet header, as the SDK does", async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const r = httpHolRegistry("https://moonscape.tech", async (url, init) => {
      seen.push({ url, init });
      return new Response(JSON.stringify(url.endsWith("request-register") ? { transaction_id: "abc", transaction: "AAAA" } : { status: "success" }), { status: 200 });
    });
    expect(await r.request("0.0.7019601")).toEqual({ transactionId: "abc", transaction: "AAAA" });
    expect(await r.confirm("abc")).toBe("success");
    expect(seen[0]!.url).toBe("https://moonscape.tech/api/request-register");
    expect((seen[0]!.init!.headers as Record<string, string>)["x-network"]).toBe("testnet");
    expect(JSON.parse(seen[0]!.init!.body as string)).toEqual({ accountId: "0.0.7019601" });
    expect(seen[1]!.url).toBe("https://moonscape.tech/api/request-confirm");
    expect(holRegistryUrl({})).toBe("https://moonscape.tech");
    expect(() => holRegistryUrl({ HOL_REGISTRY_URL: "http://moonscape.tech" })).toThrow(/https/);
  });
});

describe("register-hol", () => {
  it("dry run: prints the exact profiles and messages, sends nothing, writes nothing, and never prints a key", async () => {
    const d = tempDeployments();
    const world = fakeWorld();
    const io = capture();
    const code = await registerHolCli(["--dry-run", ...BASE_ARGS, "--deployments", d.path], { env: ENV, ...io }, world.deps);
    expect(code).toBe(0);
    expect(world.calls).toEqual([]);
    expect(readHolRecord(join(d.dir, "hol-hedera-testnet.json"))).toBeNull();
    const text = io.text();
    expect(text).toContain("listing skill:video-cut");
    expect(text).toContain("listing agent:0.0.7019100/dca-1");
    expect(text.indexOf("listing skill:video-cut")).toBeLessThan(text.indexOf("listing agent:"));
    expect(text).toContain('TopicCreate memo "hcs-10:0:60:1"');
    expect(text).toContain('"display_name": "video-cut · Sealcell"');
    expect(text).toContain('{"o":0,"c":"data:application/json;base64,');
    expect(text).toContain("dry run: nothing sent; the plan is complete");
    for (const key of [FAKE_HOL_KEY, FAKE_PLATFORM_KEY]) for (const form of keyForms(key)) expect(text).not.toContain(form);
  });

  it("dry run without settings works (fresh clone) and says the plan is incomplete", async () => {
    const d = tempDeployments();
    const io = capture();
    const code = await registerHolCli(["--dry-run", ...BASE_ARGS, "--deployments", d.path], { env: {}, ...io }, fakeWorld().deps);
    expect(code).toBe(1);
    expect(io.text()).toContain("missing for a real run: HOL_ACCOUNT_ID, HOL_PRIVATE_KEY");
    expect(io.text()).toContain('"display_name": "video-cut · Sealcell"');
  });

  it("testnet only: refuses mainnet, a mainnet mirror node, the local mode, and a deployments file of another chain", async () => {
    const d = tempDeployments();
    for (const env of [{ ...ENV, HEDERA_NETWORK: "mainnet" }, { ...ENV, MIRROR_NODE_URL: "https://mainnet.mirrornode.hedera.com" }, { ...ENV, HEDERA_LOCAL_REHEARSAL: "1" }]) {
      const world = fakeWorld();
      const code = await registerHolCli(["--dry-run", ...BASE_ARGS, "--deployments", d.path], { env, ...capture() }, world.deps);
      expect(code).toBe(1);
    }
    const other = tempDeployments((doc) => (doc.chainId = 295));
    expect(await registerHolCli([...BASE_ARGS, "--deployments", other.path], { env: ENV, ...capture() }, fakeWorld().deps)).toBe(1);
  });

  it("refuses a HOL key that is another key of the environment (it signs what HOL's registry sends)", async () => {
    const d = tempDeployments();
    const world = fakeWorld();
    const io = capture();
    const code = await registerHolCli([...BASE_ARGS, "--deployments", d.path], { env: { ...ENV, HOL_PRIVATE_KEY: FAKE_PLATFORM_KEY.slice(2).toUpperCase() }, ...io }, world.deps);
    expect(code).toBe(1);
    expect(io.text()).toContain("same key as PLATFORM_PRIVATE_KEY");
    expect(world.calls).toEqual([]);
  });

  it("the same key in another written form (DER, or a public key setting) is still the same key", async () => {
    const d = tempDeployments();
    const platform = PrivateKey.fromStringECDSA(FAKE_PLATFORM_KEY.slice(2));
    for (const env of [
      { ...ENV, HOL_PRIVATE_KEY: platform.toStringDer() },
      { ...ENV, PLATFORM_PRIVATE_KEY: PrivateKey.fromStringECDSA(FAKE_HOL_KEY.slice(2)).toStringDer() },
      { ...ENV, SKILL_VERIFIER_PUBLIC_KEY: PrivateKey.fromStringECDSA(FAKE_HOL_KEY.slice(2)).publicKey.toStringRaw() },
    ]) {
      const world = fakeWorld();
      const io = capture();
      expect(await registerHolCli([...BASE_ARGS, "--deployments", d.path], { env, ...io }, world.deps)).toBe(1);
      expect(io.text()).toContain("same key as");
      expect(world.calls).toEqual([]);
    }
  });

  it("bad usage exits 2: no listing, a bad --agent, no https site", async () => {
    expect(await registerHolCli(["--dry-run", "--site", "https://sealcell.example.org"], { env: ENV, ...capture() })).toBe(2);
    expect(await registerHolCli(["--dry-run", "--site", "https://sealcell.example.org", "--agent", "dca-1"], { env: ENV, ...capture() })).toBe(2);
    expect(await registerHolCli(["--dry-run", "--site", "http://sealcell.example.org", "--skill", "video-cut"], { env: ENV, ...capture() })).toBe(2);
    expect(await registerHolCli(["--nope"], { env: ENV, ...capture() })).toBe(2);
  });

  it("a real run (fake Hedera, fake HOL): every step in order, the profile reads back on the mirror node, ids recorded; a second run changes nothing", async () => {
    const d = tempDeployments();
    const world = fakeWorld();
    const io = capture();
    const code = await registerHolCli([...BASE_ARGS, "--deployments", d.path], { env: ENV, ...io }, world.deps);
    expect(io.text()).toContain("done:");
    expect(code).toBe(0);
    const record = readHolRecord(join(d.dir, "hol-hedera-testnet.json"))!;
    expect(record.baseAccount).toBe("0.0.7019600");
    expect(Object.keys(record.listings)).toEqual(["skill:video-cut", "agent:0.0.7019100/dca-1"]);
    const v = record.listings["skill:video-cut"]!;
    expect(v).toMatchObject({ registered: true, registryTopicId: "0.0.7019999", registryRequestId: `req-${v.account}` });
    expect(v.uaid).toContain(`;uid=${v.inboundTopicId}@${v.account};`);
    // the account: the HOL key (petal), memo pointing to the HCS-1 profile
    const account = world.accounts.get(v.account!)!;
    expect(account.memo).toBe(`hcs-11:hcs://1/${v.profileTopicId}`);
    expect(world.topics.get(v.inboundTopicId!)!.memo).toBe(`hcs-10:0:60:0:${v.account}`);
    expect(world.topics.get(v.outboundTopicId!)!.memo).toBe("hcs-10:0:60:1");
    const profileTopic = world.topics.get(v.profileTopicId!)!;
    expect(profileTopic.adminKey).toBeNull();
    const stored = JSON.parse(hcs1Decode(profileTopic.memo, profileTopic.messages).bytes.toString("utf8"));
    expect(stored).toMatchObject({ uaid: v.uaid, inboundTopicId: v.inboundTopicId, outboundTopicId: v.outboundTopicId, base_account: "0.0.7019600" });
    expect(world.executed.length).toBe(2);
    // step 6 read it back on the mirror node: the account memo, the HCS-1 topic, its messages
    expect(world.mirrorCalls).toContain(`/api/v1/accounts/${v.account}?transactions=false`);
    expect(world.mirrorCalls).toContain(`/api/v1/topics/${v.profileTopicId}`);
    expect(world.mirrorCalls.some((c) => c.startsWith(`/api/v1/topics/${v.profileTopicId}/messages?limit=65&order=asc`))).toBe(true);
    for (const key of [FAKE_HOL_KEY, FAKE_PLATFORM_KEY]) for (const form of keyForms(key)) expect(io.text()).not.toContain(form);

    const before = readFileSync(join(d.dir, "hol-hedera-testnet.json"), "utf8");
    world.calls.length = 0;
    expect(await registerHolCli([...BASE_ARGS, "--deployments", d.path], { env: ENV, ...capture() }, world.deps)).toBe(0);
    expect(world.calls).toEqual([]);
    expect(JSON.parse(readFileSync(join(d.dir, "hol-hedera-testnet.json"), "utf8")).listings).toEqual(JSON.parse(before).listings);
  });

  it("a changed profile goes to a new HCS-1 topic and the memo follows; the registration is not repeated", async () => {
    const d = tempDeployments();
    const world = fakeWorld();
    expect(await registerHolCli([...BASE_ARGS, "--deployments", d.path], { env: ENV, ...capture() }, world.deps)).toBe(0);
    const first = readHolRecord(join(d.dir, "hol-hedera-testnet.json"))!.listings["skill:video-cut"]!;
    const changed = JSON.parse(readFileSync(FIXTURE, "utf8"));
    changed.skills.skills[0].price = "0.06";
    const file = join(d.dir, "public.json");
    writeFileSync(file, JSON.stringify(changed));
    world.calls.length = 0;
    const args = ["--site", "https://sealcell.example.org", "--public-data", file, "--skill", "video-cut", "--deployments", d.path];
    expect(await registerHolCli(args, { env: ENV, ...capture() }, world.deps)).toBe(0);
    expect(world.calls).toEqual(["createTopic", "submitMessages", "setAccountMemo"]);
    const second = readHolRecord(join(d.dir, "hol-hedera-testnet.json"))!.listings["skill:video-cut"]!;
    expect(second.profileTopicId).not.toBe(first.profileTopicId);
    expect(second.account).toBe(first.account);
  });

  it("stops before signing when the registry sends anything else than the register message", async () => {
    const d = tempDeployments();
    const world = fakeWorld({ registryTx: (account) => registerTx("0.0.7019600", account) });
    const io = capture();
    const code = await registerHolCli(["--site", "https://sealcell.example.org", "--public-data", FIXTURE, "--skill", "video-cut", "--deployments", d.path], { env: ENV, ...io }, world.deps);
    expect(code).toBe(1);
    expect(io.text()).toContain("not by the listing account");
    expect(world.calls).not.toContain("executeInspected");
    const rec = readHolRecord(join(d.dir, "hol-hedera-testnet.json"))!.listings["skill:video-cut"]!;
    expect(rec.registered).toBeUndefined();
    expect(rec.profileTopicId).toBeDefined();
  });

  it("stops (and records what was done) while HOL's reader does not see the profile yet; the next run resumes", async () => {
    const d = tempDeployments();
    const world = fakeWorld();
    const blind = { ...world.deps, readProfile: (async () => ({ ok: false, profile: null, inboundTopicId: null, outboundTopicId: null, error: "not indexed yet" })) as ProfileReader };
    const args = ["--site", "https://sealcell.example.org", "--public-data", FIXTURE, "--skill", "video-cut", "--deployments", d.path];
    const io = capture();
    expect(await registerHolCli(args, { env: ENV, ...io }, blind)).toBe(1);
    expect(io.text()).toContain("run again later");
    expect(world.calls).not.toContain("request");
    world.calls.length = 0;
    expect(await registerHolCli(args, { env: ENV, ...capture() }, world.deps)).toBe(0);
    expect(world.calls).toEqual(["request", "executeInspected", "confirm"]);
  });
  it("a registration sent but not acknowledged (receipt timeout) is only confirmed next time, never sent twice", async () => {
    const d = tempDeployments();
    const args = ["--site", "https://sealcell.example.org", "--public-data", FIXTURE, "--skill", "video-cut", "--deployments", d.path];
    const failing = fakeWorld({ executeThrows: true });
    expect(await registerHolCli(args, { env: ENV, ...capture() }, failing.deps)).toBe(1);
    expect(failing.calls.filter((c) => c === "executeInspected")).toHaveLength(1);
    const rec = readHolRecord(join(d.dir, "hol-hedera-testnet.json"))!.listings["skill:video-cut"]!;
    expect(rec.registryRequestId).toBe(`req-${rec.account}`);
    expect(rec.registrationTx).toMatch(new RegExp(`^${rec.account!.replaceAll(".", "\\.")}-\\d+-\\d+$`));
    expect(rec.registered).toBeUndefined();
    // the next run (same Hedera, a registry that records its calls): confirm only
    const world = fakeWorld();
    failing.calls.length = 0;
    expect(await registerHolCli(args, { env: ENV, ...capture() }, { ...failing.deps, registry: world.deps.registry! })).toBe(0);
    expect(failing.calls).not.toContain("executeInspected");
    expect(world.calls).toEqual(["confirm"]);
    expect(readHolRecord(join(d.dir, "hol-hedera-testnet.json"))!.listings["skill:video-cut"]!.registered).toBe(true);
  });

  it("refuses before signing when the registry topic charges a custom fee the transaction does not limit", async () => {
    const d = tempDeployments();
    const world = fakeWorld({ topicFees: async () => ({ hbarTinybars: 1_000_000_000n, tokenFees: 0 }) });
    const io = capture();
    expect(await registerHolCli(["--site", "https://sealcell.example.org", "--public-data", FIXTURE, "--skill", "video-cut", "--deployments", d.path], { env: ENV, ...io }, world.deps)).toBe(1);
    expect(io.text()).toContain("custom fee over 1 HBAR");
    expect(world.calls).not.toContain("executeInspected");
    expect(readHolRecord(join(d.dir, "hol-hedera-testnet.json"))!.listings["skill:video-cut"]!.registryRequestId).toBeUndefined();
  });

  it("the ERC-8004 id must name the machine: a mismatch refuses a real run (nothing sent) and makes the dry run incomplete", async () => {
    const d = tempDeployments();
    const args = ["--site", "https://sealcell.example.org", "--public-data", FIXTURE, "--skill", "video-cut", "--deployments", d.path];
    const wrong = fakeWorld({ wallets: { "213": "0x9999999999999999999999999999999999999999" } });
    const io = capture();
    expect(await registerHolCli(args, { env: ENV, ...io }, wrong.deps)).toBe(1);
    expect(io.text()).toContain("ERC-8004 agent 213 has agentWallet 0x9999");
    expect(wrong.calls).toEqual([]);
    const dry = capture();
    expect(await registerHolCli(["--dry-run", ...args], { env: ENV, ...dry }, wrong.deps)).toBe(1);
    expect(dry.text()).toContain("identity mismatch");
    expect(dry.text()).toContain("the plan is INCOMPLETE");
    // a typo in --agent-id is caught the same way
    const typo = fakeWorld();
    expect(await registerHolCli([...args, "--agent-id", "skill:video-cut=214"], { env: ENV, ...capture() }, typo.deps)).toBe(1);
    expect(typo.calls).toEqual([]);
  });

  it("an identity that cannot be read: a warning in the dry run, a refusal in a real run", async () => {
    const d = tempDeployments();
    const args = ["--site", "https://sealcell.example.org", "--public-data", FIXTURE, "--skill", "video-cut", "--deployments", d.path];
    const world = fakeWorld();
    const offline = { ...world.deps, agentWallet: undefined };
    const dry = capture();
    expect(await registerHolCli(["--dry-run", ...args], { env: ENV, ...dry }, offline)).toBe(0);
    expect(dry.text()).toContain("identity not checked: skill:video-cut");
    const io = capture();
    expect(await registerHolCli(args, { env: ENV, ...io }, offline)).toBe(1);
    expect(io.text()).toContain("could not be read");
    expect(world.calls).toEqual([]);
  });
});
