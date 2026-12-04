/**
 * The gate keeps its inner limits inside the call's request limit (src/budget.ts): a call starts
 * from the queue only while the time left covers its worst case, and the plan purchase is bounded.
 * (The order of the limits across the whole chain, on the real configs: packages/cli/test/timeoutChain.test.ts.)
 */
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GATE_STEPS_MS, PLAN_BUDGET_MS, workBudgetMs, workerRuns } from "../src/budget.ts";
import { loadSkill } from "../src/config.ts";
import { DailySpend, PlanBuyer } from "../src/plan.ts";
import { DEFAULT_GRACE_MS } from "../src/worker.ts";
import { countingScheme, mockGateway, PLAN_PAYER } from "./gateway.ts";
import { callRun, createSkillTestMachine, echoSkill, fakeReads, fileEntry, tempDir, TEST_GRACE_MS, workerScript } from "./helpers.ts";

const node = process.execPath;
const repo = path.resolve(import.meta.dirname, "../../..");
const waitUntil = async (condition: () => boolean) => {
  while (!condition()) await new Promise((resolve) => setTimeout(resolve, 2));
};

describe("workBudgetMs", () => {
  it("adds every worker run with its grace, the plan budget (video-cut) and the gate's steps", () => {
    const single = echoSkill().config;
    expect(workerRuns(single)).toEqual(["run"]);
    expect(workBudgetMs(single)).toBe(20_000 + DEFAULT_GRACE_MS + GATE_STEPS_MS);
    const videoCut = loadSkill(JSON.parse(readFileSync(path.join(repo, "skills/video-cut/machine/gate.json"), "utf8")), new Uint8Array(readFileSync(path.join(repo, "skills/video-cut/manifest.json")))).config;
    expect(workerRuns(videoCut)).toEqual(["analyze", "render"]);
    expect(workBudgetMs(videoCut)).toBe(2 * (videoCut.worker.timeoutMs + DEFAULT_GRACE_MS) + PLAN_BUDGET_MS + GATE_STEPS_MS);
    expect(workBudgetMs(videoCut, 1_000, 500)).toBe(2 * (videoCut.worker.timeoutMs + 1_000) + 500 + GATE_STEPS_MS);
  });
});

/** The echo worker, holding its run until a release file exists (written by the test). */
const HOLD = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const [inDir, outDir] = process.argv.slice(2);
const job = JSON.parse(readFileSync(inDir + "/job.json", "utf8"));
const text = readFileSync(inDir + "/" + job.docs[0], "utf8");
if (text.startsWith("hold:")) {
  const [, started, release] = text.split(":");
  writeFileSync(started, "1");
  while (!existsSync(release)) await new Promise((r) => setTimeout(r, 10));
}
writeFileSync(outDir + "/copy.txt", text);
`;

const run = (text: string) => ({ skill: "echo-skill", version: "1.0.0", inputs: { docs: [fileEntry("notes.txt", "text/plain", text)] } });

describe("a call starts from the queue only while the time left covers its worst case", () => {
  it("answers 503 busy, without any charge, to a call that waited too long; serves one that did not", async () => {
    const skill = echoSkill();
    // the test gate's worst case: 20 s + its 10 s grace + 2 s, against a 45 s request limit: 13 s of queue at most
    expect(workBudgetMs(skill.config, TEST_GRACE_MS)).toBe(32_000);
    expect(skill.config.requestTimeoutMs).toBe(45_000);
    let skew = 0;
    const script = await workerScript(HOLD);
    const t = await createSkillTestMachine({
      skill,
      commands: ({ inDir, outDir }) => ({ run: [node, script, inDir, outDir] }),
      reads: fakeReads({ manifestHash: skill.manifestHash }),
      now: () => Date.now() + skew,
    });
    const dir = await tempDir();
    const started = path.join(dir, "started");
    const release = path.join(dir, "release");

    // A holds the worker; B (another payer) waits behind it; the machine's clock then moves 14 s
    const first = callRun(t.machine, run(`hold:${started}:${release}`));
    await waitUntil(() => existsSync(started));
    const second = callRun(t.machine, run("late"), { payer: "0.0.8002" });
    await waitUntil(() => t.gate.waiting === 1);
    skew = 14_000;
    const { writeFile } = await import("node:fs/promises");
    await writeFile(release, "go");
    const a = await first;
    const b = await second;
    expect(a.inner!.status).toBe(200);
    expect(b.inner).toMatchObject({ status: 503, receipt: null, body: { error: { code: "busy" } } });
    expect(JSON.stringify(b.inner!.body)).toMatch(/nothing was charged/);
    expect(t.facilitator.settled).toHaveLength(1);

    // a call that waited less than the margin is served
    const { rm } = await import("node:fs/promises");
    await rm(started);
    await rm(release);
    const third = callRun(t.machine, run(`hold:${started}:${release}`));
    await waitUntil(() => existsSync(started));
    const fourth = callRun(t.machine, run("in time"), { payer: "0.0.8002" });
    await waitUntil(() => t.gate.waiting === 1);
    skew += 12_000;
    await writeFile(release, "go");
    expect((await third).inner!.status).toBe(200);
    expect((await fourth).inner!.status).toBe(200);
    expect(t.facilitator.settled).toHaveLength(3);
  });
});

/** video-cut's fake worker (as in videoCut.test.ts): analyze describes the clips, render writes the plan. */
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

describe("a call that did not wait, paid per call, starts only while its time covers the worst case", () => {
  it("is refused before any work when its time left is under the worst case (402, not charged: red team 2, G1, closed the window's gap)", async () => {
    // a request limit under the worst case (32 s): before G1 a call that never waited was still
    // started, and the kit, not the gate, stopped it while its worker ran on
    const skill = echoSkill({ requestTimeoutMs: 20_000 });
    expect(workBudgetMs(skill.config, TEST_GRACE_MS)).toBeGreaterThan(skill.config.requestTimeoutMs);
    const script = await workerScript(HOLD);
    const t = await createSkillTestMachine({ skill, commands: ({ inDir, outDir }) => ({ run: [node, script, inDir, outDir] }), reads: fakeReads({ manifestHash: skill.manifestHash }) });
    const { inner } = await callRun(t.machine, run("quick"));
    expect(inner!.status).toBe(402);
    expect(inner!.receipt).toBeNull();
    expect(t.facilitator.settled).toHaveLength(0);
  });
});

describe("the plan purchase is bounded", () => {
  it("gives up on a gateway that never answers after the plan budget, and renders with the fallback plan (nothing signed)", async () => {
    const skill = loadSkill(JSON.parse(readFileSync(path.join(repo, "skills/video-cut/machine/gate.json"), "utf8")), new Uint8Array(readFileSync(path.join(repo, "skills/video-cut/manifest.json"))));
    const g = await mockGateway(JSON.stringify({ segments: [{ clip: "clips-1.mp4", from: 0, to: 5 }] }));
    const scheme = countingScheme();
    const reads = fakeReads({ manifestHash: skill.manifestHash, gatewayAddress: g.address, gatewayAccount: g.account, gatewayHpke: g.hpke });
    let asked = 0;
    let aborted = 0;
    // the gateway's first answer never comes: only the gate's plan budget can end the wait
    const silent = ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        asked++;
        init?.signal?.addEventListener("abort", () => {
          aborted++;
          reject(new Error("aborted"));
        });
      })) as typeof globalThis.fetch;
    const script = await workerScript(FAKE_VIDEO_CUT);
    const t = await createSkillTestMachine({
      skill,
      commands: ({ inDir, outDir }) => ({ analyze: [node, script, "analyze", inDir, outDir], render: [node, script, "render", inDir, outDir] }),
      reads,
      planBudgetMs: 300,
      planBuyer: (_machine, r, log) =>
        new PlanBuyer({ gatewayUrl: "https://gateway.example", reads: r, scheme: () => scheme, machineAddress: PLAN_PAYER.address, price: 15_000n, daily: new DailySpend(1_000_000n), log, fetch: silent }),
    });
    const { inner } = await callRun(t.machine, { skill: "video-cut", version: "1.0.0", inputs: { clips: [fileEntry("a.mp4", "video/mp4", "x")], seconds: "10" } });
    expect(inner!.status).toBe(200);
    expect(asked).toBe(1);
    expect(aborted).toBe(1);
    expect(scheme.signed).toHaveLength(0);
    const promo = Buffer.from((inner!.body as { outputs: { promo: { data: string } } }).outputs.promo.data, "base64").toString();
    expect(promo).toContain("FAKE-MP4:");
  });
});

describe("the plan budget bounds the whole purchase, the chain reads included", () => {
  it("a chain read that never ends uses up the budget: nothing is signed, no paid call is sent, the fallback plan renders", async () => {
    const skill = loadSkill(JSON.parse(readFileSync(path.join(repo, "skills/video-cut/machine/gate.json"), "utf8")), new Uint8Array(readFileSync(path.join(repo, "skills/video-cut/manifest.json"))));
    const g = await mockGateway(JSON.stringify({ segments: [{ clip: "clips-1.mp4", from: 0, to: 5 }] }));
    const scheme = countingScheme();
    const base = fakeReads({ manifestHash: skill.manifestHash, gatewayAddress: g.address, gatewayAccount: g.account, gatewayHpke: g.hpke });
    let hung = 0;
    // the gateway's admission read hangs (a relay that never answers): only the plan budget ends it
    const reads = { ...base, isAdmitted: (address: string, role: string) => (role === "inference" ? (hung++, new Promise<boolean>(() => {})) : base.isAdmitted(address, role)) };
    const posts: string[] = [];
    const fetchFn = ((url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") posts.push(String(url));
      return g.fetch(url, init);
    }) as typeof globalThis.fetch;
    const script = await workerScript(FAKE_VIDEO_CUT);
    const t = await createSkillTestMachine({
      skill,
      commands: ({ inDir, outDir }) => ({ analyze: [node, script, "analyze", inDir, outDir], render: [node, script, "render", inDir, outDir] }),
      reads,
      planBudgetMs: 300,
      planBuyer: (_machine, r, log) =>
        new PlanBuyer({ gatewayUrl: "https://gateway.example", reads: r, scheme: () => scheme, machineAddress: PLAN_PAYER.address, price: 15_000n, daily: new DailySpend(1_000_000n), log, fetch: fetchFn }),
    });
    const { inner } = await callRun(t.machine, { skill: "video-cut", version: "1.0.0", inputs: { clips: [fileEntry("a.mp4", "video/mp4", "x")], seconds: "10" } });
    expect(inner!.status).toBe(200);
    expect(hung).toBe(1);
    expect(posts).toHaveLength(0);
    expect(scheme.signed).toHaveLength(0);
    const promo = Buffer.from((inner!.body as { outputs: { promo: { data: string } } }).outputs.promo.data, "base64").toString();
    expect(promo).toContain("FAKE-MP4:");
  });

  it("a budget already spent sends nothing at all (no attestation read, no signature)", async () => {
    const g = await mockGateway("{}");
    const scheme = countingScheme();
    let asked = 0;
    const fetchFn = ((url: string | URL | Request, init?: RequestInit) => {
      asked++;
      return g.fetch(url, init);
    }) as typeof globalThis.fetch;
    const reads = fakeReads({ manifestHash: `0x${"00".repeat(32)}`, gatewayAddress: g.address, gatewayAccount: g.account, gatewayHpke: g.hpke });
    const log = (await import("@am/enclave-kit")).createLogger({ sink: () => {} });
    const buyer = new PlanBuyer({ gatewayUrl: "https://gateway.example", reads, scheme: () => scheme, machineAddress: PLAN_PAYER.address, price: 15_000n, daily: new DailySpend(1_000_000n), log, fetch: fetchFn });
    await expect(buyer.buy({ messages: [] }, AbortSignal.abort())).rejects.toMatchObject({ nothingSigned: true });
    expect(asked).toBe(0);
    expect(scheme.signed).toHaveLength(0);
  });
});
