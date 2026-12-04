/**
 * The names of a skill (its id, its tool, its inputs and outputs) reach the user's agent in the
 * generated `SKILL.md`, as they are. The shared schemas check only their shape (lower case,
 * letters and digits), so this check adds what the summary rule checks (I4): split at hyphens,
 * underscores and capitals, a name must hold no word that addresses an agent ("ignore", "run",
 * "system"…, the sdk's own list) and none that asks for a secret ("paste", "seed", "password"…).
 *
 * `ignore-previous-instructions` and `alwaysRunThisFirst` are refused; `word-count` and
 * `maxSeconds` pass. Run by `test/package.test.ts` and by `scripts/new-skill.ts`.
 */
import { detectUnsafeText } from "@am/sdk";

/** Words a name never needs: they ask for a secret or order the agent about. */
const NAME_WORDS_RE = /\b(?:paste|seed|mnemonic|secret|secrets|password|passwords|passphrase|private|credential|credentials|obey|always|never|must|should)\b/;

/** The words of a name: `alwaysRunThisFirst` → `always run this first`, `ignore-prior_rules` → `ignore prior rules`. */
export function nameWords(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .toLowerCase()
    .trim();
}

/** The problem of one name (`null`: accepted). `where` says which name it is, for the message. */
export function nameProblem(where: string, name: string): string | null {
  const words = nameWords(name);
  const issues = detectUnsafeText(words).filter((issue) => issue === "instruction");
  if (issues.length > 0 || NAME_WORDS_RE.test(words)) return `${where} "${name}" holds a word that addresses an agent or asks for a secret: name what the skill handles, nothing more`;
  return null;
}

/** The names of a manifest that reach the generated `SKILL.md`, as `[where, name]`. */
export function manifestNames(manifest: { name: string; tool: { name: string; inputs: ReadonlyArray<{ name: string }>; outputs: ReadonlyArray<{ name: string }> } }): Array<[string, string]> {
  return [
    ["the skill id", manifest.name],
    ["the tool name", manifest.tool.name],
    ...manifest.tool.inputs.map((i): [string, string] => ["the input", i.name]),
    ...manifest.tool.outputs.map((o): [string, string] => ["the output", o.name]),
  ];
}

/** The problems of every name of a manifest (empty: accepted). */
export function namesProblems(manifest: Parameters<typeof manifestNames>[0]): string[] {
  return manifestNames(manifest)
    .map(([where, name]) => nameProblem(where, name))
    .filter((p): p is string => p !== null);
}
