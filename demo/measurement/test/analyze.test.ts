import { describe, expect, it } from "vitest";
import { analyzeBodies, distinctChunks } from "../src/analyze.ts";
import { bodyTexts, normalizeLine } from "../src/decode.ts";
import { findRepo } from "../src/protocol.ts";
import { buildIndex, matchContent } from "../src/repoIndex.ts";

const ripgrep = findRepo("ripgrep");

const MAIN_RS = [
  "use std::process;",
  "",
  "fn main() {",
  "    let args = parse_args();",
  "    match run(args) {",
  "        Ok(code) => process::exit(code),",
  "        Err(err) => {",
  '            eprintln!("error: {err}");',
  "            process::exit(2)",
  "        }",
  "    }",
  "}",
  "",
].join("\n");
const LICENSE_HEADER = ["// Copyright the authors.", "// Licensed under the Unlicense.", "// See LICENSE for details."];
const files = [
  { path: "src/main.rs", text: MAIN_RS },
  { path: "src/a.rs", text: [...LICENSE_HEADER, "pub fn a() -> u32 { 1 }", ""].join("\n") },
  { path: "src/b.rs", text: [...LICENSE_HEADER, "pub fn b() -> u32 { 2 }", ""].join("\n") },
  { path: "Cargo.toml", text: '[package]\nname = "rg"\n' },
];

/** What Claude Code's Read tool returns: `cat -n` style, numbers and a tab. */
const catN = (text: string, from = 1) =>
  text
    .split("\n")
    .filter((_, i, all) => i < all.length - 1 || all[i] !== "")
    .map((l, i) => `${String(i + from).padStart(6)}\t${l}`)
    .join("\n");

/** An Anthropic Messages body with a tool result, serialized as the agent sends it (escaped JSON). */
const anthropicBody = (history: string[]) =>
  JSON.stringify({
    model: "m",
    system: [{ type: "text", text: "You are a coding agent." }],
    messages: history.map((text, i) =>
      i % 2 === 0
        ? { role: "user", content: [{ type: "tool_result", tool_use_id: `t${i}`, content: text }] }
        : { role: "assistant", content: [{ type: "thinking", thinking: "hmm", signature: "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=" }, { type: "tool_use", id: `t${i}`, name: "Read", input: { file_path: text } }] },
    ),
  });

describe("decoding the bodies", () => {
  it("collects every string of the JSON, unescaped, and parses JSON strings (tool arguments)", () => {
    const body = JSON.stringify({
      messages: [
        { role: "user", content: 'say "hi"\nthen go' },
        { role: "assistant", tool_calls: [{ function: { name: "write", arguments: JSON.stringify({ path: "a.ts", content: "x\ny" }) } }] },
      ],
    });
    const texts = bodyTexts(body);
    expect(texts).toContain('say "hi"\nthen go');
    expect(texts).toContain("x\ny");
    expect(texts).toContain("a.ts");
  });

  it("skips opaque values (thinking signatures, base64 images) and keeps a non-JSON body as text", () => {
    const body = JSON.stringify({ content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo" } }, { signature: "c2ln" }] });
    expect(bodyTexts(body)).not.toContain("iVBORw0KGgo");
    expect(bodyTexts(body)).not.toContain("c2ln");
    expect(bodyTexts("plain text body")).toEqual(["plain text body"]);
  });

  it("removes the line-number prefixes of the usual tools", () => {
    expect(normalizeLine("     12\t    let x = 1;")).toBe("let x = 1;");
    expect(normalizeLine("12→fn main() {")).toBe("fn main() {");
    expect(normalizeLine("  7 | use std;")).toBe("use std;");
    // OpenCode's read tool (1.18.35): `<n>: <line>`, an empty line is `<n>: `
    expect(normalizeLine("12: fn main() {")).toBe("fn main() {");
    expect(normalizeLine("3: ")).toBe("");
    expect(normalizeLine("http://x")).toBe("http://x");
    expect(normalizeLine("2026 is a year")).toBe("2026 is a year");
  });
});

describe("recognizing repository content", () => {
  const index = buildIndex(files);

  it("an excerpt with line numbers is recognized line by line; the repeated history counts once", async () => {
    const excerpt = catN(MAIN_RS.split("\n").slice(2, 9).join("\n"), 3); // lines 3..9 of main.rs
    const bodies = [anthropicBody([excerpt]), anthropicBody([excerpt, "src/main.rs"]), anthropicBody([excerpt, "src/main.rs", excerpt])];
    const analysis = await analyzeBodies({ bodies, repo: ripgrep, commit: "c".repeat(40), index, gitleaks: null });
    expect(analysis.requests).toBe(3);
    expect(analysis.bytesToProvider).toBe(bodies.reduce((s, b) => s + Buffer.byteLength(b), 0));
    expect(analysis.distinctRepoLines).toBe(7);
    expect(analysis.distinctRepoBytes).toBe(MAIN_RS.split("\n").slice(2, 9).reduce((s, l) => s + Buffer.byteLength(l) + 1, 0));
    expect(analysis.filesSent).toEqual(["src/main.rs"]);
    expect(analysis.secrets.counts).toEqual({ "real-secret": 0, "test-key": 0, "example-value": 0, "to-review": 0 });
  });

  it("whole files sent (OpenAI tool arguments) are recognized; short files as a whole", () => {
    const body = JSON.stringify({
      messages: [{ role: "assistant", tool_calls: [{ function: { name: "read", arguments: JSON.stringify({ content: `${MAIN_RS}\n[package]\nname = "rg"` }) } }] }],
    });
    const m = matchContent(index, distinctChunks([body]));
    expect(m.files).toEqual(["Cargo.toml", "src/main.rs"]);
    // main.rs has 12 lines: its last "}" lies only in the window "}\n}\n}", which has no substance
    // (conservative: undercounts); plus the 2 lines of Cargo.toml, matched as a whole short file.
    expect(m.distinctLines).toBe(11 + 2);
  });

  it("boilerplate found in several files counts only where a unique window already proves the file", () => {
    const headerOnly = matchContent(index, [LICENSE_HEADER.join("\n")]);
    expect(headerOnly).toEqual({ distinctLines: 0, distinctBytes: 0, files: [] });
    const withA = matchContent(index, [[...LICENSE_HEADER, "pub fn a() -> u32 { 1 }"].join("\n")]);
    expect(withA.files).toEqual(["src/a.rs"]);
    expect(withA.distinctLines).toBe(4);
  });

  it("a short file whose text also sits in a longer file is not credited when only the longer one left", () => {
    const reexport = "export * from './utils/strings';";
    const big = ["import { a } from './a';", "import { b } from './b';", reexport, "export const c = a + b;", "export function d(): number {", "  return c * 2;", "}"].join("\n");
    const gitignore = "node_modules\ndist";
    const tree = buildIndex([
      { path: "src/big.ts", text: `${big}\n` },
      { path: "src/utils/index.ts", text: `${reexport}\n` },
      { path: "packages/a/.gitignore", text: `${gitignore}\n` },
      { path: "packages/b/.gitignore", text: `${gitignore}\n` },
    ]);
    const m = matchContent(tree, [big]);
    expect(m.files).toEqual(["src/big.ts"]);
    expect(m.distinctLines).toBe(7);
    // the line alone (the agent's own text, or another file it read) proves nothing either
    expect(matchContent(tree, [`I will add ${reexport}`, reexport]).files).toEqual([]);
    // a short file that is unique in the repository is still matched as a whole
    const unique = buildIndex([{ path: "src/big.ts", text: big }, { path: "VERSION.txt", text: "release 14.1.0-measurement\n" }]);
    expect(matchContent(unique, ["release 14.1.0-measurement"]).files).toEqual(["VERSION.txt"]);
  });

  it("windows without substance prove nothing", () => {
    const small = buildIndex([{ path: "x.rs", text: "}\n}\n}\n}\n" }]);
    expect(matchContent(small, ["}\n}\n}"]).distinctLines).toBe(0);
  });
});
