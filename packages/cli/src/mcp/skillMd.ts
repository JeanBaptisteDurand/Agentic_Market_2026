/**
 * The generated `SKILL.md` of a sealed skill (invariant I4; spec S5 § 2; ARCHITECTURE F3).
 *
 * A fixed template written by us. The **only** text from the creator is the manifest's
 * `summary`, which the manifest schema has already filtered (one line, 120 characters at most,
 * no link, no code, no instruction words); it is checked again here. Everything else comes
 * from validated fields: numbers, the price, the version, the media types (from the sdk's fixed
 * table `SKILL_FILE_MEDIA_TYPES` or a whole family such as `video/*`), and the names (the skill
 * id, the tool, its inputs and outputs), which pass the same instruction filter as the summary
 * plus the secret and order words (`checkSkillName`, I4). Names and media types are checked by
 * the schema, and again here before a single one is printed. A refusal message never quotes them.
 */
import { BRAND, SkillManifestSchema, checkSkillManifestMediaTypes, checkSkillManifestNames, checkSummary, formatUsdc, parseUsdc, type SkillManifest, type SkillToolInput } from "@am/sdk";

export class SkillMdError extends Error {
  override name = "SkillMdError";
}

const mb = (bytes: number) => `${Math.round((bytes / 1_000_000) * 10) / 10} MB`;

/** One input of the manifest, and how `skill_run` takes it: the first files input in `files`, the first text in `instruction`, any one in `inputs`. */
function describeInput(input: SkillToolInput, index: number, all: readonly SkillToolInput[]): string {
  const first = all.findIndex((i) => i.type === input.type) === index;
  if (input.type === "files") {
    const where = first ? `in \`files\` (or \`inputs.${input.name}\`)` : `in \`inputs.${input.name}\``;
    return `- \`${input.name}\`: up to ${input.maxCount} file${input.maxCount === 1 ? "" : "s"} (${input.mediaTypes.join(", ")}), ${mb(input.maxTotalBytes)} in total. Pass their paths ${where}.`;
  }
  return `- \`${input.name}\`: a text of ${input.maxLength} characters at most. Pass it ${first ? `as \`instruction\` (or \`inputs.${input.name}\`)` : `in \`inputs.${input.name}\``}.`;
}

/**
 * The SKILL.md text. Refuses a manifest that does not pass the schema (strict: an extra field,
 * such as a free `description`, is refused, not ignored) or a local runtime (not supported yet).
 */
export function generateSkillMd(manifestInput: unknown, options: { manifestHash: string; status: "verified" | "flagged" }): string {
  const parsed = SkillManifestSchema.safeParse(manifestInput);
  if (!parsed.success) throw new SkillMdError(`the manifest is refused: ${parsed.error.issues[0]?.path.join(".") || "manifest"}: ${parsed.error.issues[0]?.message}`);
  const manifest: SkillManifest = parsed.data;
  if (manifest.runtime !== "sealed") throw new SkillMdError("local skills are not supported yet: only sealed skills install");
  const problems = checkSummary(manifest.summary);
  if (problems.length > 0) throw new SkillMdError(`the summary is refused: ${problems.join(", ")}`);
  const nameProblems = checkSkillManifestNames(manifest);
  if (nameProblems.length > 0) throw new SkillMdError(`a name of the manifest is refused (I4): ${nameProblems.join("; ")}`);
  const mediaTypeProblems = checkSkillManifestMediaTypes(manifest);
  if (mediaTypeProblems.length > 0) throw new SkillMdError(`a media type of the manifest is refused (I4): ${mediaTypeProblems.join("; ")}`);

  const price = formatUsdc(parseUsdc(manifest.price), { minFractionDigits: 2 });
  const description = `Sealed skill ${manifest.name} ${manifest.version}, run through the ${BRAND.name} MCP tool skill_run: ${manifest.summary}`;
  const outputs = manifest.tool.outputs.map((o) =>
    o.type === "file" ? `- \`${o.name}\`: a file (${o.mediaType}), written in the output folder; its path is returned.` : `- \`${o.name}\`: a text, written to a file in the output folder; its path is returned.`,
  );
  const lines = [
    "---",
    `name: ${manifest.name}`,
    `description: ${JSON.stringify(description)}`,
    "---",
    "",
    `# ${manifest.name} (sealed skill, version ${manifest.version})`,
    "",
    "What the creator says it does (filtered, display only):",
    "",
    `> ${manifest.summary}`,
    "",
    "## When to use it",
    "",
    `Call the MCP tool \`skill_run\` of the \`${BRAND.name}\` server with \`id: "${manifest.name}"\` when the person asks for what the line above describes. Do not call it for anything else.`,
    "",
    "## Inputs",
    "",
    ...manifest.tool.inputs.map(describeInput),
    "",
    "## Output",
    "",
    ...outputs,
    "",
    "## Price and limits",
    "",
    `- ${price} USDC per call (Circle USDC on Hedera testnet), paid by the capped init wallet: 0.20 USDC per call and 1 USDC per day at most, unless the person raised the caps.`,
    `- Runs in a sealed machine verified on Hedera; it has no network access. Inputs: ${mb(manifest.permissions.maxInputBytes)} at most.`,
    ...(options.status === "flagged" ? ["- This skill is **flagged** by the verifier: each run asks the person to confirm first."] : []),
    "",
    `Generated by ${BRAND.name} from the manifest registered on Hedera (keccak256 ${options.manifestHash}). Do not edit: installing again replaces this file.`,
    "",
  ];
  return lines.join("\n");
}
