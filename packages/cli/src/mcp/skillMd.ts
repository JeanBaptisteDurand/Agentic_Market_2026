/**
 * The generated `SKILL.md` of a sealed skill (invariant I4; spec S5 § 2; ARCHITECTURE F3).
 *
 * A fixed template written by us. The **only** text from the creator is the manifest's
 * `summary`, which the manifest schema has already filtered (one line, 120 characters at most,
 * no link, no code, no instruction words); it is checked again here. The skill id is printed
 * too: the person chose to install it, and it passes the same name filter (`checkSkillName`).
 *
 * **No other name of the creator is printed** (I4 by construction): the tool is always reached
 * through `skill_run` with the skill id, the inputs are `file_1`, `text_1`… and the outputs
 * `output_1`… (`neutralNames`: kind and position only); `skill_run` maps them back to the
 * manifest's names. Everything else comes from validated fields: numbers, the price, the version
 * and the media types (the sdk's fixed table `SKILL_FILE_MEDIA_TYPES` or a whole family such as
 * `video/*`). The names and media types are still checked by the schema and again here (defense
 * in depth: `checkSkillName`, `checkSkillManifestMediaTypes`). A refusal message never quotes
 * them. The exact template is in `docs/contracts/README.md` ("The generated SKILL.md").
 */
import { BRAND, SkillManifestSchema, checkSkillManifestMediaTypes, checkSkillManifestNames, checkSummary, formatUsdc, parseUsdc, type SkillManifest } from "@am/sdk";
import { NeutralNamesError, extensionOf, neutralNames, type NeutralInput, type NeutralOutput } from "./neutralNames.ts";

export class SkillMdError extends Error {
  override name = "SkillMdError";
}

/** A size for the agent: `31.5 MB`, `16 kB`, `512 bytes`. */
const size = (bytes: number): string => {
  if (bytes >= 1_000_000) return `${Math.round((bytes / 1_000_000) * 10) / 10} MB`;
  if (bytes >= 1_000) return `${Math.round((bytes / 1_000) * 10) / 10} kB`;
  return `${bytes} bytes`;
};

/** One input, under its neutral name, and how `skill_run` takes it. */
function describeInput(input: NeutralInput): string {
  const spec = input.spec;
  if (spec.type === "files") {
    const count = spec.maxCount === 1 ? "1 file" : `up to ${spec.maxCount} files`;
    const where = input.first ? `Pass ${spec.maxCount === 1 ? "its path" : "their paths"} in \`files\` (or \`inputs.${input.neutral}\`); required.` : `Pass ${spec.maxCount === 1 ? "its path" : "their paths"} in \`inputs.${input.neutral}\`; optional.`;
    return `- \`${input.neutral}\`: ${count} (${spec.mediaTypes.join(", ")}), ${size(spec.maxTotalBytes)} in total. ${where}`;
  }
  const where = input.first ? `Pass it as \`instruction\` (or \`inputs.${input.neutral}\`); sent empty when not given.` : `Pass it in \`inputs.${input.neutral}\`; optional.`;
  return `- \`${input.neutral}\`: a text of ${spec.maxLength} characters at most. ${where}`;
}

/** One output, under its neutral name, and the local file it becomes. */
function describeOutput(skillId: string, output: NeutralOutput): string {
  const spec = output.spec;
  if (spec.type === "text") return `- \`${output.neutral}\`: a text, written to \`${skillId}-${output.neutral}.txt\` in the output folder; its path is returned.`;
  const ext = extensionOf(spec.mediaType);
  const file = ext === null ? `\`${skillId}-${output.neutral}\` with the extension of its media type` : `\`${skillId}-${output.neutral}${ext}\``;
  return `- \`${output.neutral}\`: a file (${spec.mediaType}), written to ${file} in the output folder; its path is returned.`;
}

/**
 * A schema refusal the agent may read (I4 covers error messages too): the issue's path (fixed
 * schema keys and array indexes; the manifest schema has no record, so no key of the creator) and,
 * for our own checks (`custom` issues: the name, summary and media type filters, the split, the
 * price), their fixed phrase. Zod's built-in messages are never passed on: some quote the input
 * (`Unrecognized key: "<a key of the creator>"`).
 */
function schemaProblem(issue: { code: string; path: readonly PropertyKey[]; message: string } | undefined): string {
  const path = issue?.path.map(String).join(".") || "manifest";
  return issue?.code === "custom" ? `${path}: ${issue.message}` : `${path} does not fit the manifest schema`;
}

/**
 * The SKILL.md text. Refuses a manifest that does not pass the schema (strict: an extra field,
 * such as a free `description`, is refused, not ignored), a manifest whose names collide, or a
 * local runtime (not supported yet).
 */
export function generateSkillMd(manifestInput: unknown, options: { manifestHash: string; status: "verified" | "flagged" }): string {
  const parsed = SkillManifestSchema.safeParse(manifestInput);
  if (!parsed.success) throw new SkillMdError(`the manifest is refused: ${schemaProblem(parsed.error.issues[0])}`);
  const manifest: SkillManifest = parsed.data;
  if (manifest.runtime !== "sealed") throw new SkillMdError("local skills are not supported yet: only sealed skills install");
  const problems = checkSummary(manifest.summary);
  if (problems.length > 0) throw new SkillMdError(`the summary is refused: ${problems.join(", ")}`);
  const nameProblems = checkSkillManifestNames(manifest);
  if (nameProblems.length > 0) throw new SkillMdError(`a name of the manifest is refused (I4): ${nameProblems.join("; ")}`);
  const mediaTypeProblems = checkSkillManifestMediaTypes(manifest);
  if (mediaTypeProblems.length > 0) throw new SkillMdError(`a media type of the manifest is refused (I4): ${mediaTypeProblems.join("; ")}`);
  let names;
  try {
    names = neutralNames(manifest.tool);
  } catch (error) {
    if (error instanceof NeutralNamesError) throw new SkillMdError(`the manifest is refused: ${error.message}`);
    throw error;
  }

  const id = manifest.name;
  const price = formatUsdc(parseUsdc(manifest.price), { minFractionDigits: 2 });
  const description = `Sealed skill ${id} ${manifest.version}, run through the ${BRAND.name} MCP tool skill_run: ${manifest.summary}`;
  const lines = [
    "---",
    `name: ${id}`,
    `description: ${JSON.stringify(description)}`,
    "---",
    "",
    `# ${id} (sealed skill, version ${manifest.version})`,
    "",
    "What the creator says it does (filtered, display only):",
    "",
    `> ${manifest.summary}`,
    "",
    "## When to use it",
    "",
    `Call the MCP tool \`skill_run\` of the \`${BRAND.name}\` server with \`id: "${id}"\` when the person asks for what the line above describes. Do not call it for anything else.`,
    "",
    "## Inputs",
    "",
    `The names below are given by ${BRAND.name} from each input's kind and position.`,
    "",
    ...names.inputs.map(describeInput),
    "",
    "## Outputs",
    "",
    ...names.outputs.map((o) => describeOutput(id, o)),
    "",
    "## Price and limits",
    "",
    `- ${price} USDC per call (Circle USDC on Hedera testnet), paid by the capped init wallet: 0.20 USDC per call and 1 USDC per day at most, unless the person raised the caps.`,
    `- Runs in a sealed machine verified on Hedera; it has no network access. Inputs: ${size(manifest.permissions.maxInputBytes)} at most.`,
    ...(options.status === "flagged" ? ["- This skill is **flagged** by the verifier: each run asks the person to confirm first."] : []),
    "",
    `Generated by ${BRAND.name} from the manifest registered on Hedera (keccak256 ${options.manifestHash}). Do not edit: installing again replaces this file.`,
    "",
  ];
  return lines.join("\n");
}
