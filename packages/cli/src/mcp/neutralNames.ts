/**
 * Neutral names for a skill's inputs and outputs (invariant I4 by construction; spec S5 § 2).
 *
 * The names a creator gives to a tool, its inputs and its outputs never reach the local agent:
 * the generated `SKILL.md` and `skill_run` use names of ours, made from the kind and the position
 * only. Inputs: `file_1`, `file_2`… for files inputs and `text_1`, `text_2`… for text inputs, each
 * counted in the manifest's order within its kind. Outputs: `output_1`, `output_2`… in the
 * manifest's order. The tool is always called through `skill_run` with the skill id.
 *
 * `skill_run` maps the neutral names back to the manifest's names (from the installed manifest,
 * whose keccak256 was checked against `SkillRegistry`, I5) before sealing the call, and maps the
 * machine's outputs back to neutral names. A manifest whose names collide is refused here, so the
 * mapping is one to one; a refusal never quotes a name.
 */
import { SKILL_FILE_MEDIA_TYPES, type SkillToolInput, type SkillToolOutput } from "@am/sdk";

export class NeutralNamesError extends Error {
  override name = "NeutralNamesError";
}

export type NeutralInput = {
  /** Our name: `file_<n>` or `text_<n>`. */
  neutral: string;
  /** The manifest's name, sent to the gate only (never shown to the agent). */
  real: string;
  /** The first input of its kind: `files` / `instruction` of `skill_run` fill it. */
  first: boolean;
  spec: SkillToolInput;
};

export type NeutralOutput = {
  /** Our name: `output_<n>`. */
  neutral: string;
  /** The manifest's name, as the gate returns it (never shown to the agent). */
  real: string;
  spec: SkillToolOutput;
};

export type NeutralNames = {
  inputs: readonly NeutralInput[];
  outputs: readonly NeutralOutput[];
  /** Neutral input name → input (the agent's keys). */
  inputByNeutral: ReadonlyMap<string, NeutralInput>;
  /** Manifest output name → output (the gate's keys). */
  outputByReal: ReadonlyMap<string, NeutralOutput>;
};

/** The neutral name of an input kind: `files` inputs are `file_<n>`, text inputs `text_<n>`. */
const INPUT_PREFIX: Readonly<Record<SkillToolInput["type"], string>> = { files: "file", text: "text" };

/** The shape of every neutral name (what an agent may pass in `inputs`). */
export const NEUTRAL_INPUT_NAME = /^(?:file|text)_[1-9]$/;

/**
 * The neutral names of a manifest's tool. Throws `NeutralNamesError` when two inputs or two
 * outputs share a name (the mapping must be one to one); the message never quotes a name.
 */
export function neutralNames(tool: { inputs: readonly SkillToolInput[]; outputs: readonly SkillToolOutput[] }): NeutralNames {
  const counts: Record<SkillToolInput["type"], number> = { files: 0, text: 0 };
  const inputs = tool.inputs.map((spec): NeutralInput => {
    counts[spec.type] += 1;
    return { neutral: `${INPUT_PREFIX[spec.type]}_${counts[spec.type]}`, real: spec.name, first: counts[spec.type] === 1, spec };
  });
  const outputs = tool.outputs.map((spec, i): NeutralOutput => ({ neutral: `output_${i + 1}`, real: spec.name, spec }));
  const outputByReal = new Map(outputs.map((o) => [o.real, o]));
  if (new Set(inputs.map((i) => i.real)).size !== inputs.length) throw new NeutralNamesError("two inputs of the manifest share a name");
  if (outputByReal.size !== outputs.length) throw new NeutralNamesError("two outputs of the manifest share a name");
  return { inputs, outputs, inputByNeutral: new Map(inputs.map((i) => [i.neutral, i])), outputByReal };
}

/** Media type → file extension, from the sdk's fixed table (`image/jpeg` → `.jpeg`, the last one listed). */
const EXTENSIONS: ReadonlyMap<string, string> = new Map(Object.entries(SKILL_FILE_MEDIA_TYPES).map(([ext, type]) => [type, ext]));

/** The extension of a media type of the table, or null (a family such as `video/*`, or unknown). */
export const extensionOf = (mediaType: string): string | null => EXTENSIONS.get(mediaType) ?? null;

/** True when `type` is `allowed` itself or in its family (`video/mp4` in `video/*`). */
export const mediaTypeAllowed = (type: string, allowed: readonly string[]): boolean =>
  allowed.some((a) => a === type || (a.endsWith("/*") && type.startsWith(a.slice(0, -1))));

/**
 * The local file name of an output: `<skill id>-output_<n><ext>`. The id is the one the person
 * installed (filtered, I4); the rest is ours. A text output is `.txt`. A file output takes the
 * extension of the media type the machine returned when the manifest allows it and the table
 * knows it, else the manifest's own media type's, else `.bin`.
 */
export function outputFileName(skillId: string, output: NeutralOutput, returnedMediaType: string | null): string {
  const spec = output.spec;
  let ext = ".txt";
  if (spec.type === "file") {
    const returned = returnedMediaType !== null && mediaTypeAllowed(returnedMediaType, [spec.mediaType]) ? extensionOf(returnedMediaType) : null;
    ext = returned ?? extensionOf(spec.mediaType) ?? ".bin";
  }
  return `${skillId}-${output.neutral}${ext}`;
}
