import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkillsTopicMessageSchema, decodeHcsMessage, encodeHcsMessage, VerifyReportMessageSchema } from "@am/sdk";
import { manifestHashOf, packageHashOf } from "@am/verifier";
import { decodeFunctionData, keccak256, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { publishSkillCli, type SkillReads, type SkillWriter } from "../src/cli/publishSkill.ts";
import { readPrivateKey } from "../src/keys.ts";
import { SKILL_REGISTRY_ABI, type OnChainSkill } from "../src/skills.ts";
import { FAKE_CREATOR_KEY, FAKE_PLATFORM_KEY, REPO_ROOT, capture, keyForms, tempDeployments } from "./helpers.ts";

const CREATOR = readPrivateKey({ K: FAKE_CREATOR_KEY }, "K")!.evmAddress;
const IMAGE_ID = `0x${"ab".repeat(32)}`;
const ENV = {
  SKILL_CREATOR_ACCOUNT_ID: "0.0.7002",
  SKILL_CREATOR_PRIVATE_KEY: FAKE_CREATOR_KEY,
  PLATFORM_ACCOUNT_ID: "0.0.7001",
  PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY,
};
const withTopics = () => tempDeployments((doc) => (doc.topics = { machines: "0.0.7019020", skills: "0.0.7019021", verify: "0.0.7019022" }));

/** trapped-demo's manifest, with a real creator and a pinned image, written as the creator would. */
function preparedSkill(edit?: (m: Record<string, any>) => void): { dir: string; bytes: Uint8Array; reportPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "ops-skill-"));
  const m = JSON.parse(readFileSync(join(REPO_ROOT, "skills/trapped-demo/manifest.json"), "utf8"));
  m.image = `ghcr.io/example/trapped-demo-worker@sha256:${"cd".repeat(32)}`;
  m.creator = { account: "0.0.7002", address: CREATOR };
  edit?.(m);
  const text = `${JSON.stringify(m, null, 2)}\n`;
  writeFileSync(join(dir, "manifest.json"), text);
  const bytes = new TextEncoder().encode(text);
  const report = { v: 1, type: "skill-verification", skill: m.name, version: m.version, manifestHash: manifestHashOf(bytes), status: "flagged", measured: { imageId: IMAGE_ID, packageHash: packageHashOf(bytes) } };
  const reportPath = join(dir, "report.json");
  writeFileSync(reportPath, JSON.stringify(report));
  return { dir, bytes, reportPath };
}

const NONE: OnChainSkill = { status: "none", creator: `0x${"0".repeat(40)}`, price: 0n, creatorBps: 0, operatorBps: 0, platformBps: 0, manifestHash: `0x${"0".repeat(64)}`, packageHash: `0x${"0".repeat(64)}`, imageId: `0x${"0".repeat(64)}`, measuredImageId: `0x${"0".repeat(64)}`, reportHash: `0x${"0".repeat(64)}` };

/** A fake SkillRegistry and HCS: `publish` stores what the call says, `submit` keeps the messages. */
function fakeChain(options: { chainId?: number; initial?: OnChainSkill; owner?: string; creatorEvm?: string | null } = {}) {
  let skill: OnChainSkill = options.initial ?? NONE;
  const submitted: Array<{ topicId: string; bytes: Uint8Array }> = [];
  const published: Hex[] = [];
  const reads: SkillReads = {
    chainId: async () => options.chainId ?? 296,
    get: async () => skill,
    creatorOf: async () => options.owner ?? (skill.status === "none" ? `0x${"0".repeat(40)}` : skill.creator),
    verifier: async () => `0x${"11".repeat(20)}`,
    accountEvmAddress: async () => (options.creatorEvm === undefined ? CREATOR : options.creatorEvm),
  };
  const writer: SkillWriter = {
    async publish(data) {
      published.push(data);
      const { args } = decodeFunctionData({ abi: SKILL_REGISTRY_ABI, data });
      const p = (args as unknown as [Record<string, any>])[0];
      skill = { ...NONE, status: "pending", creator: CREATOR, price: p.price, creatorBps: p.creatorBps, operatorBps: p.operatorBps, platformBps: p.platformBps, manifestHash: p.manifestHash, packageHash: p.packageHash, imageId: p.imageId };
      return { txId: "0.0.7002-1796380000-000000001" };
    },
    async submit(topicId, bytes) {
      submitted.push({ topicId, bytes });
      return { txId: "0.0.7001-1796380001-000000002", sequenceNumber: 3 };
    },
    close() {},
  };
  return { reads, writer, submitted, published, setSkill: (s: OnChainSkill) => (skill = s) };
}

describe("publish-skill", () => {
  it("dry run on a manifest as its creator submits it: refused, because it still names the placeholder image and creator", async () => {
    // the repository's manifest now names the verifier's image and our creator (testnet, 5/12):
    // the package as it was before the runbook's step 2, placeholders back in
    const dir = mkdtempSync(join(tmpdir(), "ops-skill-pending-"));
    const m = JSON.parse(readFileSync(join(REPO_ROOT, "skills/trapped-demo/manifest.json"), "utf8"));
    m.image = `registry.invalid/pending-verifier-build/trapped-demo@sha256:${"0".repeat(64)}`;
    m.creator = { account: "0.0.0", address: `0x${"0".repeat(40)}` };
    writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(m, null, 2)}\n`);
    const d = withTopics();
    const io = capture();
    const code = await publishSkillCli([dir, "--image-id", IMAGE_ID, "--dry-run", "--offline", "--deployments", d.path], { env: ENV, ...io });
    expect(code).toBe(1);
    expect(io.text()).toContain("FAIL image: the manifest still names the placeholder image");
    expect(io.text()).toContain("FAIL creator: the manifest's creator is the placeholder");
    expect(io.text()).toContain("REFUSED");
  });

  it("dry run on a prepared manifest with the verifier's report: the exact fingerprints, nothing sent, no key printed", async () => {
    const d = withTopics();
    const skill = preparedSkill();
    const chain = fakeChain();
    const io = capture();
    const code = await publishSkillCli([skill.dir, "--report", skill.reportPath, "--dry-run", "--deployments", d.path], { env: ENV, ...io }, { reads: () => chain.reads, writer: () => chain.writer });
    expect(code).toBe(0);
    const text = io.text();
    expect(text).toContain(`manifestHash ${keccak256(skill.bytes)}`);
    expect(text).toContain(`packageHash  ${packageHashOf(skill.bytes)}`);
    expect(text).toContain(`imageId      ${IMAGE_ID}`);
    expect(text).toContain("price        10000 micro-USDC; split creator 8500 / operator 1000 / platform 500 bp");
    expect(text).toContain("dry run: nothing sent; ready to publish");
    expect(chain.published).toHaveLength(0);
    expect(chain.submitted).toHaveLength(0);
    for (const form of [...keyForms(FAKE_CREATOR_KEY), ...keyForms(FAKE_PLATFORM_KEY)]) expect(text).not.toContain(form);
  });

  it("waits for the relay to see the publication (it lags consensus) before checking it, then posts the register message", async () => {
    const d = withTopics();
    const skill = preparedSkill();
    const chain = fakeChain();
    // the relay answers "none" twice after the publish, as Hedera's relay does for a few seconds
    let lagging = 0;
    const get = chain.reads.get;
    const reads: SkillReads = { ...chain.reads, get: async (id, version) => (chain.published.length > 0 && lagging++ < 2 ? NONE : get(id, version)) };
    const io = capture();
    const code = await publishSkillCli([skill.dir, "--report", skill.reportPath, "--deployments", d.path], { env: ENV, ...io }, { reads: () => reads, writer: () => chain.writer, readBack: { attempts: 5, delayMs: 1 } });
    expect(code, io.text()).toBe(0);
    expect(lagging).toBe(3);
    expect(chain.submitted).toHaveLength(1);
  });

  it("publishes from the exact bytes, checks the chain, then posts the HCS-2 register message", async () => {
    const d = withTopics();
    const skill = preparedSkill();
    const chain = fakeChain();
    const io = capture();
    const code = await publishSkillCli([skill.dir, "--report", skill.reportPath, "--deployments", d.path], { env: ENV, ...io }, { reads: () => chain.reads, writer: () => chain.writer });
    expect(code).toBe(0);
    const { functionName, args } = decodeFunctionData({ abi: SKILL_REGISTRY_ABI, data: chain.published[0]! });
    expect(functionName).toBe("publish");
    expect((args as unknown as [Record<string, unknown>])[0]).toEqual({
      id: "trapped-demo",
      version: "1.0.0",
      manifestHash: keccak256(skill.bytes),
      packageHash: packageHashOf(skill.bytes),
      imageId: IMAGE_ID,
      price: 10000n,
      creatorBps: 8500,
      operatorBps: 1000,
      platformBps: 500,
    });
    expect(chain.submitted).toHaveLength(1);
    expect(chain.submitted[0]!.topicId).toBe("0.0.7019021");
    const message = decodeHcsMessage(SkillsTopicMessageSchema, chain.submitted[0]!.bytes);
    expect(message.ok).toBe(true);
    if (message.ok && message.message.op === "register") {
      expect(message.message.t_id).toBe("0.0.7019022");
      expect(message.message.skill).toMatchObject({ id: "trapped-demo", status: "pending", price: "10000", creator: CREATOR, txId: "0.0.7002-1796380000-000000001", reportHash: null, imageId: IMAGE_ID });
    } else throw new Error("not a register message");
    const text = io.text();
    expect(text).toContain("ok   on chain: SkillRegistry.get: pending");
    expect(text).toContain("https://hashscan.io/testnet/transaction/0.0.7002-1796380000-000000001");
    expect(text).not.toMatch(/hashscan\S*@/);
  });

  it("refuses when the publishing key is not the manifest's creator", async () => {
    const d = withTopics();
    const skill = preparedSkill((m) => (m.creator.address = `0x${"22".repeat(20)}`));
    const chain = fakeChain();
    const io = capture();
    expect(await publishSkillCli([skill.dir, "--image-id", IMAGE_ID, "--deployments", d.path], { env: ENV, ...io }, { reads: () => chain.reads, writer: () => chain.writer })).toBe(1);
    expect(io.text()).toContain("FAIL creator");
    expect(chain.published).toHaveLength(0);
  });

  it("refuses before any fee when the creator account has no EVM alias (SkillRegistry would record its long-zero address)", async () => {
    const d = withTopics();
    const skill = preparedSkill();
    const chain = fakeChain({ creatorEvm: `0x${(7002).toString(16).padStart(40, "0")}` });
    const io = capture();
    expect(await publishSkillCli([skill.dir, "--report", skill.reportPath, "--deployments", d.path], { env: ENV, ...io }, { reads: () => chain.reads, writer: () => chain.writer })).toBe(1);
    expect(io.text()).toContain("FAIL creator account: SKILL_CREATOR_ACCOUNT_ID's EVM address is not SKILL_CREATOR_PRIVATE_KEY's");
    expect(io.text()).toContain("refused: see FAIL above (nothing was sent)");
    expect(chain.published).toHaveLength(0);
    expect(chain.submitted).toHaveLength(0);
    const missing = fakeChain({ creatorEvm: null });
    const io2 = capture();
    expect(await publishSkillCli([skill.dir, "--report", skill.reportPath, "--dry-run", "--deployments", d.path], { env: ENV, ...io2 }, { reads: () => missing.reads, writer: () => missing.writer })).toBe(1);
    expect(io2.text()).toContain("FAIL creator account: SKILL_CREATOR_ACCOUNT_ID was not found on the mirror node");
  });

  it("refuses a report made for another manifest, and a rejected package", async () => {
    const d = withTopics();
    const skill = preparedSkill();
    const report = JSON.parse(readFileSync(skill.reportPath, "utf8"));
    writeFileSync(skill.reportPath, JSON.stringify({ ...report, manifestHash: `0x${"99".repeat(32)}`, status: "rejected" }));
    const io = capture();
    expect(await publishSkillCli([skill.dir, "--report", skill.reportPath, "--dry-run", "--offline", "--deployments", d.path], { env: ENV, ...io })).toBe(1);
    expect(io.text()).toContain("another manifest (manifestHash), the verifier rejected this package");
  });

  it("refuses a version already on SkillRegistry, and an id that belongs to another creator", async () => {
    const d = withTopics();
    const skill = preparedSkill();
    const chain = fakeChain({ initial: { ...NONE, status: "verified", creator: CREATOR } });
    const io = capture();
    expect(await publishSkillCli([skill.dir, "--image-id", IMAGE_ID, "--deployments", d.path], { env: ENV, ...io }, { reads: () => chain.reads, writer: () => chain.writer })).toBe(1);
    expect(io.text()).toContain("already on SkillRegistry (verified)");
    const other = fakeChain({ owner: `0x${"33".repeat(20)}` });
    const io2 = capture();
    expect(await publishSkillCli([skill.dir, "--image-id", IMAGE_ID, "--deployments", d.path], { env: ENV, ...io2 }, { reads: () => other.reads, writer: () => other.writer })).toBe(1);
    expect(io2.text()).toContain("the id belongs to another creator");
    expect(chain.published.length + other.published.length).toBe(0);
  });

  it("refuses a relay that is not Hedera testnet, and a deployments file without topics", async () => {
    const skill = preparedSkill();
    const chain = fakeChain({ chainId: 295 });
    const io = capture();
    expect(await publishSkillCli([skill.dir, "--image-id", IMAGE_ID, "--deployments", withTopics().path], { env: ENV, ...io }, { reads: () => chain.reads, writer: () => chain.writer })).toBe(1);
    expect(io.text()).toContain("not Hedera testnet");
    const io2 = capture();
    expect(await publishSkillCli([skill.dir, "--image-id", IMAGE_ID, "--dry-run", "--offline", "--deployments", tempDeployments().path], { env: ENV, ...io2 })).toBe(1);
    expect(io2.text()).toContain("missing topics.skills (run create-topics first)");
  });

  it("--update: finds the register message and the verifier's transaction, posts the status read on chain", async () => {
    const d = withTopics();
    const skill = preparedSkill();
    const chain = fakeChain();
    // published, then flagged by the verifier
    await publishSkillCli([skill.dir, "--image-id", IMAGE_ID, "--deployments", d.path], { env: ENV, ...capture() }, { reads: () => chain.reads, writer: () => chain.writer });
    const reportHash = `0x${"77".repeat(32)}`;
    const published = await chain.reads.get("trapped-demo", "1.0.0");
    chain.setSkill({ ...published, status: "flagged", reportHash, measuredImageId: IMAGE_ID });
    const register = chain.submitted[0]!.bytes;
    const verifyReport = encodeHcsMessage(VerifyReportMessageSchema, { v: 1, type: "verify-report", skill: "trapped-demo", version: "1.0.0", status: "flagged", reportHash, reportUrl: "https://example.org/verify-reports/trapped-demo-1.0.0.json", measuredImageId: IMAGE_ID, measuredPackageHash: packageHashOf(skill.bytes), findings: ["network"], setStatusTxId: "0.0.7003-1796380100-000000000" });
    const topicMessages = () => async (topicId: string) => (topicId === "0.0.7019021" ? [{ sequenceNumber: 3, bytes: register }] : [{ sequenceNumber: 1, bytes: verifyReport }]);
    const io = capture();
    const code = await publishSkillCli([skill.dir, "--update", "--deployments", d.path], { env: ENV, ...io }, { reads: () => chain.reads, writer: () => chain.writer, topicMessages });
    expect(code).toBe(0);
    const update = decodeHcsMessage(SkillsTopicMessageSchema, chain.submitted[1]!.bytes);
    expect(update.ok).toBe(true);
    if (update.ok && update.message.op === "update") {
      expect(update.message.uid).toBe("3");
      expect(update.message.skill).toMatchObject({ status: "flagged", reportHash, txId: "0.0.7003-1796380100-000000000" });
    } else throw new Error("not an update message");
  });

  describe("two machines, two keys: --no-register (the creator) then --publish-tx (the team)", () => {
    const CREATOR_ENV = { SKILL_CREATOR_ACCOUNT_ID: ENV.SKILL_CREATOR_ACCOUNT_ID, SKILL_CREATOR_PRIVATE_KEY: ENV.SKILL_CREATOR_PRIVATE_KEY };
    const TEAM_ENV = { PLATFORM_ACCOUNT_ID: ENV.PLATFORM_ACCOUNT_ID, PLATFORM_PRIVATE_KEY: ENV.PLATFORM_PRIVATE_KEY };
    const PLACEHOLDER = "'<path to the manifest.json of trapped-demo>'";
    /** The printed command, its placeholder for the manifest replaced by the team's own path. */
    const commandIn = (text: string, manifestPath: string): string[] => {
      const line = text.split("\n").find((l) => l.trim().startsWith("node ops/scripts/publish-skill.ts"));
      if (!line) throw new Error(`no command in:\n${text}`);
      expect(line).toContain(` ${PLACEHOLDER} `);
      return line.trim().replace(PLACEHOLDER, manifestPath).split(" ");
    };

    it("dry run: no platform setting, no topics in the deployments file, prints the team's command to come", async () => {
      const skill = preparedSkill();
      const chain = fakeChain();
      const io = capture();
      const code = await publishSkillCli([skill.dir, "--report", skill.reportPath, "--no-register", "--dry-run", "--deployments", tempDeployments().path], { env: CREATOR_ENV, ...io }, { reads: () => chain.reads, writer: () => chain.writer });
      expect(code).toBe(0);
      const text = io.text();
      expect(text).toContain("creator-only run (--no-register)");
      expect(text).toContain("dry run: nothing sent; ready to publish");
      expect(text).not.toContain("missing topics");
      expect(text).toContain(`node ops/scripts/publish-skill.ts ${PLACEHOLDER} --image-id ${IMAGE_ID} --publish-tx '<publish transaction id>'`);
      // no path of the creator's machine in the team's command
      expect(text.split("\n").find((l) => l.includes("the team will run"))).not.toMatch(/--deployments|\/tmp|\/var\//);
      expect(chain.published).toHaveLength(0);
      expect(chain.submitted).toHaveLength(0);
      expect(text).not.toContain("PLATFORM_PRIVATE_KEY");
    });

    it("the creator's run publishes, posts nothing on HCS and prints the exact command; the team's run posts the register message", async () => {
      const skill = preparedSkill();
      const chain = fakeChain();
      const io = capture();
      const deployments = tempDeployments().path;
      const code = await publishSkillCli([skill.dir, "--report", skill.reportPath, "--no-register", "--deployments", deployments], { env: CREATOR_ENV, ...io }, { reads: () => chain.reads, writer: () => chain.writer });
      expect(code).toBe(0);
      expect(chain.published).toHaveLength(1);
      expect(chain.submitted).toHaveLength(0);
      const text = io.text();
      expect(text).toContain("published: https://hashscan.io/testnet/transaction/0.0.7002-1796380000-000000001");
      expect(text).toContain("creator-only run: done");
      expect(text).not.toContain("PLATFORM_PRIVATE_KEY");
      for (const form of keyForms(FAKE_CREATOR_KEY)) expect(text).not.toContain(form);
      const printed = text.split("\n").find((l) => l.trim().startsWith("node ops/scripts/publish-skill.ts")) ?? "";
      expect(printed).not.toContain(skill.dir);
      expect(printed).not.toContain(deployments);
      expect(printed).not.toContain("--deployments");
      expect(text).toMatch(/send the team your manifest\.json \(keccak256 0x[0-9a-f]{64}\)/);
      // the team saved the creator's manifest somewhere of its own
      const teamCopy = preparedSkill().dir;
      const command = commandIn(text, teamCopy);
      expect(command).toEqual(["node", "ops/scripts/publish-skill.ts", teamCopy, "--image-id", IMAGE_ID, "--publish-tx", "0.0.7002-1796380000-000000001"]);

      // the team: the platform's settings only, no creator key, and a deployments file with the topics
      const teamIo = capture();
      const args = [...command.slice(2), "--deployments", withTopics().path];
      expect(await publishSkillCli(args, { env: TEAM_ENV, ...teamIo }, { reads: () => chain.reads, writer: () => chain.writer })).toBe(0);
      expect(chain.published).toHaveLength(1);
      expect(chain.submitted).toHaveLength(1);
      const message = decodeHcsMessage(SkillsTopicMessageSchema, chain.submitted[0]!.bytes);
      if (message.ok && message.message.op === "register") expect(message.message.skill).toMatchObject({ id: "trapped-demo", creator: CREATOR, txId: "0.0.7002-1796380000-000000001", imageId: IMAGE_ID, status: "pending" });
      else throw new Error("not a register message");
      expect(teamIo.text()).toContain("already published with the same fields: only the register message is posted");
    });

    it("the team's --publish-tx run refuses a version that is not on SkillRegistry, and never publishes it", async () => {
      const skill = preparedSkill();
      const chain = fakeChain();
      const io = capture();
      expect(await publishSkillCli([skill.dir, "--image-id", IMAGE_ID, "--publish-tx", "0.0.7002-1796380000-000000001", "--deployments", withTopics().path], { env: TEAM_ENV, ...io }, { reads: () => chain.reads, writer: () => chain.writer })).toBe(1);
      expect(io.text()).toContain("--publish-tx needs the creator's publish first");
      expect(chain.published.length + chain.submitted.length).toBe(0);
    });

    it("--no-register with --update or --publish-tx is a usage error", async () => {
      const skill = preparedSkill();
      for (const extra of [["--update"], ["--publish-tx", "0.0.7002-1796380000-000000001"]]) {
        const io = capture();
        expect(await publishSkillCli([skill.dir, "--image-id", IMAGE_ID, "--no-register", ...extra], { env: CREATOR_ENV, ...io })).toBe(2);
        expect(io.text()).toContain("usage:");
      }
    });

    it("the script itself: an offline creator-only dry run without any platform setting", () => {
      const skill = preparedSkill();
      const out = execFileSync(process.execPath, [join(REPO_ROOT, "ops/scripts/publish-skill.ts"), skill.dir, "--report", skill.reportPath, "--no-register", "--dry-run", "--offline", "--deployments", tempDeployments().path], {
        env: { PATH: process.env.PATH ?? "", ...CREATOR_ENV },
        encoding: "utf8",
      });
      expect(out).toContain("ready to publish");
      expect(out).toContain("--publish-tx '<publish transaction id>'");
      for (const form of keyForms(FAKE_CREATOR_KEY)) expect(out).not.toContain(form);
    });
  });

  it("the script itself runs an offline dry run", () => {
    const d = withTopics();
    const skill = preparedSkill();
    const out = execFileSync(process.execPath, [join(REPO_ROOT, "ops/scripts/publish-skill.ts"), skill.dir, "--report", skill.reportPath, "--dry-run", "--offline", "--deployments", d.path], {
      env: { PATH: process.env.PATH ?? "", ...ENV },
      encoding: "utf8",
    });
    expect(out).toContain("ready to publish");
    for (const form of keyForms(FAKE_CREATOR_KEY)) expect(out).not.toContain(form);
  });
});
