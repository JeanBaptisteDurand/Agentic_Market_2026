/**
 * With a real Docker (opt-in: `VERIFIER_DOCKER_TESTS=1`, the pinned Node base present locally):
 * the verifier builds trapped-demo's worker as the skill machine runs it, and the image has our
 * supervisor as entry point, USER 0:0, /ctl and the commands; the network-less test run passes.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { dockerCli } from "../src/docker.ts";
import { SUPERVISOR_NODE, SUPERVISOR_PATH } from "../src/template.ts";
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
});
