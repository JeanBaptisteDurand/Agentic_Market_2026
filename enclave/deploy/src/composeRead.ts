/**
 * The one reader of a compose's YAML, shared by the I14 checks (`composeCheck.ts`) and the skill
 * machine's own (`skillComposeCheck.ts`): a YAML document read without printing anything (no
 * `YAMLWarning` on stderr: warnings become refusals), and the same refusals everywhere.
 */
import { isMap, isScalar, parseDocument, visit } from "yaml";

/** The one interpolation a compose may hold: a whole `${NAME}` value of an `environment` mapping (a secret, `allowed_envs`). */
export const SECRET_REFERENCE = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;

const isMapping = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Docker Compose's interpolation, read the way Docker reads it (red team goal 7): Compose replaces
 * `$NAME` as well as `${NAME}` (and `${NAME:-x}`, `$$`…) in every value, from the machine's
 * encrypted environment, and an `environment` entry without a value (`KEY:`, or `- KEY` in a list)
 * takes its value from that environment too. So a `$` anywhere is refused, but in one form: the
 * whole value of an `environment` mapping entry is `${NAME}` (what our builders write for a secret).
 */
export function interpolationProblems(doc: unknown): string[] {
  const errors: string[] = [];
  const walk = (value: unknown, path: string): void => {
    if (typeof value === "string") {
      if (value.includes("$")) errors.push(`${path}: a $ is not allowed (Docker Compose replaces $NAME and \${NAME} with the machine's environment)`);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, `${path}[${i}]`));
      return;
    }
    if (!isMapping(value)) return;
    for (const [key, v] of Object.entries(value)) {
      if (key.includes("$")) errors.push(`${path}: a $ in a key is not allowed`);
      walk(v, path === "" ? key : `${path}.${key}`);
    }
  };
  const services = isMapping(doc) && isMapping(doc["services"]) ? doc["services"] : {};
  for (const [key, value] of Object.entries(isMapping(doc) ? doc : {})) {
    if (key !== "services") walk({ [key]: value }, "");
  }
  for (const [name, service] of Object.entries(services)) {
    if (name.includes("$")) errors.push(`services: a $ in a service name is not allowed`);
    if (!isMapping(service)) continue;
    for (const [key, value] of Object.entries(service)) {
      const path = `service ${name}: ${key}`;
      if (key !== "environment") {
        walk({ [key]: value }, `service ${name}`);
        continue;
      }
      if (!isMapping(value)) {
        errors.push(`${path} must be a mapping of values (the list form passes values from the machine's environment)`);
        continue;
      }
      for (const [envName, envValue] of Object.entries(value)) {
        if (envName.includes("$")) errors.push(`${path}: a $ in a name is not allowed`);
        if (envValue === null || envValue === undefined) {
          errors.push(`${path} ${envName} has no value (Docker would take it from the machine's environment)`);
          continue;
        }
        if (!(typeof envValue === "string" && SECRET_REFERENCE.test(envValue))) walk(envValue, `${path} ${envName}`);
      }
    }
  }
  return errors;
}

/**
 * Reads the compose text the way Docker Compose would, or says why it cannot be trusted to (H1,
 * review): a parse error ends the check; an explicit tag (`!reset`, `!override`, `!!str`…), a
 * directive (`%YAML 1.1` changes how scalars read), a parser warning or a `<<` merge key anywhere
 * is an error, since Docker and our parser would see different files. So is a `$` anywhere but a
 * whole `${NAME}` environment value (`interpolationProblems`: Docker interpolates `$NAME` too).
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
  let twice = false;
  visit(parsed, {
    Node(_key, node) {
      if (typeof node.tag === "string") tags.add(node.tag);
      // keys compared by their text, as Docker's parser does: `1` and "1" are the same key there,
      // two different keys here (the JS object kept only the last one, red team goal 7)
      if (isMap(node)) {
        const seen = new Set<string>();
        for (const pair of node.items) {
          if (!isScalar(pair.key)) continue;
          const text = String(pair.key.source ?? pair.key.value);
          if (seen.has(text)) twice = true;
          seen.add(text);
        }
      }
    },
    Pair(_key, pair) {
      if (isScalar(pair.key) && pair.key.value === "<<") merge = true;
    },
  });
  for (const tag of tags) errors.push(`an explicit YAML tag (${tag}) is not allowed (Docker gives !reset and !override their own meaning)`);
  if (twice) errors.push("a key is written twice in one mapping (Docker reads 1 and \"1\" as the same key)");
  if (merge) errors.push("a YAML merge key (<<) is not allowed at any depth (Docker merges it, our parser does not)");
  let doc: unknown;
  try {
    doc = parsed.toJS();
  } catch {
    return null;
  }
  errors.push(...interpolationProblems(doc));
  return { doc, errors };
}
