/**
 * The operator CLIs speak in one line, and the compose checks read YAML quietly (the fresh-clone
 * check): a config with a TODO left is one line through `fail()`, never a stack trace; the skill
 * machine's checks read with the I14 reader, so an explicit tag is a refusal, never a YAMLWarning.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkDockerCompose } from "../src/composeCheck.ts";
import { checkSkillCompose, checkSkillComposeBinding } from "../src/skillComposeCheck.ts";

const cli = join(import.meta.dirname, "../src/cli/compose.ts");
const example = join(import.meta.dirname, "../config/inference.example.json");
const SKILL_COMPOSE = readFileSync(join(import.meta.dirname, "fixtures/skill-trapped-demo.docker-compose.yml"), "utf8");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "deploy-cli-"));
  dirs.push(d);
  return d;
}
function compose(config: string, out: string) {
  return spawnSync(process.execPath, [cli, "--role", "inference", "--config", config, "--out", out], { encoding: "utf8", timeout: 20_000 });
}

describe("compose.ts with a config that is not ready", () => {
  it("a TODO left (the example as is): one line, exit 1, nothing written", () => {
    const out = join(tempDir(), "out");
    const result = compose(example, out);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    // every field still to fill is named, the one the runbook used to leave out included (the RedPill hashes)
    expect(result.stderr).toBe(`${example} still has TODO values (image, enclaveRegistry, redpillAcceptedComposeHashes[0]): fill them first\n`);
    expect(() => readdirSync(out)).toThrow();
  });

  it("a missing file or a file that is not JSON: one line each, no stack trace", () => {
    const dir = tempDir();
    const missing = compose(join(dir, "inference.json"), join(dir, "out"));
    expect(missing.status).toBe(1);
    expect(missing.stderr).toBe(`${join(dir, "inference.json")} does not exist: copy the example next to it and fill it\n`);
    writeFileSync(join(dir, "broken.json"), "{ not json");
    const broken = compose(join(dir, "broken.json"), join(dir, "out"));
    expect(broken.status).toBe(1);
    expect(broken.stderr).toBe(`${join(dir, "broken.json")} is not valid JSON\n`);
    for (const r of [missing, broken]) expect(r.stderr).not.toMatch(/\n\s+at |Error:/);
  });
});

describe("the skill machine's compose checks read YAML quietly", () => {
  const tagged = SKILL_COMPOSE.replace(/^ {2}worker:$/m, "  worker: !reset");

  it("an explicit tag is refused by checkSkillCompose itself, with nothing printed", () => {
    expect(tagged).toContain("worker: !reset");
    const warn = vi.spyOn(process, "emitWarning");
    const stderr = vi.spyOn(process.stderr, "write");
    const consoleWarn = vi.spyOn(console, "warn");
    const check = checkSkillCompose(tagged);
    expect(check.ok).toBe(false);
    expect(check.errors).toContain("an explicit YAML tag (!reset) is not allowed (Docker gives !reset and !override their own meaning)");
    checkSkillComposeBinding(tagged, "skill:trapped-demo");
    checkDockerCompose(tagged, { role: "skill:trapped-demo" });
    expect(warn).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it("checkDockerCompose names the tag once (the I14 check and the skill check share the reader)", () => {
    const errors = checkDockerCompose(tagged, { role: "skill:trapped-demo" }).errors;
    expect(errors.filter((e) => e.startsWith("an explicit YAML tag (!reset)"))).toHaveLength(1);
    expect(checkSkillCompose(SKILL_COMPOSE)).toEqual({ ok: true, errors: [] });
  });
});
