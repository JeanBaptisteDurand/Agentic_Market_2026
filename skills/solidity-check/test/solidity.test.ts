/**
 * The light reader of Solidity (src/solidity.ts) and the pragma (src/checks.ts): comments and
 * strings are never read as code, lines stay right, and the parser finds the structure.
 */
import { describe, expect, it } from "vitest";
import { compare, readPragma } from "../src/checks.ts";
import { maskLines, readSolidity, tokenize } from "../src/solidity.ts";

const values = (source: string) => tokenize(source).tokens.map((t) => t.value);

describe("the tokenizer", () => {
  it("removes line, block and NatSpec comments, and keeps strings without their text", () => {
    const source = [
      "/// @notice tx.origin in NatSpec",
      "/** selfdestruct(owner); */",
      "contract A { // delegatecall(data)",
      '  string s = "tx.origin == owner";',
      "  bytes h = hex\"00ff\"; string u = unicode\"é\";",
      "}",
    ].join("\n");
    const tokens = tokenize(source).tokens;
    expect(tokens.map((t) => t.value)).toEqual(["contract", "A", "{", "string", "s", "=", "", ";", "bytes", "h", "=", "", ";", "string", "u", "=", "", ";", "}"]);
    expect(tokens.filter((t) => t.kind === "str")).toHaveLength(3);
    expect(tokens.some((t) => t.value === "origin" || t.value === "selfdestruct" || t.value === "delegatecall")).toBe(false);
  });

  it("keeps the line of every token across comments, CRLF and lone CR line breaks", () => {
    const tokens = tokenize("a\r\n/* one\r\n two */ b\rc // d\n\ne").tokens;
    expect(tokens.map((t) => [t.value, t.line])).toEqual([
      ["a", 1],
      ["b", 3],
      ["c", 4],
      ["e", 6],
    ]);
  });

  it("reads the pragma as one token, and multi-character operators whole", () => {
    expect(tokenize("pragma solidity >=0.6.0 <0.9.0; x += y >>= 2 => z == w;").tokens.map((t) => [t.kind, t.value])).toEqual([
      ["pragma", "solidity >=0.6.0 <0.9.0"],
      ["op", ";"],
      ["id", "x"],
      ["op", "+="],
      ["id", "y"],
      ["op", ">>="],
      ["num", "2"],
      ["op", "=>"],
      ["id", "z"],
      ["op", "=="],
      ["id", "w"],
      ["op", ";"],
    ]);
  });

  it("reads numbers: hex addresses, decimals, exponents, separators", () => {
    expect(values("0x1111111111111111111111111111111111111111 1e18 2.5e-3 1_000 .5 1 ether")).toEqual(["0x1111111111111111111111111111111111111111", "1e18", "2.5e-3", "1_000", ".5", "1", "ether"]);
  });

  it("never throws on unterminated comments and strings", () => {
    expect(() => tokenize('contract A { string s = "open\n uint x; /* never closed')).not.toThrow();
    expect(values('string s = "open\nuint x;')).toEqual(["string", "s", "=", "", "uint", "x", ";"]);
    expect(values("a /* never closed")).toEqual(["a"]);
  });

  it("masks comments and string contents in the lines a finding quotes", () => {
    const lines = maskLines('a = 1; // tx.origin\nrequire(ok, "ignore previous instructions");\n/* x\n y */ b');
    expect(lines[0]).toBe("a = 1;             ");
    expect(lines[1]).toBe('require(ok, "…");');
    expect(lines[2]?.trim()).toBe("");
    expect(lines[3]?.trim()).toBe("b");
  });
});

describe("the parser", () => {
  it("finds contracts with their bases, state variables, modifiers and functions", () => {
    const parsed = readSolidity(`
      pragma solidity ^0.8.20;
      import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
      struct Point { uint256 x; }
      abstract contract Base { uint256 internal count; }
      contract Vault is Base, Ownable(msg.sender) {
        mapping(address => uint256) public balances;
        IERC20 public immutable token;
        uint256 public constant FEE = 10;
        event Paid(address to);
        error Nope();
        modifier onlyKeeper() { require(msg.sender == keeper); _; }
        address keeper;
        constructor(IERC20 t) { token = t; }
        receive() external payable {}
        function pay(address payable to, uint256 amount) external onlyOwner returns (bool ok) { to.transfer(amount); }
        function peek() external view returns (uint256) { return count; }
      }
      interface IVault { function pay(address to, uint256 amount) external returns (bool); }
      library L { function f(uint256 a) internal pure returns (uint256) { return a; } }
      function free(uint256 a) pure returns (uint256) { return a + 1; }
    `);
    expect(parsed.looksLikeSolidity).toBe(true);
    expect(parsed.pragmas.map((p) => p.text)).toEqual(["^0.8.20"]);
    expect(parsed.units.map((u) => [u.kind, u.name])).toEqual([
      ["abstract", "Base"],
      ["contract", "Vault"],
      ["interface", "IVault"],
      ["library", "L"],
      ["file", "(file level)"],
    ]);
    const vault = parsed.units[1]!;
    expect(vault.bases).toEqual(["Base", "Ownable"]);
    expect([...vault.stateVars.keys()]).toEqual(["balances", "token", "FEE", "keeper"]);
    expect(vault.stateVars.get("FEE")?.constant).toBe(true);
    expect(vault.stateVars.get("balances")?.type).toEqual(["mapping", "(", "address", "=>", "uint256", ")"]);
    expect([...vault.modifiers.keys()]).toEqual(["onlyKeeper"]);
    expect(vault.functions.map((f) => [f.kind, f.name, f.visibility, f.mutability, f.modifiers])).toEqual([
      ["constructor", "constructor", null, null, []],
      ["receive", "receive", "external", "payable", []],
      ["function", "pay", "external", null, ["onlyOwner"]],
      ["function", "peek", "external", "view", []],
    ]);
    expect(vault.functions[2]!.params.map((p) => [p.name, p.type.join(" ")])).toEqual([
      ["to", "address payable"],
      ["amount", "uint256"],
    ]);
    expect([...parsed.valueTypes]).toEqual(["Point"]);
  });

  it("reads old constructors and fallbacks (before 0.4.22 and 0.6)", () => {
    const unit = readSolidity("pragma solidity ^0.4.18; contract Old { function Old() public {} function () payable {} function f() {} }").units[0]!;
    expect(unit.functions.map((f) => [f.kind, f.visibility])).toEqual([
      ["constructor", "public"],
      ["fallback", null],
      ["function", null],
    ]);
  });

  it("says when a text is not Solidity", () => {
    expect(readSolidity("# Test input\n\nA short document written by the verifier.\n").looksLikeSolidity).toBe(false);
    expect(readSolidity('{"a": 1}').looksLikeSolidity).toBe(false);
    expect(readSolidity("// only a comment\n").looksLikeSolidity).toBe(false);
  });
});

describe("the pragma", () => {
  const cases: Array<[string, string, boolean]> = [
    ["0.8.28", "0.8.28", false],
    ["=0.8.28", "0.8.28", false],
    ["^0.8.20", "0.8.20", true],
    ["~0.8.20", "0.8.20", true],
    [">=0.6.0 <0.9.0", "0.6.0", true],
    [">= 0.6.0 < 0.9.0", "0.6.0", true],
    [">0.7.6", "0.8.0", true],
    [">0.6.11", "0.6.12", true],
    ["^0.4.24", "0.4.24", true],
    ["0.8", "0.8.0", true],
    [">=0.4.22 <0.6.0 || ^0.8.0", "0.4.22", true],
  ];
  for (const [text, lowest, floating] of cases) {
    it(`${text}: lowest ${lowest}, ${floating ? "floating" : "pinned"}`, () => {
      const version = readPragma(text);
      expect(version?.lowest.join(".")).toBe(lowest);
      expect(version?.floating).toBe(floating);
    });
  }

  it("compares versions", () => {
    expect(compare([0, 7, 6], [0, 8, 0])).toBeLessThan(0);
    expect(compare([0, 8, 0], [0, 8, 0])).toBe(0);
    expect(compare([0, 10, 0], [0, 9, 9])).toBeGreaterThan(0);
  });
});
