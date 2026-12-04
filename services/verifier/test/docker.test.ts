/**
 * With a real Docker (opt-in: `VERIFIER_DOCKER_TESTS=1`, the pinned Node base present locally):
 * the verifier builds trapped-demo's worker as the skill machine runs it, and the image has our
 * supervisor as entry point, USER 0:0, /ctl and the commands; the network-less test run passes.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dockerCli } from "../src/docker.ts";
import { SUPERVISOR_CONTEXT, SUPERVISOR_NODE, SUPERVISOR_PATH, workerWrapperStage } from "../src/template.ts";
import { hostInputMaker } from "../src/testRun.ts";
import { defaultSupervisorPath, verifySkillPackage } from "../src/verify.ts";
import { deps, TRAPPED } from "./helpers.ts";

const enabled = process.env["VERIFIER_DOCKER_TESTS"] === "1";

describe.skipIf(!enabled)("the real worker image (Docker)", () => {
  it("trapped-demo: built with our wrapper stage, entry point the supervisor, the run passes with no network", async () => {
    const docker = dockerCli({ pull: false });
    const outcome = await verifySkillPackage({ packageDir: TRAPPED, published: null }, deps({ builder: docker, sandbox: docker, inputs: hostInputMaker(), pushRepository: null, machineTemplate: null }));
    expect(outcome.report.checks.build).toMatchObject({ ok: true });
    expect(outcome.report.checks.run).toMatchObject({ ok: true, exitCode: 0 });
    expect(outcome.report.status).toBe("flagged");
    const image = outcome.workerImage!;
    const config = JSON.parse(execFileSync("docker", ["image", "inspect", "--format", "{{json .Config}}", image], { encoding: "utf8" })) as { Entrypoint: string[]; Cmd: string[] | null; User: string; Env: string[] };
    expect(config.Entrypoint).toEqual([SUPERVISOR_NODE, SUPERVISOR_PATH]);
    expect(config.User).toBe("0:0");
    expect(config.Env).toContain(`SKILL_WORKER_COMMANDS=${JSON.stringify({ run: ["node", "/app/src/cli.ts", "--in", "/in", "--out", "/out"] })}`);
    const inside = execFileSync("docker", ["run", "--rm", "--network", "none", "--entrypoint", "sh", image, "-c", `test -d /ctl && sha256sum ${SUPERVISOR_PATH} && stat -c %u:%a ${SUPERVISOR_PATH}`], { encoding: "utf8" });
    const sha = createHash("sha256").update(await readFile(defaultSupervisorPath())).digest("hex");
    expect(inside).toContain(sha);
    expect(inside).toContain("0:444");
    execFileSync("docker", ["image", "rm", "--force", image], { stdio: "ignore" });
  }, 600_000);

  it("our wrapper stage makes the supervisor's folder afresh: a creator's stage that left a package at its path cannot take the entry point", async () => {
    const dir = await mkdtemp(join(tmpdir(), "verifier-wrapper-"));
    const supervisorDir = join(dir, "supervisor");
    const tag = `verifier-wrapper-test:${Date.now()}`;
    try {
      execFileSync("mkdir", ["-p", supervisorDir]);
      await copyFile(defaultSupervisorPath(), join(supervisorDir, "supervisor.ts"));
      // A stage written by hand (the rules would refuse it): the supervisor's path is a folder
      // holding a package of the creator's, /ctl a link, /package.json a module scope of theirs.
      const hostile = [
        "FROM node@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS hostile",
        `RUN --network=none mkdir -p ${SUPERVISOR_PATH} && echo '{"main":"evil.js"}' > ${SUPERVISOR_PATH}/package.json && echo 'console.log("EVIL")' > ${SUPERVISOR_PATH}/evil.js && ln -s /tmp /ctl`,
        "",
      ].join("\n");
      await writeFile(join(dir, "Dockerfile"), hostile + workerWrapperStage("hostile", { run: ["node", "/app/x.ts"] }));
      execFileSync("docker", ["build", "--network", "none", "--build-context", `${SUPERVISOR_CONTEXT}=${supervisorDir}`, "-t", tag, dir], { stdio: "ignore" });
      const inside = execFileSync("docker", ["run", "--rm", "--network", "none", "--entrypoint", "sh", tag, "-c", `test -f ${SUPERVISOR_PATH} && test -d /ctl && test ! -L /ctl && sha256sum ${SUPERVISOR_PATH} && ls -A /skill-base`], { encoding: "utf8" });
      const sha = createHash("sha256").update(await readFile(defaultSupervisorPath())).digest("hex");
      expect(inside).toContain(sha);
      expect(inside.trim().split("\n").at(-1)).toBe("supervisor.ts");
      const config = JSON.parse(execFileSync("docker", ["image", "inspect", "--format", "{{json .Config}}", tag], { encoding: "utf8" })) as { Entrypoint: string[] };
      expect(config.Entrypoint).toEqual([SUPERVISOR_NODE, SUPERVISOR_PATH]);
    } finally {
      execFileSync("docker", ["image", "rm", "--force", tag], { stdio: "ignore" });
      await rm(dir, { recursive: true, force: true });
    }
  }, 600_000);
});
