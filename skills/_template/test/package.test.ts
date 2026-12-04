/**
 * This package passes the checks the verifier, `skill_add` and the skill machine run (offline,
 * Docker faked: test/checks.ts). Keep this file as it is in your skill: it must stay green.
 */
import { describe, expect, it } from "vitest";
import { checkSummary } from "@am/sdk";
import { PACKAGE_DIR, composeOfExample, dockerfileProblems, generatedSkillMd, loadGate, manifestNamesProblems, manifestProblems, readManifestBytes, sealedManifest, verifyOffline } from "./checks.ts";

const bytes = await readManifestBytes(PACKAGE_DIR);

describe("the manifest (spec S5 § 1)", () => {
  it("passes the shared validator, as a sealed skill with no network and only /in and /out", () => {
    expect(manifestProblems(bytes)).toEqual([]);
    const manifest = sealedManifest(bytes);
    expect(manifest.permissions.network).toBe("none");
    expect(manifest.permissions.files).toBe("in/out");
  });

  it("has a one-line summary with no link, no code and no instruction words (I4)", () => {
    expect(checkSummary(sealedManifest(bytes).summary)).toEqual([]);
  });

  it("has names (id, tool, inputs, outputs) with no instruction or secret words, split at hyphens and capitals (I4)", () => {
    expect(manifestNamesProblems(bytes)).toEqual([]);
  });

  it("has a split of 10,000 basis points and a price above 0 and at most 1 USDC", () => {
    const { split, price } = sealedManifest(bytes);
    expect(split.creator + split.operator + split.platform).toBe(10_000);
    expect(Number(price)).toBeGreaterThan(0);
    expect(Number(price)).toBeLessThanOrEqual(1);
  });
});

describe("the generated SKILL.md (spec S5 § 2, I4)", () => {
  it("is generated from the manifest; the summary is its only free text of the creator (the names are checked above)", () => {
    const manifest = sealedManifest(bytes);
    const { verified, flagged } = generatedSkillMd(bytes);
    expect(verified).toContain(`name: ${manifest.name}\n`);
    expect(verified).toContain(`> ${manifest.summary}\n`);
    expect(verified).toContain("it has no network access");
    expect(flagged).toContain("flagged");
    // Your tool, input and output names are never printed: the agent knows them as file_1, text_1…
    // and output_1… (kind and position), and skill_run maps them back to yours for the gate.
    const kinds = { files: 0, text: 0 };
    for (const input of manifest.tool.inputs) expect(verified).toContain(`- \`${input.type === "files" ? "file" : "text"}_${(kinds[input.type] += 1)}\`: `);
    manifest.tool.outputs.forEach((_, i) => expect(verified).toContain(`- \`output_${i + 1}\`: `));
    // Swapping the summary for another accepted one changes only those places: the rest is ours.
    const other = new TextEncoder().encode(new TextDecoder().decode(bytes).replace(JSON.stringify(manifest.summary), JSON.stringify("Another short summary.")));
    const swapped = generatedSkillMd(other).verified;
    expect(swapped.split(manifest.summary).length - 1).toBe(0);
    expect(verified.replaceAll(manifest.summary, "Another short summary.").replace(/keccak256 0x[0-9a-f]{64}/, "")).toBe(swapped.replace(/keccak256 0x[0-9a-f]{64}/, ""));
  });
});

describe("the machine glue (docs/contracts/skill-machine.md)", () => {
  it("the gate config agrees with the manifest: same skill and version, a file for every output", async () => {
    const gate = await loadGate(PACKAGE_DIR, bytes);
    const manifest = sealedManifest(bytes);
    expect(gate.skill).toBe(manifest.name);
    expect(Object.keys(gate.outputs).sort()).toEqual(manifest.tool.outputs.map((o) => o.name).sort());
    // the verifier gives a package without a plan of ours one mode, `run` (its ENTRYPOINT + CMD)
    expect(gate.driver).toBe("single");
    expect(gate.worker.mode).toBe("run");
  });

  it("the compose example, filled in, gives a skill machine that passes I3, I13 and I14", async () => {
    const manifest = sealedManifest(bytes);
    const { example, built } = await composeOfExample(PACKAGE_DIR, bytes);
    expect(example.manifest).toBe(`skills/${manifest.name}/manifest.json`);
    expect(built.check).toMatchObject({ ok: true, errors: [] });
    expect(built.role).toBe(`skill:${manifest.name}`);
    expect(built.dockerCompose).toMatch(/network_mode: none/);
  });
});

describe("the verification (spec S5 § 8), offline", () => {
  it("the Dockerfile follows the verifier's template rules", async () => {
    expect(await dockerfileProblems(PACKAGE_DIR)).toEqual([]);
  });

  it("is verified: nothing found, the worker runs on the verifier's test inputs and writes every output", async () => {
    const outcome = await verifyOffline(PACKAGE_DIR);
    expect(outcome.report.evidence).toEqual([]);
    expect(outcome.report.checks.template).toMatchObject({ ok: true, dockerfile: "package", network: "none", aptPackages: [], modes: { run: outcome.commands[0] } });
    expect(outcome.report.checks.run).toMatchObject({ ok: true, exitCode: 0, networkAttempts: 0 });
    expect(outcome.report.status).toBe("verified");
    const gate = await loadGate(PACKAGE_DIR, bytes);
    const written = outcome.report.checks.run.outputs.map((o) => o.name);
    for (const output of Object.values(gate.outputs)) expect(written).toContain(output.file);
  }, 60_000);
});
