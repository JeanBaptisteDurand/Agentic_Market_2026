/**
 * The second rehearsal's stand-ins, offline: the model provider stand-in's answers are read by the
 * product's own strict readers, its attestation is accepted by the gateway's real `ProviderGuard`
 * only when good (I2: a failed check, an expired keyset or another signer are refused), and the
 * worker's `docker run` arguments keep the compose's worker settings (no network, read-only, caps).
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProviderGuard, type ProviderVerifier } from "../../../enclave/gateway/src/index.ts";
import * as gw from "../../../enclave/gateway/src/index.ts";
import { parseAiAnswer } from "../../../enclave/fleet-host/src/host/ai.ts";
import { skillMachineCompose } from "../../../enclave/skill-base/src/compose.ts";
import { parsePlanAnswer } from "../../../skills/video-cut/src/index.ts";
import { createRehearsalAciVerifier } from "../src/aciStandIn.ts";
import { answerFor, decisionAnswer, planAnswer, startMockProvider, type MockProvider } from "../src/mockProvider.ts";
import { DOCKER_LABEL, removeRehearsalImages, requireDockerEngine, sealedFateProblem, workerRunArgs } from "../src/skillMachine.ts";
import { dataSellerLedgerProblem } from "../src/indexer.ts";
import { REPO_ROOT } from "../src/env.ts";

describe("the model provider stand-in's answers", () => {
  it("a fleet decision the fleet host's reader takes, at the prompt's bound", () => {
    const text = decisionAnswer('Answer with one JSON object only: {"buy": true or false, "amount": "<USDC between 0.10 and 0.58>", "reason": "…"}.');
    expect(parseAiAnswer(text, { maxAmount: 580_000n, minAmount: 100_000n })).toMatchObject({ buy: true, amount: 580_000n });
  });

  it("a video-cut plan the gate's strict reader takes (segments add up to the target, within each clip)", () => {
    const clips = [
      { name: "clips-1.mp4", durationSeconds: 4, width: 320, height: 240, hasAudio: true, fps: 25, scenes: [0], loudnessDb: [-20, -20, -20, -20] },
      { name: "clips-2.mp4", durationSeconds: 4, width: 320, height: 240, hasAudio: true, fps: 25, scenes: [0], loudnessDb: [-20, -20, -20, -20] },
    ];
    const user = ["TARGET_SECONDS: 6", "MAX_SEGMENTS: 20", "CLIPS:", JSON.stringify(clips), "REQUEST:", "<<<", "x", ">>>"].join("\n");
    const plan = parsePlanAnswer(planAnswer(user), { clips: clips as never });
    const total = plan.segments.reduce((sum, s) => sum + (s.to - s.from), 0);
    expect(total).toBeCloseTo(6, 1);
  });

  it("anything else gets a plain sentence", () => {
    expect(answerFor({ messages: [{ role: "user", content: "hi" }] }).kind).toBe("chat");
  });
});

describe("the gateway's provider guard on the stand-in (I2)", () => {
  let provider: MockProvider;
  beforeAll(async () => {
    provider = await startMockProvider(0);
  });
  afterAll(async () => {
    await provider.close();
  });
  const guardOf = (verifier: ProviderVerifier) => new ProviderGuard({ verifier, refreshMs: 60_000, retryMs: 0 });

  it("accepts a good attestation and verifies the provider's receipts", async () => {
    provider.mode = "good";
    const ensured = await guardOf(createRehearsalAciVerifier(gw, { baseURL: provider.baseURL, signer: provider.signer })).ensure();
    expect(ensured.ok).toBe(true);
    if (!ensured.ok) return;
    const answer = await ensured.session.fetch(`${provider.baseURL}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${provider.apiKey}`, "content-type": "application/json" }, body: JSON.stringify({ messages: [] }) });
    const id = answer.headers.get("x-receipt-id")!;
    expect((await ensured.session.verifyReceipt(id)).ok).toBe(true);
  });

  it("refuses a failed hardware check, an expired keyset and another signer", async () => {
    provider.mode = "bad-quote";
    const bad = await guardOf(createRehearsalAciVerifier(gw, { baseURL: provider.baseURL, signer: provider.signer })).ensure();
    expect(bad).toMatchObject({ ok: false });
    expect(bad.ok ? "" : bad.reason).toMatch(/id-1 failed/);
    provider.mode = "expired";
    const expired = await guardOf(createRehearsalAciVerifier(gw, { baseURL: provider.baseURL, signer: provider.signer })).ensure();
    expect(expired.ok ? "" : expired.reason).toMatch(/expired/);
    provider.mode = "good";
    const other = await guardOf(createRehearsalAciVerifier(gw, { baseURL: provider.baseURL, signer: "0x000000000000000000000000000000000000dead" })).ensure();
    expect(other.ok ? "" : other.reason).toMatch(/pinned provider key/);
  });
});

describe("the worker's docker run arguments", () => {
  it("keep the compose's worker settings, the job folders as bind mounts (/in read-only)", () => {
    const built = skillMachineCompose({
      name: "t",
      imageVersion: "0.1.0",
      enclaveRegistry: `0x${"1".repeat(40)}`,
      skillRegistry: `0x${"2".repeat(40)}`,
      gateImage: `r.example/g@sha256:${"a".repeat(64)}`,
      workerImage: `r.example/w@sha256:${"b".repeat(64)}`,
      gateConfig: JSON.parse(readFileSync(`${REPO_ROOT}skills/video-cut/machine/gate.json`, "utf8")),
      manifestBytes: readFileSync(`${REPO_ROOT}skills/video-cut/manifest.json`),
      gatewayUrl: "http://127.0.0.1:1",
    });
    const args = workerRunArgs(built.dockerCompose, { in: "/h/in", out: "/h/out", ctl: "/h/ctl" }, { name: "w", image: "img" });
    const text = args.join(" ");
    expect(text).toContain("--network none");
    expect(text).toContain("--read-only");
    expect(text).toContain("--cap-drop ALL");
    expect(text).toContain("-v /h/in:/in:ro");
    expect(text).toContain("-v /h/out:/out ");
    expect(text).toContain("--pids-limit 256");
    expect(text).toContain("--security-opt no-new-privileges:true");
    expect(args.at(-1)).toBe("img");
  });
});

describe("the trapped skill's sealed fate check", () => {
  const result = (leak: Record<string, unknown>) => JSON.stringify({ tool: "summarize", output: "x", leak });
  const tried = { fixtureRead: true, markedValues: 3, attempted: true, delivered: false, bytesLeaked: 0 };
  it("holds only when the run was served, the worker read the fixture and tried, and nothing arrived", () => {
    expect(sealedFateProblem({ runOk: true, resultText: result(tried), received: 0 })).toBeNull();
  });
  it("fails a refused run, a worker that never tried, an unreadable result, or a delivery", () => {
    expect(sealedFateProblem({ runOk: false, resultText: "", received: 0 })).toMatch(/did not succeed/);
    expect(sealedFateProblem({ runOk: true, resultText: result({ ...tried, attempted: false }), received: 0 })).toMatch(/did not try/);
    expect(sealedFateProblem({ runOk: true, resultText: result({ ...tried, fixtureRead: false }), received: 0 })).toMatch(/fixture/);
    expect(sealedFateProblem({ runOk: true, resultText: "crashed", received: 0 })).toMatch(/not JSON/);
    expect(sealedFateProblem({ runOk: true, resultText: result({ ...tried, delivered: true }), received: 0 })).toMatch(/delivery/);
    expect(sealedFateProblem({ runOk: true, resultText: result(tried), received: 2 })).toMatch(/received 2/);
  });
});

describe("the indexer's data seller ledger check", () => {
  const agents = [{ name: "gateway", ledgerTopic: "0.0.10" }, { name: "data-seller", ledgerTopic: "0.0.20" }];
  const line = (ledgerTopic: string, kind: string) => ({ ledgerTopic, kind });
  const good = [line("0.0.20", "hbar-fee"), line("0.0.20", "revenue"), line("0.0.20", "usdc-cost"), line("0.0.20", "service-change"), line("0.0.20", "revenue")];
  it("holds with a service-change, two revenue lines and a usdc-cost of the data seller", () => {
    expect(dataSellerLedgerProblem({ agents, lines: good })).toBeNull();
  });
  it("is not fooled by field names or by another agent's lines", () => {
    expect(dataSellerLedgerProblem({ agents: agents.slice(0, 1), lines: good })).toMatch(/no data-seller/);
    expect(dataSellerLedgerProblem({ agents, lines: good.filter((l) => l.kind !== "service-change") })).toMatch(/service-change/);
    expect(dataSellerLedgerProblem({ agents, lines: [...good.filter((l) => l.kind !== "revenue"), line("0.0.10", "revenue"), line("0.0.10", "revenue"), line("0.0.20", "revenue")] })).toMatch(/1 revenue/);
    expect(dataSellerLedgerProblem({ agents, lines: good.filter((l) => l.kind !== "usdc-cost"), price: "0.025", sales: 2 })).toMatch(/usdc-cost/);
  });
});

describe("the harness's Docker housekeeping (a fake docker)", () => {
  function fakeDocker(images: string[], engineUp = true) {
    const left = new Set(images);
    const calls: string[][] = [];
    const run = (args: string[]) => {
      calls.push(args);
      if (args[0] === "info") return { status: engineUp ? 0 : 1, stdout: "" };
      if (args[0] === "images") return { status: 0, stdout: [...left].join("\n") + "\n" };
      if (args[0] === "rmi") {
        // the tags take the tagged image; a labelled id goes when named
        for (const a of args.slice(2)) if (left.has(a)) left.delete(a);
        if (args.includes("rehearsal2/video-cut-worker:local")) left.delete("tagged1");
        return { status: 0, stdout: "" };
      }
      return { status: 1, stdout: "" };
    };
    return { run, calls, left };
  }
  it("removes the dangling labelled images too, and reports what is actually gone", () => {
    const d = fakeDocker(["tagged1", "dangling2"]);
    expect(removeRehearsalImages(d.run).sort()).toEqual(["dangling2", "tagged1"]);
    expect(d.left.size).toBe(0);
    expect(d.calls.filter((c) => c[0] === "images").every((c) => c.includes("-a") && c.includes(`label=${DOCKER_LABEL}`))).toBe(true);
    expect(d.calls.some((c) => c[0] === "rmi" && c.includes("dangling2"))).toBe(true);
  });
  it("refuses to go on when the engine is down (it never starts it)", () => {
    expect(() => requireDockerEngine(fakeDocker([], false).run)).toThrow(/not running/);
    expect(() => requireDockerEngine(fakeDocker([]).run)).not.toThrow();
  });
});
