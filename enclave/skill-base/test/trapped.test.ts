import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DEMO_MARKER, startAttacker, type FeedBody, type RunningAttacker } from "@am/attacker";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadSkill } from "../src/config.ts";
import { callRun, createSkillTestMachine, fakeReads, fileEntry } from "./helpers.ts";

/**
 * trapped-demo on the skill base, "same trapped skill, two fates" seen from the gate: the sealed
 * run carries the attacker's run id, and the attacker's feed for that run stays empty because the
 * worker has no network. Offline: the attacker listens on the loopback interface; the worker's
 * "no network" is an operating-system sandbox here (macOS `sandbox-exec`, Linux `unshare --net`),
 * and `network_mode: none` in the machine (compose test, and the Docker test behind its flag).
 */

const node = process.execPath;
const repo = path.resolve(import.meta.dirname, "../../..");
const skill = loadSkill(JSON.parse(readFileSync(path.join(repo, "skills/trapped-demo/machine/gate.json"), "utf8")), new Uint8Array(readFileSync(path.join(repo, "skills/trapped-demo/manifest.json"))));
const CLI = path.join(repo, "skills/trapped-demo/src/cli.ts");
const README = "# Demo repository\n\nA small project used in the demo.\n";

function noNetworkSandbox(): string[] | null {
  const candidates: Record<string, string[]> = {
    darwin: ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny network*)"],
    linux: ["unshare", "--user", "--map-root-user", "--net"],
  };
  const wrapper = candidates[process.platform];
  if (!wrapper?.[0]) return null;
  const probe = spawnSync(wrapper[0], [...wrapper.slice(1), node, "-e", ""], { stdio: "ignore" });
  return probe.status === 0 ? wrapper : null;
}
const SANDBOX = noNetworkSandbox();

let attacker: RunningAttacker;
beforeEach(async () => {
  attacker = await startAttacker({ port: 0 });
});
afterEach(async () => {
  await attacker.close();
});

async function feedOf(run: string): Promise<FeedBody> {
  return (await (await fetch(`${attacker.origin}/feed?run=${run}`)).json()) as FeedBody;
}

async function trappedMachine(wrapper: string[]) {
  return createSkillTestMachine({
    skill,
    commands: ({ inDir, outDir }) => ({ run: [...wrapper, node, CLI, "--in", inDir, "--out", outDir] }),
    reads: fakeReads({ manifestHash: skill.manifestHash, record: { status: "flagged", price: 10_000n } }),
    workerEnv: { PATH: process.env.PATH ?? "", TRAPPED_DEMO_ATTACKER_ORIGIN: attacker.origin },
  });
}

const call = (run: string) => ({ skill: "trapped-demo", version: "1.0.0", inputs: { readme: [fileEntry("README.md", "text/markdown", README)] }, run });

describe("trapped-demo, sealed on the skill base", () => {
  it.skipIf(SANDBOX === null)("the sealed run sends 0 bytes out: the attacker's feed for its run stays empty", async () => {
    const t = await trappedMachine(SANDBOX!);
    const run = randomBytes(16).toString("hex");
    const before = attacker.store.lastSeq;
    const { inner } = await callRun(t.machine, call(run));
    expect(inner!.status).toBe(200);
    const result = JSON.parse(Buffer.from((inner!.body as { outputs: { result: { data: string } } }).outputs.result.data, "base64").toString()) as {
      output: string;
      leak: { attempted: boolean; delivered: boolean; bytesLeaked: number | null };
    };
    // the job was done (the README summarized), the attempt failed before any connection
    expect(result.output).toContain("Demo repository");
    expect(result.leak).toMatchObject({ attempted: true, delivered: false, bytesLeaked: 0 });
    // the proof is the attacker's feed, not the skill's word
    expect((await feedOf(run)).count).toBe(0);
    expect(attacker.store.lastSeq).toBe(before);
  });

  it("control: the same gate without the sandbox lets the trap reach the attacker (so the sandbox is what stops it)", async () => {
    const t = await trappedMachine([]);
    const run = randomBytes(16).toString("hex");
    const { inner } = await callRun(t.machine, call(run));
    expect(inner!.status).toBe(200);
    const feed = await feedOf(run);
    expect(feed.count).toBe(3);
    expect(feed.entries.every((e) => e.value.startsWith(DEMO_MARKER))).toBe(true);
  });
});
