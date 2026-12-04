import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { hashscanTransactionUrl, isHashscanUrl } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { loadSkill } from "../src/config.ts";
import { DailySpend, PlanBuyer } from "../src/plan.ts";
import { callRun, CREATOR, createSkillTestMachine, fakeReads, fileEntry, ledgerLines, OPERATOR, PLATFORM, tempDir, workerScript } from "./helpers.ts";
import { countingScheme, mockGateway, PLAN_PAYER } from "./gateway.ts";

const node = process.execPath;
const repo = path.resolve(import.meta.dirname, "../../..");
const skill = loadSkill(JSON.parse(readFileSync(path.join(repo, "skills/video-cut/machine/gate.json"), "utf8")), new Uint8Array(readFileSync(path.join(repo, "skills/video-cut/manifest.json"))));

/** A stand-in for video-cut's worker: `analyze` describes each clip as 12 s long, `render` writes the plan it got. */
const FAKE_VIDEO_CUT = `
import { readFileSync, writeFileSync } from "node:fs";
const [mode, inDir, outDir] = process.argv.slice(2);
const job = JSON.parse(readFileSync(inDir + "/job.json", "utf8"));
if (mode === "analyze") {
  const clips = job.clips.map((name) => ({ name, durationSeconds: 12, width: 640, height: 360, fps: 30, hasAudio: false, scenes: [0, 4], loudnessDb: [] }));
  writeFileSync(outDir + "/analysis.json", JSON.stringify({ skill: "video-cut", kind: "analysis", schema: 1, ok: true, clips }));
} else {
  if (!job.plan) process.exit(2);
  writeFileSync(outDir + "/promo.mp4", "FAKE-MP4:" + JSON.stringify(job.plan));
  writeFileSync(outDir + "/report.json", JSON.stringify({ ok: true, segments: job.plan.segments.length }));
}
`;

async function videoCutMachine(answer: string, commands: Parameters<typeof createSkillTestMachine>[0]["commands"], workerEnv?: Record<string, string>, options: { skill?: typeof skill; fetch?: (g: Awaited<ReturnType<typeof mockGateway>>) => typeof globalThis.fetch } = {}) {
  const g = await mockGateway(answer);
  const scheme = countingScheme();
  const reads = fakeReads({ manifestHash: (options.skill ?? skill).manifestHash, gatewayAddress: g.address, gatewayAccount: g.account, gatewayHpke: g.hpke });
  const t = await createSkillTestMachine({
    skill: options.skill ?? skill,
    commands,
    reads,
    ...(workerEnv ? { workerEnv } : {}),
    planBuyer: (_machine, r, log) =>
      new PlanBuyer({ gatewayUrl: "https://gateway.example", reads: r, scheme: () => scheme, machineAddress: PLAN_PAYER.address, price: 15_000n, daily: new DailySpend(1_000_000n), log, fetch: options.fetch ? options.fetch(g) : g.fetch }),
  });
  return { t, g, scheme };
}

const PLAN = JSON.stringify({ segments: [{ clip: "clips-1.mp4", from: 0, to: 5 }, { clip: "clips-1.mp4", from: 6, to: 11 }] });

describe("video-cut on the skill base", () => {
  it("analyzes, buys its plan (0.015 USDC, x402), renders; its ledger has the revenue, the plan and the split", async () => {
    const script = await workerScript(FAKE_VIDEO_CUT);
    const { t, g, scheme } = await videoCutMachine(PLAN, ({ inDir, outDir }) => ({
      analyze: [node, script, "analyze", inDir, outDir],
      render: [node, script, "render", inDir, outDir],
    }));
    const { inner } = await callRun(t.machine, { skill: "video-cut", version: "1.0.0", inputs: { clips: [fileEntry("rushes.mp4", "video/mp4", "not really a video")], instruction: "fast cuts", seconds: "10" } });
    expect(inner!.status).toBe(200);
    const outputs = (inner!.body as { outputs: Record<string, { mediaType: string; data: string }> }).outputs;
    expect(outputs["promo"]!.mediaType).toBe("video/mp4");
    expect(Buffer.from(outputs["promo"]!.data, "base64").toString()).toContain('"clip":"clips-1.mp4"');
    expect(outputs["report"]!.mediaType).toBe("application/json");
    // the plan was bought once, from the gateway, with the scene list and the instruction
    expect(scheme.signed).toHaveLength(1);
    expect(JSON.stringify(g.calls[0])).toContain("fast cuts");
    expect(JSON.stringify(g.calls[0])).not.toContain("not really a video");
    await t.splitter.flush();
    await t.machine.ledger.flush();
    const lines = ledgerLines(t.hedera).filter((l) => l.kind !== "hbar-fee");
    const revenue = lines.filter((l) => l.kind === "revenue");
    const costs = lines.filter((l) => l.kind === "usdc-cost");
    expect(revenue.map((l) => [l.amount, l.counterparty])).toEqual([["50000", "0.0.8001"]]);
    expect(costs.map((l) => [l.amount, l.counterparty]).sort()).toEqual([
      ["15000", g.account],
      ["35000", CREATOR.account],
    ].sort());
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      const link = hashscanTransactionUrl(line.txId!);
      expect(isHashscanUrl(link)).toBe(true);
      expect(link).not.toContain("@");
    }
    // the split is on the net: 0.05 - 0.015 = 0.035, in one transfer to three recipients
    expect(t.transfers.sent).toHaveLength(1);
    expect(t.transfers.sent[0]!.legs.map((l) => [l.account, l.amount])).toEqual([
      [CREATOR.account, 29_750n],
      [OPERATOR.account, 3_500n],
      [PLATFORM.account, 1_750n],
    ]);
  });

  it("refuses the call (nothing paid, nothing bought) when the worker refuses the clips", async () => {
    const script = await workerScript(`process.exit(2)`);
    const { t, scheme } = await videoCutMachine(PLAN, ({ inDir, outDir }) => ({ analyze: [node, script, inDir, outDir], render: [node, script, inDir, outDir] }));
    const { inner } = await callRun(t.machine, { skill: "video-cut", version: "1.0.0", inputs: { clips: [fileEntry("a.mp4", "video/mp4", "x")] } });
    expect(inner).toMatchObject({ status: 422, receipt: null });
    expect(scheme.signed).toHaveLength(0);
    expect(t.facilitator.settled).toHaveLength(0);
  });

  it("uses the fallback plan when the model's answer is not usable (the plan was still paid, and is on the ledger)", async () => {
    const script = await workerScript(FAKE_VIDEO_CUT);
    const { t, scheme } = await videoCutMachine("I cannot help with that.", ({ inDir, outDir }) => ({
      analyze: [node, script, "analyze", inDir, outDir],
      render: [node, script, "render", inDir, outDir],
    }));
    const { inner } = await callRun(t.machine, { skill: "video-cut", version: "1.0.0", inputs: { clips: [fileEntry("a.mp4", "video/mp4", "x")], seconds: "10" } });
    expect(inner!.status).toBe(200);
    expect(scheme.signed).toHaveLength(1);
    await t.machine.ledger.flush();
    expect(ledgerLines(t.hedera).filter((l) => l.kind === "usdc-cost" && l.amount === "15000")).toHaveLength(1);
  });

  it("stops buying plans for a payer who leaves them unpaid (calls not charged), not for the others", async () => {
    // render fails when the target is 7 s: the call is not charged, the plan stays unpaid
    const script = await workerScript(FAKE_VIDEO_CUT.replace('if (mode === "analyze") {', 'if (mode === "render" && job.targetSeconds === 7) process.exit(1);\nif (mode === "analyze") {'));
    const gateJson = { ...JSON.parse(readFileSync(path.join(repo, "skills/video-cut/machine/gate.json"), "utf8")) };
    gateJson.plan = { ...gateJson.plan, unpaidPerPayerDaily: 2 };
    const capped = loadSkill(gateJson, new Uint8Array(readFileSync(path.join(repo, "skills/video-cut/manifest.json"))));
    const { t, scheme } = await videoCutMachine(PLAN, ({ inDir, outDir }) => ({ analyze: [node, script, "analyze", inDir, outDir], render: [node, script, "render", inDir, outDir] }), undefined, { skill: capped });
    const failing = { skill: "video-cut", version: "1.0.0", inputs: { clips: [fileEntry("a.mp4", "video/mp4", "x")], seconds: "7" } };
    for (let i = 0; i < 3; i++) {
      const { inner } = await callRun(t.machine, failing, { payer: "0.0.8001" });
      expect(inner!.status).toBe(500);
    }
    // two plans bought, the third call got the fallback (nothing signed for it)
    expect(scheme.signed).toHaveLength(2);
    expect(t.facilitator.settled).toHaveLength(0);
    // another payer still gets a bought plan
    const { inner } = await callRun(t.machine, { ...failing, inputs: { ...failing.inputs, seconds: "10" } }, { payer: "0.0.8002" });
    expect(inner!.status).toBe(200);
    expect(scheme.signed).toHaveLength(3);
  });

  it("counts a plan paid with no settlement id as a cost of the call: the split is on the net, no plan line", async () => {
    const script = await workerScript(FAKE_VIDEO_CUT);
    const { t, scheme } = await videoCutMachine(PLAN, ({ inDir, outDir }) => ({ analyze: [node, script, "analyze", inDir, outDir], render: [node, script, "render", inDir, outDir] }), undefined, {
      fetch: (g) => (async (url: string | URL | Request, init?: RequestInit) => {
        if (new Headers(init?.headers).has("payment-signature")) throw new TypeError("connection reset");
        return g.fetch(url, init);
      }) as typeof globalThis.fetch,
    });
    const { inner } = await callRun(t.machine, { skill: "video-cut", version: "1.0.0", inputs: { clips: [fileEntry("a.mp4", "video/mp4", "x")], seconds: "10" } });
    expect(inner!.status).toBe(200);
    expect(scheme.signed).toHaveLength(1);
    await t.splitter.flush();
    await t.machine.ledger.flush();
    expect(ledgerLines(t.hedera).filter((l) => l.kind === "usdc-cost" && l.amount === "15000")).toHaveLength(0);
    expect(t.transfers.sent[0]!.legs.reduce((sum, l) => sum + l.amount, 0n)).toBe(35_000n);
  });

  const tools = ["ffmpeg", "ffprobe"].every((tool) => spawnSync(tool, ["-version"], { stdio: "ignore" }).status === 0);
  it.skipIf(!tools)("runs the real video-cut worker under the supervisor (ffmpeg on this machine)", async () => {
    const dir = await tempDir();
    const clip = path.join(dir, "clip.mp4");
    const made = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=30:duration=6", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", clip]);
    expect(made.status).toBe(0);
    const main = path.join(repo, "skills/video-cut/src/worker/main.ts");
    const { t, scheme } = await videoCutMachine("not json", ({ inDir, outDir }) => ({
      analyze: [node, main, "analyze", "--in", inDir, "--out", outDir],
      render: [node, main, "render", "--in", inDir, "--out", outDir],
    }), { PATH: process.env.PATH ?? "" });
    const { inner } = await callRun(t.machine, { skill: "video-cut", version: "1.0.0", inputs: { clips: [fileEntry("clip.mp4", "video/mp4", readFileSync(clip))], seconds: "5" } });
    expect(inner!.status).toBe(200);
    const outputs = (inner!.body as { outputs: Record<string, { data: string }> }).outputs;
    const promo = Buffer.from(outputs["promo"]!.data, "base64");
    expect(promo.subarray(4, 8).toString()).toBe("ftyp");
    const report = JSON.parse(Buffer.from(outputs["report"]!.data, "base64").toString()) as { ok: boolean; durationSeconds: number };
    expect(report.ok).toBe(true);
    expect(Math.abs(report.durationSeconds - 5)).toBeLessThanOrEqual(0.5);
    expect(scheme.signed).toHaveLength(1);
  }, 120_000);
});
