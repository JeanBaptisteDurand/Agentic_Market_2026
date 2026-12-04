/**
 * A `.dockerignore` matcher, enough to know which files a `docker build` can see (the rule
 * analysis looks at those files only: a file the build cannot see cannot be in the image).
 *
 * Rules (Docker's): one pattern per line, `#` comments, `!` re-includes, the last matching
 * line wins; `*` matches within a path segment, `**` any number of segments, `?` one
 * character; a pattern that matches a folder matches everything inside it. Leading `/` and
 * `./` are ignored. When in doubt the matcher keeps the file (it is analysed rather than missed).
 */

type Rule = { negate: boolean; re: RegExp };

function escapeRegExp(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        // `**/` matches zero or more folders; a trailing `**` matches everything.
        if (glob[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (c === "?") {
      out += "[^/]";
    } else {
      out += escapeRegExp(c);
    }
  }
  // A folder pattern also matches what is inside it.
  return new RegExp(`^${out}(?:/.*)?$`);
}

export function parseDockerignore(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    let negate = false;
    if (line.startsWith("!")) {
      negate = true;
      line = line.slice(1).trim();
    }
    line = line.replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "");
    if (line === "" || line === ".") continue;
    rules.push({ negate, re: globToRegExp(line) });
  }
  return rules;
}

/** True when the file (posix path relative to the context) is excluded from the build context. */
export function isIgnored(rules: readonly Rule[], path: string): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.re.test(path)) ignored = !rule.negate;
  }
  return ignored;
}
