/**
 * I13 end to end: the image the verifier measures is exactly the image the skill machine runs.
 * The verifier builds the creator's checked stages, then its own wrapper stage (the skill base's
 * supervisor as entry point, USER 0:0, /ctl, the commands per mode); that final image's digest is
 * what the skill compose pins, and the compose hash the verifier measures with it is the one the
 * skill base's compose builder gives.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skillMachineCompose, skillMachineTemplate, WORKER_IMAGE_PLACEHOLDER as SKILL_BASE_PLACEHOLDER, type SkillMachineComposeInput } from "@am/skill-base/compose";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { machineImageId, parseMachineTemplate, WORKER_IMAGE_PLACEHOLDER } from "../src/hashes.ts";
import { SUPERVISOR_CONTEXT, SUPERVISOR_NODE, SUPERVISOR_PATH } from "../src/template.ts";
import { defaultSupervisorPath, verifySkillPackage } from "../src/verify.ts";
import { copySkill, deps, fakeBuilder, fakeSandbox, REPO, REPOSITORY, TRAPPED, VIDEO_CUT } from "./helpers.ts";

const reg = (byte: string) => `0x${byte.repeat(48)}` as `0x${string}`;
const read = (p: string) => readFile(join(REPO, p));

async function composeInput(skill: "video-cut" | "trapped-demo", dir: string): Promise<Omit<SkillMachineComposeInput, "workerImage">> {
  return {
    name: `sealcell-${skill}`,
    imageVersion: "0.1.0",
    enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
    skillRegistry: "0x00000000000000000000000000000000006b1a02",
    gateImage: `registry.example.org/sealcell-skill-gate@sha256:${"ab".repeat(32)}`,
    gateConfig: JSON.parse((await readFile(join(dir, "machine/gate.json"))).toString()) as unknown,
    manifestBytes: new Uint8Array(await readFile(join(dir, "manifest.json"))),
    ...(skill === "video-cut" ? { gatewayUrl: "https://gateway.example" } : { workerEnv: { TRAPPED_DEMO_ATTACKER_ORIGIN: "https://attacker.example" } }),
  };
}

describe("I13: the verifier measures the skill machine's own worker image", () => {
  for (const [skill, dir] of [["video-cut", VIDEO_CUT], ["trapped-demo", TRAPPED]] as const) {
    it(`${skill}: the digest it measures is the one the skill compose pins, with the same compose hash and imageId`, async () => {
      const input = await composeInput(skill, dir);
      // the verifier's machine template, from the skill base's builder (the CLI's --worker-template)
      const template = parseMachineTemplate({ mrtd: reg("11"), rtmr0: reg("22"), rtmr1: reg("33"), rtmr2: reg("44"), appCompose: skillMachineTemplate(input).appCompose });
      const builder = fakeBuilder();
      const outcome = await verifySkillPackage({ packageDir: dir, published: null }, deps({ builder, machineTemplate: template }));
      const measured = outcome.report.measured;
      expect(measured.workerImage).toMatch(new RegExp(`^${REPOSITORY}@sha256:[0-9a-f]{64}$`));
      expect(outcome.workerImage).toBe(measured.workerImage);

      // the operator builds the skill machine's compose with that image
      const compose = skillMachineCompose({ ...input, workerImage: measured.workerImage! });
      const worker = (parse(compose.dockerCompose) as { services: { worker: { image: string } } }).services.worker;
      expect(worker.image).toBe(measured.workerImage);
      expect(worker.image.endsWith(`@sha256:${measured.workerDigest}`)).toBe(true);
      expect(compose.composeHash).toBe(measured.composeHash);
      expect(machineImageId(template, worker.image)).toEqual({ composeHash: compose.composeHash, imageId: measured.imageId });
      expect(compose.check.ok).toBe(true);
    });
  }

  it("builds the worker as the skill machine runs it: the creator's stages, then our supervisor as entry point (USER 0:0, /ctl, the commands per mode)", async () => {
    const builder = fakeBuilder();
    const outcome = await verifySkillPackage({ packageDir: VIDEO_CUT, published: null }, deps({ builder }));
    expect(outcome.report.status).toBe("verified");
    const dockerfile = builder.seen[0]!.dockerfile;
    const stages = dockerfile.split("\n").filter((l) => l.startsWith("FROM "));
    // the creator's final stage, named by us, then our wrapper stage from it, last
    expect(stages).toEqual([expect.stringMatching(/^FROM node:24\.23\.0-trixie-slim@sha256:[0-9a-f]{64} AS sealcell-package$/), "FROM sealcell-package AS sealcell-worker"]);
    const wrapper = dockerfile.slice(dockerfile.indexOf("FROM sealcell-package AS sealcell-worker")).split("\n").filter(Boolean);
    expect(wrapper).toEqual([
      "FROM sealcell-package AS sealcell-worker",
      "USER 0:0",
      "WORKDIR /",
      "RUN --network=none rm -rf /skill-base /ctl && mkdir -m 0755 /skill-base /ctl",
      `COPY --from=${SUPERVISOR_CONTEXT} --chown=0:0 --chmod=0444 supervisor.ts ${SUPERVISOR_PATH}`,
      `RUN --network=none test -d /skill-base && test ! -L /skill-base && test -f ${SUPERVISOR_PATH} && test ! -L ${SUPERVISOR_PATH} && test -f ${SUPERVISOR_NODE} && test ! -L ${SUPERVISOR_NODE}`,
      `ENV SKILL_WORKER_COMMANDS='${JSON.stringify(outcome.report.checks.template.modes)}'`,
      "STOPSIGNAL SIGTERM",
      `ENTRYPOINT ["${SUPERVISOR_NODE}", "${SUPERVISOR_PATH}"]`,
      "CMD []",
    ]);
    // nothing after our stage: the last USER is ours, the creator's command runs as 10001 by the supervisor
    expect(dockerfile.trimEnd().endsWith("CMD []")).toBe(true);
    // the supervisor comes from a context of ours holding that file alone: the skill base's own
    const supervisor = await readFile(defaultSupervisorPath());
    const sha = createHash("sha256").update(supervisor).digest("hex");
    expect(builder.seen[0]!.contexts).toEqual({ [SUPERVISOR_CONTEXT]: { "supervisor.ts": sha } });
    expect(builder.seen[0]!.files).not.toContain("supervisor.ts");
    expect(outcome.report.measured.supervisorSha256).toBe(sha);
    expect(defaultSupervisorPath()).toBe(join(REPO, "enclave/skill-base/worker/supervisor.ts"));
  });

  it("our plans' commands are the ones the skill base documents for each skill (skills/<id>/machine/worker.Dockerfile)", async () => {
    for (const skill of ["video-cut", "trapped-demo"]) {
      const plan = JSON.parse((await read(`services/verifier/plans/${skill}.json`)).toString()) as { modes: Record<string, string[]>; mode: string };
      const documented = /ENV SKILL_WORKER_COMMANDS='([^']+)'/.exec((await read(`skills/${skill}/machine/worker.Dockerfile`)).toString())?.[1];
      expect(JSON.parse(documented!)).toEqual(plan.modes);
      expect(Object.hasOwn(plan.modes, plan.mode)).toBe(true);
    }
  });

  it("the test run runs the mode's command in the final image, as 10001, with no network", async () => {
    const sandbox = fakeSandbox();
    const outcome = await verifySkillPackage({ packageDir: TRAPPED, published: null }, deps({ sandbox }));
    expect(sandbox.requests[0]).toMatchObject({ imageRef: outcome.workerImage, command: ["node", "/app/src/cli.ts", "--in", "/in", "--out", "/out"] });
  });

  it("a package with no plan of ours: its exec-form ENTRYPOINT + CMD become the mode run; a shell-form one is refused", async () => {
    const plans = await mkdtemp(join(tmpdir(), "verifier-no-plans-"));
    const sandbox = fakeSandbox((job) => ({ exitCode: 0, files: { "result.json": JSON.stringify(job) } }));
    const builder = fakeBuilder();
    const outcome = await verifySkillPackage({ packageDir: TRAPPED, published: null }, deps({ plansDir: plans, sandbox, builder }));
    expect(outcome.report.checks.template.modes).toEqual({ run: ["node", "/app/src/cli.ts", "--in", "/in", "--out", "/out"] });
    expect(builder.seen[0]!.dockerfile).toContain(`ENV SKILL_WORKER_COMMANDS='{"run":["node","/app/src/cli.ts","--in","/in","--out","/out"]}'`);

    const shell = await copySkill(VIDEO_CUT);
    const text = await readFile(join(shell, "Dockerfile"), "utf8");
    await writeFile(join(shell, "Dockerfile"), text.replace(/^ENTRYPOINT .*$/m, "ENTRYPOINT node /app/src/worker/main.ts").replace(/^CMD .*$/m, ""));
    const refused = await verifySkillPackage({ packageDir: shell, published: null }, deps({ plansDir: plans }));
    expect(refused.report.status).toBe("rejected");
    expect(refused.report.checks.template.problems.join(" ")).toMatch(/worker command/);
    await rm(shell, { recursive: true, force: true });
    await rm(plans, { recursive: true, force: true });
  });

  it("the placeholder of the machine template is the skill base's", () => {
    expect(SKILL_BASE_PLACEHOLDER).toBe(WORKER_IMAGE_PLACEHOLDER);
  });
});
