/**
 * The names of a skill (its id, its tool, its inputs and outputs) reach the user's agent in the
 * generated `SKILL.md`, as they are. The check is the sdk's (`checkSkillName`, I4), the one the
 * shared manifest schema itself runs, so every reader (the CLI's `skill_add`, the verifier, the
 * publish script) refuses the same names. This file only words its result for the creator: it
 * quotes the name, which the sdk's messages never do.
 *
 * `ignore-previous-instructions` and `alwaysRunThisFirst` are refused; `word-count` and
 * `maxSeconds` pass. Run by `test/package.test.ts` and by `scripts/new-skill.ts`.
 */
import { checkSkillName, skillManifestNames, skillNameWords, type SkillManifestNames, type SkillNameKind } from "@am/sdk";

/** The words of a name: `alwaysRunThisFirst` → `always run this first`, `ignore-prior_rules` → `ignore prior rules`. */
export function nameWords(name: string): string {
  return skillNameWords(name).join(" ");
}

const WHERE: Readonly<Record<SkillNameKind, string>> = { skill: "the skill id", tool: "the tool name", input: "the input", output: "the output" };
const KIND_OF_WHERE = new Map<string, SkillNameKind>(Object.entries(WHERE).map(([kind, where]) => [where, kind as SkillNameKind]));

/** The problem of one name (`null`: accepted). `where` says which name it is (`"the skill id"`, `"the input"`…). */
export function nameProblem(where: string, name: string, kind: SkillNameKind = KIND_OF_WHERE.get(where) ?? "tool"): string | null {
  const problems = checkSkillName(name, kind);
  return problems.length === 0 ? null : `${where} "${name}" ${problems.join(", and ")}`;
}

/** The names of a manifest that reach the generated `SKILL.md`, as `[where, name]`. */
export function manifestNames(manifest: SkillManifestNames): Array<[string, string]> {
  return skillManifestNames(manifest).map(({ kind, name }): [string, string] => [WHERE[kind], name]);
}

/** The problems of every name of a manifest (empty: accepted). Works on a raw manifest, before the schema. */
export function namesProblems(manifest: SkillManifestNames): string[] {
  return skillManifestNames(manifest)
    .map(({ kind, name }) => nameProblem(WHERE[kind], name, kind))
    .filter((p): p is string => p !== null);
}
