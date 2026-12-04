/**
 * The worker image measured once (decision A6, option a): the live run reuses the image its own
 * dry run built and pushed, only for the same build inputs, and never pins another image.
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dockerCli } from "../src/docker.ts";
import { BUILD_INPUTS_LABEL, reuseProblems, workerImageRecord } from "../src/reuse.ts";
import { VerifierError, verifySkillPackage, type VerifyOutcome } from "../src/verify.ts";
import { REPOSITORY, TRAPPED, VIDEO_CUT, copySkill, deps, fakeBuilder } from "./helpers.ts";

const temps: string[] = [];
afterEach(async () => {
  for (const d of temps.splice(0)) await rm(d, { recursive: true, force: true });
});

/** The dry run: a build (salted: Docker builds are not reproducible), its record, the published fingerprints. */
async function dryRun(packageDir: string, salt = "dry-run") {
  const builder = fakeBuilder({ salt });
  const outcome = await verifySkillPackage({ packageDir, published: null }, deps({ builder }));
  const record = JSON.parse(JSON.stringify(workerImageRecord(outcome.report))) as Record<string, unknown>;
  const published = { imageId: outcome.report.measured.imageId as `0x${string}`, packageHash: outcome.report.measured.packageHash };
  return { builder, outcome, record, published };
}

const refusal = async (promise: Promise<VerifyOutcome>): Promise<string> => {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(VerifierError);
  return (error as Error).message;
};

describe("the live run reuses the dry run's image (--worker-image)", () => {
  it("a rebuild measures another digest (not reproducible): the published imageId no longer matches", async () => {
    const { published } = await dryRun(VIDEO_CUT);
    const rebuilt = await verifySkillPackage({ packageDir: VIDEO_CUT, published }, deps({ builder: fakeBuilder({ salt: "live-run" }) }));
    expect(rebuilt.report.status).toBe("rejected");
    expect(rebuilt.report.checks.fingerprints.imageIdMatches).toBe(false);
  });

  it("reusing it: no build, the same image, the same imageId, the status the dry run found", async () => {
    for (const skill of [VIDEO_CUT, TRAPPED]) {
      const { builder: first, outcome: dry, record, published } = await dryRun(skill);
      // the registry holds what the dry run pushed (with our label)
      expect(first.images.get(dry.workerImage as string)?.[BUILD_INPUTS_LABEL]).toBe(dry.report.measured.buildInputs?.hash);
      const live = fakeBuilder({ salt: "live-run", images: first.images });
      const outcome = await verifySkillPackage({ packageDir: skill, published, reuse: { imageRef: dry.workerImage as string, record } }, deps({ builder: live }));
      expect(live.requests).toHaveLength(0);
      expect(live.pinnedReads).toEqual([dry.workerImage]);
      expect(outcome.workerImage).toBe(dry.workerImage);
      expect(outcome.report.measured).toEqual(dry.report.measured);
      expect(outcome.report.checks.fingerprints).toMatchObject({ compared: true, imageIdMatches: true, packageHashMatches: true });
      expect(outcome.report.status).toBe(dry.report.status);
      expect(outcome.report.checks.run.ok).toBe(true);
    }
  });

  it("the manifest and machine/ are not in the image: filling the manifest's image and creator keeps the inputs", async () => {
    const dir = await copySkill(TRAPPED);
    temps.push(dir);
    const { builder: first, outcome: dry, record } = await dryRun(dir);
    expect(first.seen[0]!.files).not.toContain("manifest.json");
    expect(first.seen[0]!.files.some((f) => f.startsWith("machine/"))).toBe(false);
    // step 8.2 of the runbook: the manifest now names the image; step 8.3: the machine's compose is filled
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as Record<string, unknown>;
    manifest["image"] = dry.workerImage;
    await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
    await writeFile(join(dir, "machine/compose.json"), "{}\n");
    const outcome = await verifySkillPackage({ packageDir: dir, published: null, reuse: { imageRef: dry.workerImage as string, record } }, deps({ builder: fakeBuilder({ salt: "live", images: first.images }) }));
    expect(outcome.report.checks.fingerprints.manifestImage).toBe("matches");
    expect(outcome.report.measured.buildInputs).toEqual(dry.report.measured.buildInputs);
  });

  it("refuses when a file of the package changed since the dry run", async () => {
    const dir = await copySkill(VIDEO_CUT);
    temps.push(dir);
    const { builder: first, outcome: dry, record } = await dryRun(dir);
    await writeFile(join(dir, "src/worker/main.ts"), `${await readFile(join(dir, "src/worker/main.ts"), "utf8")}\n// changed\n`);
    const live = fakeBuilder({ images: first.images });
    const message = await refusal(verifySkillPackage({ packageDir: dir, published: null, reuse: { imageRef: dry.workerImage as string, record } }, deps({ builder: live })));
    expect(message).toMatch(/^refused to reuse --worker-image: changed since the dry run: the build context/);
    expect(live.requests).toHaveLength(0);
  });

  it("refuses when the Dockerfile or the supervisor changed", async () => {
    const dir = await copySkill(VIDEO_CUT);
    temps.push(dir);
    const { builder: first, outcome: dry, record } = await dryRun(dir);
    const elsewhere = await mkdtemp(join(tmpdir(), "verifier-supervisor-"));
    temps.push(elsewhere);
    const otherSupervisor = join(elsewhere, "supervisor.ts");
    await writeFile(otherSupervisor, "// another supervisor\n");
    expect(await refusal(verifySkillPackage({ packageDir: VIDEO_CUT, published: null, reuse: { imageRef: dry.workerImage as string, record } }, deps({ builder: fakeBuilder({ images: first.images }), supervisorPath: otherSupervisor })))).toMatch(/changed since the dry run: (?:.*, )?the supervisor$/);
    await writeFile(join(dir, "Dockerfile"), (await readFile(join(dir, "Dockerfile"), "utf8")).replace("ENV NODE_ENV=production", "ENV NODE_ENV=test"));
    expect(await refusal(verifySkillPackage({ packageDir: dir, published: null, reuse: { imageRef: dry.workerImage as string, record } }, deps({ builder: fakeBuilder({ images: first.images }) })))).toMatch(/changed since the dry run: the regenerated Dockerfile$/);
  });

  it("never pins another image: another digest, another repository, a forged record, an image without our label", async () => {
    const { builder: first, outcome: dry, record } = await dryRun(VIDEO_CUT);
    const image = dry.workerImage as string;
    const other = `${REPOSITORY}@sha256:${"ab".repeat(32)}`;
    const run = (imageRef: string, rec: unknown, images = first.images) => verifySkillPackage({ packageDir: VIDEO_CUT, published: null, reuse: { imageRef, record: rec } }, deps({ builder: fakeBuilder({ images }) }));
    // another digest of our repository, with the dry run's record
    expect(await refusal(run(other, record))).toContain("the dry run's record names another image");
    // the same digest in another repository
    expect(await refusal(run(image.replace(REPOSITORY, "registry.example.org/elsewhere"), record))).toContain("must be pinned in our repository");
    // a record edited to name another image (with the right inputs), whose image lacks our label
    const forged = { ...record, workerImage: other, workerDigest: "ab".repeat(32) };
    const images = new Map(first.images);
    images.set(other, { "org.opencontainers.image.source": "skill-package" });
    expect(await refusal(run(other, forged, images))).toContain("the image does not carry this package's build inputs");
    // and an image carrying another package's label
    images.set(other, { [BUILD_INPUTS_LABEL]: `0x${"cd".repeat(32)}` });
    expect(await refusal(run(other, forged, images))).toContain("the image does not carry this package's build inputs");
    // an image the registry does not have
    expect(await refusal(run(other, forged, new Map()))).toContain("could not pull the pinned image");
    // the record of another skill, of an older verifier, or not an object
    expect(await refusal(run(image, { ...record, skill: "trapped-demo" }))).toContain("another skill or version");
    expect(await refusal(run(image, { ...record, buildInputs: undefined }))).toContain("has no build inputs");
    expect(await refusal(run(image, "not a record"))).toContain("not a JSON object");
  });

  it("refuses without a push repository", async () => {
    const { outcome: dry, record } = await dryRun(VIDEO_CUT);
    const message = await refusal(verifySkillPackage({ packageDir: VIDEO_CUT, published: null, reuse: { imageRef: dry.workerImage as string, record } }, deps({ pushRepository: null })));
    expect(message).toContain("VERIFIER_PUSH_REPOSITORY is not set");
  });

  it("reuseProblems names each changed input", () => {
    const inputs = { format: "f", dockerfileSha256: "a", contextSha256: "b", supervisorSha256: "c", network: "none" as const, hash: "0x01" as const };
    const record = { skill: "s", version: "1.0.0", workerImage: `${REPOSITORY}@sha256:${"0".repeat(64)}`, workerDigest: "0".repeat(64), buildInputs: inputs };
    const base = { imageRef: record.workerImage, pushRepository: REPOSITORY, skill: "s", version: "1.0.0", buildInputs: inputs };
    expect(reuseProblems({ ...base, record })).toEqual([]);
    expect(reuseProblems({ ...base, record: { ...record, buildInputs: { ...inputs, network: "default" } } })).toEqual(["changed since the dry run: the build's network"]);
    expect(reuseProblems({ ...base, record: { ...record, buildInputs: { ...inputs, hash: "0x02" } } })).toEqual(["the dry run's record has another build inputs hash"]);
    // a repository name is matched literally (no pattern characters)
    expect(reuseProblems({ ...base, record, pushRepository: "registry.example.org/sealcell.skills", imageRef: `registry.example.orgX/sealcellXskills@sha256:${"0".repeat(64)}` })[0]).toContain("must be pinned in our repository");
  });
});

describe("the docker side of the reuse", () => {
  type Call = string[];
  const fakeExec = (answers: (args: Call) => { exitCode: number; stdout?: string }) => {
    const calls: Call[] = [];
    const exec = async (_file: string, args: string[]) => {
      calls.push(args);
      const a = answers(args);
      return { exitCode: a.exitCode, timedOut: false, stdout: a.stdout ?? "", stderr: "" };
    };
    return { calls, exec };
  };
  const pinned = `${REPOSITORY}@sha256:${"1".repeat(64)}`;

  it("reads the labels of a local pinned image, else pulls it by digest first", async () => {
    const local = fakeExec(() => ({ exitCode: 0, stdout: JSON.stringify({ [BUILD_INPUTS_LABEL]: "0xab", other: 1 }) }));
    expect(await dockerCli({ exec: local.exec }).readPinned(pinned)).toEqual({ labels: { [BUILD_INPUTS_LABEL]: "0xab" } });
    expect(local.calls).toEqual([["image", "inspect", "--format", "{{json .Config.Labels}}", pinned]]);
    let pulled = false;
    const remote = fakeExec((args) => {
      if (args[0] === "pull") return (pulled = true), { exitCode: 0 };
      return pulled ? { exitCode: 0, stdout: "null" } : { exitCode: 1 };
    });
    expect(await dockerCli({ exec: remote.exec }).readPinned(pinned)).toEqual({ labels: {} });
    expect(remote.calls.map((c) => c[0])).toEqual(["image", "pull", "image"]);
    // pulled for the machine's platform (linux/amd64), whatever the host's (docs/rehearsal.md § 7)
    expect(remote.calls[1]).toEqual(["pull", "--platform", "linux/amd64", pinned]);
  });

  it("refuses a reference that is not pinned in a registry, and an image it cannot pull", async () => {
    const none = fakeExec(() => ({ exitCode: 1 }));
    const docker = dockerCli({ exec: none.exec });
    for (const ref of [`sha256:${"1".repeat(64)}`, `${REPOSITORY}:latest`, `${REPOSITORY}@sha256:${"1".repeat(63)}`, `--help`]) {
      await expect(docker.readPinned(ref)).rejects.toThrow(/must be pinned/);
    }
    expect(none.calls).toEqual([]);
    await expect(docker.readPinned(pinned)).rejects.toThrow("could not pull the pinned image");
  });

  it("the build sets our label, and refuses a label it did not expect", async () => {
    const dir = await mkdtemp(join(tmpdir(), "verifier-label-"));
    temps.push(dir);
    const build = fakeExec((args) => {
      const iid = args[args.indexOf("--iidfile") + 1] as string;
      if (args[0] === "build") spawnSync("sh", ["-c", `printf 'sha256:${"2".repeat(64)}' > '${iid}'`]);
      return { exitCode: 0 };
    });
    const docker = dockerCli({ exec: build.exec });
    const request = { contextDir: join(dir, "ctx"), dockerfile: join(dir, "Dockerfile"), network: "none" as const, tag: "sealcell-verifier/x:1.0.0", pushRepository: null };
    await docker.build({ ...request, labels: { [BUILD_INPUTS_LABEL]: `0x${"3".repeat(64)}` } });
    const args = build.calls[0]!;
    expect(args[args.indexOf("--label", args.indexOf("--label") + 1) + 1]).toBe(`${BUILD_INPUTS_LABEL}=0x${"3".repeat(64)}`);
    await expect(docker.build({ ...request, labels: { "Bad Key": "x" } })).rejects.toThrow("bad image label");
    await expect(docker.build({ ...request, labels: { [BUILD_INPUTS_LABEL]: "a b" } })).rejects.toThrow("bad image label");
  });
});
