/**
 * The one reader of a compose's YAML, shared by the I14 checks (`composeCheck.ts`) and the skill
 * machine's own (`skillComposeCheck.ts`): a YAML document read without printing anything (no
 * `YAMLWarning` on stderr: warnings become refusals), and the same refusals everywhere.
 */
import { isScalar, parseDocument, visit } from "yaml";

/**
 * Reads the compose text the way Docker Compose would, or says why it cannot be trusted to (H1,
 * review): a parse error ends the check; an explicit tag (`!reset`, `!override`, `!!str`…), a
 * directive (`%YAML 1.1` changes how scalars read), a parser warning or a `<<` merge key anywhere
 * is an error, since Docker and our parser would see different files.
 */
export function readCompose(text: string): { doc: unknown; errors: string[] } | null {
  const parsed = parseDocument(text);
  if (parsed.errors.length > 0) return null;
  const errors: string[] = [];
  if (parsed.directives?.yaml.explicit === true) errors.push("a %YAML directive is not allowed (the file must read as YAML 1.2)");
  if (Object.keys(parsed.directives?.tags ?? {}).some((handle) => handle !== "!!")) errors.push("a %TAG directive is not allowed");
  for (const w of parsed.warnings) errors.push(`YAML warning: ${w.code} (Docker may read this file differently)`);
  const tags = new Set<string>();
  let merge = false;
  visit(parsed, {
    Node(_key, node) {
      if (typeof node.tag === "string") tags.add(node.tag);
    },
    Pair(_key, pair) {
      if (isScalar(pair.key) && pair.key.value === "<<") merge = true;
    },
  });
  for (const tag of tags) errors.push(`an explicit YAML tag (${tag}) is not allowed (Docker gives !reset and !override their own meaning)`);
  if (merge) errors.push("a YAML merge key (<<) is not allowed at any depth (Docker merges it, our parser does not)");
  try {
    return { doc: parsed.toJS(), errors };
  } catch {
    return null;
  }
}
