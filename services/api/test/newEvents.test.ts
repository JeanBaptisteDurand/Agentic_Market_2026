/**
 * The events the reviewed contracts added or renamed, decoded from logs in the exact shape the
 * public mirror node returns (the recorded log of `fixtures/recorded/contract-logs.json`, with
 * the topics and data of each event), and what the views make of them: `CreatorSet` on the skill
 * page, the votes of an earlier `ReceiptVotes` (each receipt once, as `isUsed` decides).
 */
import { encodeAbiParameters, encodeEventTopics, keccak256, toBytes, type AbiEvent } from "viem";
import { describe, expect, it } from "vitest";
import { createMirrorNodeClient, toLongZeroAddress } from "@am/sdk";
import { configFromEnv, ConfigError } from "../src/config.ts";
import { ABIS, decodeLog, type AbiName } from "../src/events.ts";
import { SkillDetailSchema, SkillsResponseSchema } from "../src/schemas.ts";
import logs from "./fixtures/recorded/contract-logs.json" with { type: "json" };
import { start } from "./helpers.ts";
import { ID, KEYS, NOW, ts } from "./world.ts";

const RECORDED = logs.logs[0]!;
const h = (label: string) => keccak256(toBytes(label));

/** A recorded mirror-node log whose topics and data are those of `eventName(args)`. */
function recordedLog(abiName: AbiName, eventName: string, args: Record<string, unknown>) {
  const event = ABIS[abiName].find((x): x is AbiEvent => x.type === "event" && x.name === eventName)!;
  const topics = encodeEventTopics({ abi: [event], eventName, args } as never) as string[];
  const dataInputs = event.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(dataInputs, dataInputs.map((i) => args[i.name!]) as never);
  return { ...RECORDED, topics, data };
}

/** Through the sdk's mirror client, as the indexer reads logs. */
async function decoded(abiName: AbiName, eventName: string, args: Record<string, unknown>) {
  const body = { logs: [recordedLog(abiName, eventName, args)], links: { next: null } };
  const mirror = createMirrorNodeClient({ baseUrl: "https://mirror.test", fetch: async () => new Response(JSON.stringify(body), { status: 200 }) });
  const [log] = await mirror.getContractLogs("0.0.1414040");
  return decodeLog(ABIS[abiName], log!);
}

const PATH_V2 = "0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2";

describe("the reviewed contracts' events, on the recorded mirror-node shape", () => {
  it("LargeSwapRequested: id, venue, the packed path and amountOutMin", async () => {
    const e = await decoded("AgentVault", "LargeSwapRequested", { id: 3n, venue: 0, path: PATH_V2, amountOutMin: 2_900_000_000n });
    expect(e).toMatchObject({ name: "LargeSwapRequested", args: { id: 3n, venue: 0, path: PATH_V2, amountOutMin: 2_900_000_000n }, timestamp: RECORDED.timestamp });
  });

  it("SwapRouteSet: the route key, venue, path, allowed and minRate", async () => {
    const routeKey = keccak256(encodeAbiParameters([{ type: "uint8" }, { type: "bytes" }], [0, PATH_V2]));
    const e = await decoded("AgentVault", "SwapRouteSet", { routeKey, venue: 0, path: PATH_V2, allowed: true, minRate: 10n ** 20n });
    expect(e?.args).toEqual({ routeKey, venue: 0, path: PATH_V2, allowed: true, minRate: 10n ** 20n });
  });

  it("EnclaveAdmitted ends with sender; OperatorSet and ValidationWithdrawn decode", async () => {
    const admitted = await decoded("EnclaveRegistry", "EnclaveAdmitted", {
      key: KEYS.gateway.address,
      roleId: h("inference"),
      imageId: h("image"),
      role: "inference",
      expiresAt: 1797066000n,
      route: 0,
      sender: KEYS.creator.address,
    });
    expect(admitted?.args.sender).toBe(KEYS.creator.address.toLowerCase());
    expect(admitted?.args).not.toHaveProperty("operator");
    const operator = await decoded("EnclaveRegistry", "OperatorSet", { key: KEYS.gateway.address, operator: KEYS.platform.address, by: KEYS.gateway.address });
    expect(operator?.args).toEqual({ key: KEYS.gateway.address.toLowerCase(), operator: KEYS.platform.address.toLowerCase(), by: KEYS.gateway.address.toLowerCase() });
    const withdrawn = await decoded("EnclaveRegistry", "ValidationWithdrawn", { requestHash: h("request"), key: KEYS.gateway.address, tag: "tdx-dcap" });
    expect(withdrawn).toMatchObject({ name: "ValidationWithdrawn", args: { requestHash: h("request"), tag: "tdx-dcap" } });
  });

  it("CreatorSet: the id, the previous and the new creator", async () => {
    const e = await decoded("SkillRegistry", "CreatorSet", { idKey: h("video-cut"), id: "video-cut", previous: KEYS.creator.address, creator: KEYS.platform.address });
    expect(e?.args).toEqual({ idKey: h("video-cut"), id: "video-cut", previous: KEYS.creator.address.toLowerCase(), creator: KEYS.platform.address.toLowerCase() });
  });
});

describe("CreatorSet on the skill page", () => {
  const skills = { id: ID.skillRegistry, address: toLongZeroAddress(ID.skillRegistry) };

  it("says the platform gave the id to another creator, and keeps the published version's creator", async () => {
    const s = await start();
    let detail = SkillDetailSchema.parse((await s.get("/api/skills/video-cut")).json);
    expect(detail.idReassigned).toBeNull();
    s.world.mirror.addEvent(skills, ABIS.SkillRegistry, "CreatorSet", { idKey: h("video-cut"), id: "video-cut", previous: KEYS.creator.address, creator: KEYS.owner.address }, ts(NOW - 100));
    await s.indexer.refresh();
    detail = SkillDetailSchema.parse((await s.get("/api/skills/video-cut")).json);
    expect(detail.idReassigned).toMatchObject({ creator: KEYS.owner.address.toLowerCase(), previous: KEYS.creator.address.toLowerCase(), at: new Date((NOW - 100) * 1000).toISOString() });
    expect(detail.creator.address).toBe(KEYS.creator.address.toLowerCase());
    // Freed (zero): no holder.
    s.world.mirror.addEvent(skills, ABIS.SkillRegistry, "CreatorSet", { idKey: h("video-cut"), id: "video-cut", previous: KEYS.owner.address, creator: "0x0000000000000000000000000000000000000000" }, ts(NOW - 50));
    await s.indexer.refresh();
    expect(SkillDetailSchema.parse((await s.get("/api/skills/video-cut")).json).idReassigned?.creator).toBeNull();
  });
});

describe("votes across ReceiptVotes deployments (isUsed asks the whole chain)", () => {
  const previous = { id: "0.0.7019008", address: toLongZeroAddress("0.0.7019008") };
  const vote = (receipt: string, rating: number, payer: string) => ({
    skillIdKey: h("video-cut"),
    payer,
    receiptHash: h(receipt),
    skillId: "video-cut",
    skillVersion: "1.0.0",
    rating,
    weight: 50000n,
  });

  it("counts an earlier deployment's votes, each receipt once", async () => {
    const s = await start();
    const votes = async () => SkillsResponseSchema.parse((await s.get("/api/skills")).json).skills.find((x) => x.id === "video-cut")!.votes;
    expect((await votes()).count).toBe(2);
    expect((await votes()).replacedDeployments).toBe(0);
    // An earlier deployment with one new receipt and one receipt the current one also recorded.
    s.world.mirror.addEvent(previous, ABIS.ReceiptVotes, "Voted", vote("receipt old", 3, KEYS.creator.address), ts(1796300000));
    s.world.mirror.addEvent(previous, ABIS.ReceiptVotes, "Voted", vote("receipt 0", 1, KEYS.payer.address), ts(1796300001));
    await s.indexer.refresh();
    expect((await votes()).count).toBe(2); // not configured: not read
    s.world.config.previousReceiptVotes.push(previous.id);
    await s.indexer.refresh();
    const v = await votes();
    expect(v.count).toBe(3);
    // the site can say the votes contract was redeployed
    expect(v.replacedDeployments).toBe(1);
    // 3 (old receipt) + 1 (receipt 0, first voted in the earlier deployment) + 4: average 2.66.
    expect(v.averageRating).toBe("2.66");
  });

  it("refuses a setting that is not a list of contract ids, or too long", () => {
    expect(configFromEnv({ API_PREVIOUS_RECEIPT_VOTES: "0.0.1, 0.0.2" }).previousReceiptVotes).toEqual(["0.0.1", "0.0.2"]);
    expect(() => configFromEnv({ API_PREVIOUS_RECEIPT_VOTES: "0x1234" })).toThrow(ConfigError);
    expect(() => configFromEnv({ API_PREVIOUS_RECEIPT_VOTES: "0.0.1,0.0.2,0.0.3,0.0.4,0.0.5" })).toThrow(ConfigError);
  });
});
