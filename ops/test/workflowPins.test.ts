// Red team goal 8, the CI part (docs/security-review.md): every action a workflow runs is named by a
// full commit SHA, which cannot move under us as a tag can, with the tag it was read from kept in a
// trailing comment (`# v4 (v4.4.0)`). The SHAs were read from each action's repository (the tag's
// ref, annotated tags dereferenced to their commit), never written by hand.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WORKFLOWS = join(import.meta.dirname, "..", "..", ".github", "workflows");
const files = readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f));
const PINNED = /^\s*(?:-\s+)?uses:\s+([\w.-]+\/[\w./-]+)@([0-9a-f]{40})\s+#\s+(v\d+(?:\.\d+)*)(?:\s+\((v\d+\.\d+\.\d+)\))?\s*$/;

/** Every `uses:` line of a workflow, with its line number. */
function usesLines(file: string): Array<{ line: number; text: string }> {
  return readFileSync(join(WORKFLOWS, file), "utf8")
    .split("\n")
    .map((text, i) => ({ line: i + 1, text }))
    .filter(({ text }) => /^\s*(?:-\s+)?uses:/.test(text));
}

describe("the workflows' actions", () => {
  it("are found (the check reads something)", () => {
    expect(files.length).toBeGreaterThanOrEqual(3);
    expect(files.flatMap(usesLines).length).toBeGreaterThanOrEqual(10);
  });

  it.each(files)("%s: each `uses:` is pinned to a full commit SHA, its tag in a trailing comment", (file) => {
    const loose = usesLines(file).filter(({ text }) => !PINNED.test(text));
    expect(loose.map(({ line, text }) => `${file}:${line}: ${text.trim()}`)).toEqual([]);
  });

  it("one action at one tag is pinned to one SHA everywhere", () => {
    const seen = new Map<string, Set<string>>();
    for (const file of files) {
      for (const { text } of usesLines(file)) {
        const m = PINNED.exec(text);
        if (!m) continue;
        const key = `${m[1]}#${m[3]}`;
        seen.set(key, (seen.get(key) ?? new Set()).add(m[2]!));
      }
    }
    expect([...seen].filter(([, shas]) => shas.size > 1)).toEqual([]);
  });

  it("the pattern refuses a tag, a short SHA and a SHA without its tag", () => {
    expect(PINNED.test("      - uses: actions/checkout@v4")).toBe(false);
    expect(PINNED.test("      - uses: actions/checkout@11d5960 # v4")).toBe(false);
    expect(PINNED.test("      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262")).toBe(false);
    expect(PINNED.test("      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4 (v4.4.0)")).toBe(true);
  });
});
