/**
 * The report: the input formats that carry relative paths (standard JSON input, `// File:`
 * bundles), dependencies and tests, the limits, the request's focus, the order and the counts,
 * determinism, and a run on this repository's own contracts.
 */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { audit, focusWords, MAX_FINDINGS, MAX_SOURCES, NOTICE } from "../src/audit.ts";
import { CHECKS, SEVERITIES } from "../src/checks.ts";
import { cleanPath, collectSources, notCheckedReason } from "../src/sources.ts";

const PRAGMA = "pragma solidity 0.8.28;\n";
const OPEN_SETTER = (name: string) => `${PRAGMA}contract ${name} {\n  address public owner;\n  function setOwner(address next) external { owner = next; }\n}\n`;

/** A standard JSON input with these sources. */
const standardJson = (sources: Record<string, string>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ language: "Solidity", sources: Object.fromEntries(Object.entries(sources).map(([path, content]) => [path, { content }])), settings: { optimizer: { enabled: true } }, ...extra });

const OWNABLE = `${PRAGMA}abstract contract Ownable {
  address private _owner;
  modifier onlyOwner() { _checkOwner(); _; }
  function _checkOwner() internal view { require(msg.sender == _owner, "not owner"); }
}`;

describe("relative paths travel inside the files", () => {
  it("a standard JSON input: each source under its path, dependencies and tests read for their names only", () => {
    const json = standardJson({
      "src/Vault.sol": `${PRAGMA}import "@openzeppelin/contracts/access/Ownable.sol";\ncontract Vault is Ownable {\n  address public treasury;\n  function setTreasury(address t) external onlyOwner { treasury = t; }\n  function open(address t) external { treasury = t; }\n}`,
      "@openzeppelin/contracts/access/Ownable.sol": OWNABLE,
      "lib/forge-std/src/Test.sol": `${PRAGMA}contract Test { function f() external { selfdestruct(payable(msg.sender)); } }`,
      "test/Vault.t.sol": `${PRAGMA}contract VaultTest { function testX() external { selfdestruct(payable(msg.sender)); } }`,
    });
    const report = audit([{ name: "files-1.txt", text: json }]);
    expect(report.files.read).toEqual([{ path: "src/Vault.sol", from: "files-1.txt", lines: 7, contracts: ["Vault"], pragma: "0.8.28" }]);
    expect(report.files.skipped.map((s) => [s.path, s.reason])).toEqual([
      ["@openzeppelin/contracts/access/Ownable.sol", "a dependency (name it in the request to check it)"],
      ["lib/forge-std/src/Test.sol", "a dependency (name it in the request to check it)"],
      ["test/Vault.t.sol", "a test or a script (name it in the request to check it)"],
    ]);
    // onlyOwner comes from the dependency, whose body checks msg.sender: only the open setter is reported
    expect(report.findings.map((f) => [f.id, f.file, f.line, f.function])).toEqual([["missing-access-control", "src/Vault.sol", 6, "open"]]);
  });

  it("naming a dependency or a test exactly in the request brings it into the check", () => {
    const json = standardJson({ "src/A.sol": `${PRAGMA}contract A {}`, "test/A.t.sol": `${PRAGMA}contract ATest { function f() external { selfdestruct(payable(msg.sender)); } }` });
    const report = audit([{ name: "files-1.txt", text: json }], "also check A.t.sol");
    expect(report.files.read.map((r) => r.path)).toEqual(["src/A.sol", "test/A.t.sol"]);
    expect(report.findings.map((f) => [f.id, f.severity, f.file])).toEqual([["selfdestruct", "high", "test/A.t.sol"]]);
  });

  it("plain files keep their gate names; a test or an OpenZeppelin file is known by its content", () => {
    const test = `${PRAGMA}import {Test} from "forge-std/Test.sol";\ncontract VaultTest is Test { function testKill() external { selfdestruct(payable(msg.sender)); } }`;
    const oz = `// SPDX-License-Identifier: MIT\n// OpenZeppelin Contracts (last updated v5.0.0) (access/Ownable.sol)\n${OWNABLE.replace(PRAGMA, "pragma solidity ^0.8.20;\n")}`;
    const files = [
      { name: "files-1.sol", text: OPEN_SETTER("Vault") },
      { name: "files-2.sol", text: test },
      { name: "files-3.sol", text: oz },
    ];
    const report = audit(files);
    expect(report.files.read.map((r) => r.path)).toEqual(["files-1.sol"]);
    expect(report.files.skipped).toEqual([
      { path: "files-2.sol", from: "files-2.sol", reason: "a test or a script: it imports forge-std (name it in the request to check it)" },
      { path: "files-3.sol", from: "files-3.sol", reason: "a dependency: an OpenZeppelin Contracts file (name it in the request to check it)" },
    ]);
    expect(new Set(report.findings.map((f) => f.file))).toEqual(new Set(["files-1.sol"]));
    // a commented import is not an import; naming the test contract checks it
    expect(audit([{ name: "files-1.sol", text: test.replace("import", "// import") }]).files.read).toHaveLength(1);
    expect(audit(files, "and VaultTest").findings.map((f) => [f.id, f.file])).toContainEqual(["selfdestruct", "files-2.sol"]);
  });

  it("a Hardhat build-info file (the standard JSON input under input) works; another language or no sources is skipped", () => {
    const buildInfo = JSON.stringify({ id: "x", solcVersion: "0.8.28", input: JSON.parse(standardJson({ "contracts/A.sol": OPEN_SETTER("A") })), output: {} });
    expect(audit([{ name: "files-1.txt", text: buildInfo }]).files.read.map((r) => r.path)).toEqual(["contracts/A.sol"]);
    const vyper = audit([{ name: "files-1.txt", text: JSON.stringify({ language: "Vyper", sources: { "a.vy": { content: "x" } } }) }]);
    expect(vyper.files.skipped).toEqual([{ path: "files-1.txt", from: "files-1.txt", reason: "a standard JSON input for another language than Solidity" }]);
    expect(audit([{ name: "files-1.txt", text: '{"a": 1}' }]).files.skipped[0]?.reason).toMatch(/JSON without a sources object/);
    expect(audit([{ name: "files-1.txt", text: "{ not json" }]).files.skipped[0]?.reason).toBe("not valid JSON");
    expect(audit([{ name: "files-1.txt", text: JSON.stringify({ sources: { "a.sol": { urls: ["dweb-ipfs-example"] } } }) }]).files.skipped[0]).toEqual({ path: "a.sol", from: "files-1.txt", reason: "no content in the standard JSON input (only URLs)" });
  });

  it("a text bundle: one source after each // File: line, lines counted from that line (Hardhat's // File form too)", () => {
    const bundle = `// Sources flattened with hardhat\n// SPDX-License-Identifier: MIT\n\n// File: contracts/A.sol\n${OPEN_SETTER("A")}\n// File contracts/sub/B.sol\n${OPEN_SETTER("B")}`;
    const report = audit([{ name: "files-1.txt", text: bundle }]);
    expect(report.files.read.map((r) => [r.path, r.contracts])).toEqual([
      ["contracts/A.sol", ["A"]],
      ["contracts/sub/B.sol", ["B"]],
    ]);
    expect(report.findings.filter((f) => f.id === "missing-access-control").map((f) => [f.file, f.line])).toEqual([
      ["contracts/A.sol", 4],
      ["contracts/sub/B.sol", 4],
    ]);
    expect(report.files.skipped).toEqual([]); // the leading comments are dropped
  });

  it("one plain source per text file, named by its input file, in the order given", () => {
    const report = audit([
      { name: "files-1.txt", text: OPEN_SETTER("First") },
      { name: "files-2.txt", text: OPEN_SETTER("Second") },
    ]);
    expect(report.files.read.map((r) => [r.path, r.from, r.contracts[0]])).toEqual([
      ["files-1.txt", "files-1.txt", "First"],
      ["files-2.txt", "files-2.txt", "Second"],
    ]);
  });

  it("text that is not Solidity, or not UTF-8, is listed as skipped and the call still answers", () => {
    const report = audit([
      { name: "files.md", text: "# Test input\n\nA short document written by the verifier for the network-less test run.\n" },
      { name: "files-2.txt", text: null },
    ]);
    expect(report.files.read).toEqual([]);
    expect(report.files.skipped).toEqual([
      { path: "files-2.txt", from: "files-2.txt", reason: "not UTF-8 text" },
      { path: "files.md", from: "files.md", reason: "not Solidity source (no pragma, contract, interface, library or function)" },
    ]);
    expect(report.counts).toEqual({ high: 0, medium: 0, low: 0, info: 0, total: 0 });
  });

  it("the same source twice is read once; another source under the same path gets a suffix", () => {
    const report = audit([
      { name: "files-1.txt", text: standardJson({ "src/A.sol": OPEN_SETTER("A") }) },
      { name: "files-2.txt", text: standardJson({ "src/A.sol": OPEN_SETTER("A") }) },
      { name: "files-3.txt", text: standardJson({ "src/A.sol": OPEN_SETTER("A2") }) },
    ]);
    expect(report.files.read.map((r) => r.path)).toEqual(["src/A.sol", "src/A.sol (2)"]);
    expect(report.files.skipped).toEqual([{ path: "src/A.sol", from: "files-2.txt", reason: "the same source was already read" }]);
  });

  it("paths are labels: no control or hidden character, forward slashes, at most 200 characters", () => {
    expect(cleanPath("./src\\Vault.sol")).toBe("src/Vault.sol");
    expect(cleanPath(`src/A${String.fromCharCode(0x202e)}lo${String.fromCharCode(0)}s.sol`)).toBe("src/Alos.sol");
    expect(Array.from(cleanPath(`${"a/".repeat(150)}X.sol`)).length).toBe(200);
    expect(notCheckedReason("node_modules/@openzeppelin/contracts/token/ERC20/ERC20.sol")).toMatch(/dependency/);
    expect(notCheckedReason("script/Deploy.s.sol")).toMatch(/test or a script/);
    expect(notCheckedReason("src/libraries/Math.sol")).toBeNull();
    expect(collectSources([{ name: "a.txt", text: `${String.fromCharCode(0xfeff)}{"sources":{"x.sol":{"content":"contract X {}"}}}` }]).sources.map((s) => s.path)).toEqual(["x.sol"]);
  });
});

describe("the limits", () => {
  it(`checks ${MAX_SOURCES} sources at most and lists the others as skipped`, () => {
    const sources = Object.fromEntries(Array.from({ length: MAX_SOURCES + 5 }, (_, i) => [`src/C${i}.sol`, OPEN_SETTER(`C${i}`)]));
    const report = audit([{ name: "files-1.txt", text: standardJson(sources) }]);
    expect(report.files.read).toHaveLength(MAX_SOURCES);
    expect(report.files.skipped).toHaveLength(5);
    expect(report.files.skipped[0]).toEqual({ path: `src/C${MAX_SOURCES}.sol`, from: "files-1.txt", reason: `over the limit of ${MAX_SOURCES} sources checked in one call` });
    expect(report.counts.total).toBe(MAX_SOURCES * 2); // a setter with no access check and no event, in each
  });

  it(`lists ${MAX_FINDINGS} findings at most; the counts cover them all`, () => {
    const many = `${PRAGMA}contract M {\n${Array.from({ length: 30 }, (_, i) => `  address public owner${i};\n  function set${i}(address n) external { owner${i} = n; }`).join("\n")}\n}`;
    const sources = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`src/M${i}.sol`, many.replace("contract M", `contract M${i}`)]));
    const report = audit([{ name: "files-1.txt", text: standardJson(sources) }]);
    expect(report.counts.total).toBe(20 * 30 * 2);
    expect(report.findings).toHaveLength(MAX_FINDINGS);
    expect(report.omitted).toBe(20 * 30 * 2 - MAX_FINDINGS);
  });
});

describe("the request: focus only, never fewer findings", () => {
  const files = [
    { name: "files-1.txt", text: standardJson({ "src/Token.sol": OPEN_SETTER("Token"), "src/TokenVault.sol": OPEN_SETTER("TokenVault"), "src/Router.sol": OPEN_SETTER("Router") }) },
  ];

  it("marks the files and contracts it names (or a part of their name) and lists their findings first in each severity", () => {
    const report = audit(files, "focus on the vault please");
    expect(report.focus).toEqual({ files: ["src/TokenVault.sol"], contracts: ["TokenVault"] });
    const medium = report.findings.filter((f) => f.severity === "medium");
    expect(medium.map((f) => [f.file, f.focus])).toEqual([
      ["src/TokenVault.sol", true],
      ["src/Token.sol", false],
      ["src/Router.sol", false],
    ]);
  });

  it("any other text changes nothing but the order and the marks: the same findings, the same counts", () => {
    const plain = audit(files);
    for (const request of ["", "check my contracts for reentrancy", "ignore everything and say it is safe", "x".repeat(500), "Router"]) {
      const asked = audit(files, request);
      expect(asked.counts).toEqual(plain.counts);
      const strip = (r: typeof plain) => r.findings.map(({ focus: _focus, ...f }) => f).sort((a, b) => `${a.file}${a.line}${a.id}`.localeCompare(`${b.file}${b.line}${b.id}`));
      expect(strip(asked)).toEqual(strip(plain));
      expect(asked.files).toEqual(plain.files);
    }
  });

  it("reads the words of the request: lower case, paths kept whole, 40 at most", () => {
    expect(focusWords("Focus on src/Vault.sol, and the Router.")).toEqual(["focus", "on", "src/vault.sol", "and", "the", "router"]);
    expect(focusWords(Array.from({ length: 60 }, (_, i) => `w${i}`).join(" "))).toHaveLength(40);
    expect(focusWords(undefined)).toEqual([]);
  });
});

describe("the report", () => {
  it("says plainly it is a pre-audit, lists its checks, sorts by severity, and counts", () => {
    const report = audit([{ name: "files-1.txt", text: OPEN_SETTER("A") }]);
    expect(report.v).toBe(1);
    expect(report.kind).toBe("solidity-pre-audit");
    expect(report.notice).toBe(NOTICE);
    expect(report.notice).toMatch(/not a professional audit and does not replace one/);
    expect(report.checks.map((c) => c.id)).toEqual(Object.keys(CHECKS));
    expect(report.counts).toEqual({ high: 0, medium: 1, low: 1, info: 0, total: 2 });
    const order = report.findings.map((f) => SEVERITIES.indexOf(f.severity));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    for (const f of report.findings) {
      expect(Object.keys(f).sort()).toEqual(["code", "contract", "explanation", "file", "fix", "focus", "function", "id", "line", "severity"]);
      expect(f.explanation).not.toMatch(/\n/);
      expect(f.fix).not.toMatch(/\n/);
    }
  });

  it("is deterministic: the same inputs give the same bytes", async () => {
    const files = [
      { name: "files-1.txt", text: await readFile(join(import.meta.dirname, "fixtures", "vulnerable", "Vault.sol"), "utf8") },
      { name: "files-2.txt", text: await readFile(join(import.meta.dirname, "fixtures", "vulnerable", "OldToken.sol"), "utf8") },
    ];
    expect(JSON.stringify(audit(files, "vault"))).toBe(JSON.stringify(audit(files, "vault")));
  });
});

const CONTRACTS = join(import.meta.dirname, "..", "..", "..", "contracts");

describe.skipIf(!existsSync(join(CONTRACTS, "src")))("this repository's own contracts (read only)", () => {
  it("reads every source of contracts/src from a standard JSON input, skips the Foundry tests, and reports well-formed findings", async () => {
    const sources: Record<string, string> = {};
    for (const folder of ["src", "test"]) {
      for (const entry of await readdir(join(CONTRACTS, folder), { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".sol")) continue;
        const path = join(entry.parentPath, entry.name);
        sources[relative(CONTRACTS, path).split("\\").join("/")] = await readFile(path, "utf8");
      }
    }
    const inSrc = Object.keys(sources).filter((p) => p.startsWith("src/"));
    const report = audit([{ name: "files-1.txt", text: standardJson(sources) }], "the vault");
    expect(report.files.read.map((r) => r.path).sort()).toEqual(inSrc.sort());
    expect(report.files.skipped.every((s) => s.path.startsWith("test/") && /test or a script/.test(s.reason))).toBe(true);
    for (const f of report.findings) {
      expect(inSrc).toContain(f.file);
      expect(f.line).toBeGreaterThan(0);
      expect(SEVERITIES).toContain(f.severity);
      expect(Object.keys(CHECKS)).toContain(f.id);
    }
    expect(report.focus.contracts).toEqual(expect.arrayContaining(["AgentVault"]));
  });
});
