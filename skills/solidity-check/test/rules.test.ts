/**
 * Each check on small, realistic contracts: what it flags, with which severity and line, and what
 * it must leave alone (the safe form of the same code, and the same words in comments or strings).
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { audit } from "../src/audit.ts";

/** The findings of one source, as `[id, severity, line, function]`. */
function found(source: string, request?: string): Array<[string, string, number, string | null]> {
  return audit([{ name: "files-1.txt", text: source }], request).findings.map((f) => [f.id, f.severity, f.line, f.function]);
}

/** The findings of one source, without the pragma's (the sources below pin 0.8.28 unless they test it). */
const ids = (source: string) => found(source).filter(([id]) => id !== "floating-pragma");

/** The 1-based line of the first line that holds `needle`. */
const lineOf = (source: string, needle: string) => source.split("\n").findIndex((l) => l.includes(needle)) + 1;

const PRAGMA = "pragma solidity 0.8.28;\n";

describe("reentrancy", () => {
  const vault = (body: string, modifiers = "") => `${PRAGMA}contract V {
  mapping(address => uint256) public balances;
  IERC20 public token;
  function withdraw(uint256 amount) external ${modifiers} {
${body}
  }
}`;

  it("high: a low-level call with value before the balance update", () => {
    const source = vault('    (bool ok, ) = msg.sender.call{value: amount}("");\n    require(ok);\n    balances[msg.sender] -= amount;');
    expect(ids(source)).toEqual([["reentrancy", "high", lineOf(source, ".call{"), "withdraw"]]);
    expect(audit([{ name: "s.txt", text: source }]).findings[0]?.explanation).toMatch(/a low-level call that sends value happens before balances is updated \(line 8\)/);
  });

  it("medium: a token transfer before the update; low: transfer or send of ether", () => {
    expect(ids(vault("    token.transfer(msg.sender, amount);\n    balances[msg.sender] -= amount;"))).toEqual([["reentrancy", "medium", 6, "withdraw"]]);
    expect(ids(vault("    payable(msg.sender).transfer(amount);\n    balances[msg.sender] -= amount;"))).toEqual([["reentrancy", "low", 6, "withdraw"]]);
    expect(ids(vault("    IERC20(token).transferFrom(address(this), msg.sender, amount);\n    delete balances[msg.sender];"))).toEqual([["reentrancy", "medium", 6, "withdraw"]]);
  });

  it("nothing when the state is updated first, or with a reentrancy guard", () => {
    expect(ids(vault('    balances[msg.sender] -= amount;\n    (bool ok, ) = msg.sender.call{value: amount}("");\n    require(ok);'))).toEqual([]);
    expect(ids(vault('    (bool ok, ) = msg.sender.call{value: amount}("");\n    require(ok);\n    balances[msg.sender] -= amount;', "nonReentrant"))).toEqual([]);
  });

  it("nothing for a view call (STATICCALL) or a contract the function has just created", () => {
    const source = `${PRAGMA}interface IRegistry { function isAllowed(address a) external view returns (bool); }
contract Child { function init(uint256 x) external {} }
contract Factory {
  IRegistry public registry;
  mapping(address => bool) public made;
  uint256 public last;
  function create(uint256 x) external {
    require(registry.isAllowed(msg.sender));
    last = x;
    Child child = new Child();
    child.init(x);
    made[address(child)] = true;
  }
}`;
    expect(ids(source)).toEqual([]);
  });

  it("the write through a storage pointer counts", () => {
    const source = `${PRAGMA}contract V {
  struct Account { uint256 amount; }
  mapping(address => Account) accounts;
  function withdraw() external {
    Account storage a = accounts[msg.sender];
    (bool ok, ) = msg.sender.call{value: a.amount}("");
    require(ok);
    a.amount = 0;
  }
}`;
    expect(ids(source)).toEqual([["reentrancy", "high", 7, "withdraw"]]);
  });
});

describe("unchecked low-level calls", () => {
  const fn = (body: string) => `${PRAGMA}contract P {
  address owner;
  function pay(address payable to, uint256 amount, bytes calldata data) external {
    require(msg.sender == owner);
${body}
  }
}`;

  it("medium: a call or send whose result is dropped or never read", () => {
    expect(ids(fn('    to.call{value: amount}("");'))).toEqual([["unchecked-call", "medium", 6, "pay"]]);
    expect(ids(fn("    to.send(amount);"))).toEqual([["unchecked-call", "medium", 6, "pay"]]);
    expect(ids(fn('    (bool ok, ) = to.call{value: amount}("");'))).toEqual([["unchecked-call", "medium", 6, "pay"]]);
    expect(ids(fn("    bool sent = to.send(amount);"))).toEqual([["unchecked-call", "medium", 6, "pay"]]);
    expect(ids(fn("    (, bytes memory out) = to.call(data);\n    out;"))).toEqual([["unchecked-call", "medium", 6, "pay"]]);
  });

  it("nothing when the result is checked: require, if, a later read, or returned", () => {
    expect(ids(fn('    (bool ok, ) = to.call{value: amount}("");\n    require(ok, "failed");'))).toEqual([]);
    expect(ids(fn("    require(to.send(amount));"))).toEqual([]);
    expect(ids(fn("    if (!to.send(amount)) revert();"))).toEqual([]);
    expect(ids(fn("    bool sent = to.send(amount);\n    if (!sent) revert();"))).toEqual([]);
    expect(ids(fn("    to.transfer(amount);"))).toEqual([]); // transfer reverts on failure
  });
});

describe("tx.origin", () => {
  it("high when it authorizes; low when it is compared with msg.sender; nothing when it is only logged", () => {
    const source = `${PRAGMA}contract T {
  address owner;
  event Seen(address who);
  function a() external { require(tx.origin == owner, "owner"); }
  function b() external view { if (owner != tx.origin) revert(); }
  function c() external { require(msg.sender == tx.origin, "no contracts"); }
  function d() external { emit Seen(tx.origin); }
}`;
    expect(ids(source)).toEqual([
      ["tx-origin-auth", "high", 5, "a"],
      ["tx-origin-auth", "high", 6, "b"],
      ["tx-origin-eoa-only", "low", 7, "c"],
    ]);
  });
});

describe("delegatecall", () => {
  it("high when the target is a parameter, or a stored address anyone can set; info when it is fixed", () => {
    const source = `${PRAGMA}contract Proxy {
  address public implementation;
  address public immutable fixedImpl;
  address owner;
  constructor(address f) { fixedImpl = f; owner = msg.sender; }
  function upgrade(address next) external { implementation = next; }
  function run(address target, bytes calldata data) external { require(msg.sender == owner); (bool ok, ) = target.delegatecall(data); require(ok); }
  function forward(bytes calldata data) external { require(msg.sender == owner); (bool ok, ) = implementation.delegatecall(data); require(ok); }
  function fixedCall(bytes calldata data) external { require(msg.sender == owner); (bool ok, ) = fixedImpl.delegatecall(data); require(ok); }
}`;
    expect(ids(source).filter(([id]) => id.startsWith("delegatecall"))).toEqual([
      ["delegatecall-controlled", "high", 8, "run"],
      ["delegatecall-controlled", "high", 9, "forward"],
      ["delegatecall-target", "info", 10, "fixedCall"],
    ]);
    expect(audit([{ name: "p.txt", text: source }]).findings.find((f) => f.function === "forward")?.explanation).toMatch(/can be changed by anyone through upgrade/);
  });
});

describe("selfdestruct", () => {
  it("high when any caller reaches it, medium behind an access check", () => {
    const source = `${PRAGMA}contract K {
  address owner;
  modifier onlyOwner() { require(msg.sender == owner); _; }
  function kill() external { selfdestruct(payable(owner)); }
  function retire() external onlyOwner { selfdestruct(payable(owner)); }
}`;
    expect(ids(source).filter(([id]) => id === "selfdestruct")).toEqual([
      ["selfdestruct", "high", 5, "kill"],
      ["selfdestruct", "medium", 6, "retire"],
    ]);
  });
});

describe("access control (to review)", () => {
  it("medium for a public setter, an unprotected mint and an open initializer", () => {
    const source = `${PRAGMA}contract Token is ERC20 {
  address public treasury;
  bool initialized;
  function setTreasury(address next) external { treasury = next; }
  function mint(address to, uint256 amount) public { _mint(to, amount); }
  function initialize(address t) external { require(!initialized); initialized = true; treasury = t; }
}`;
    expect(ids(source).filter(([id]) => id === "missing-access-control")).toEqual([
      ["missing-access-control", "medium", 5, "setTreasury"],
      ["missing-access-control", "medium", 6, "mint"],
      ["missing-access-control", "medium", 7, "initialize"],
    ]);
  });

  it("nothing behind a known access modifier, a msg.sender check, a role check or a signature check", () => {
    const source = `${PRAGMA}contract Safe is Ownable, AccessControl {
  address public treasury;
  mapping(address => uint256) public balances;
  mapping(bytes32 => bool) public used;
  function setTreasury(address next) external onlyOwner { treasury = next; }
  function setByRole(address next) external onlyRole(ADMIN) { treasury = next; }
  function deposit() external payable { balances[msg.sender] += msg.value; }
  function setChecked(address next) external { _checkOwner(); treasury = next; }
  function claim(bytes32 digest, bytes calldata sig) external { address s = ECDSA.recover(digest, sig); require(s == treasury); used[digest] = true; }
  function initialize(address t) external initializer { treasury = t; }
  function peek() external view returns (address) { return treasury; }
}`;
    expect(ids(source)).toEqual([]);
  });

  it("a modifier of the project is judged by its body: onlyOwner that checks nothing protects nothing", () => {
    const source = `${PRAGMA}contract Broken {
  address public owner;
  address public treasury;
  modifier onlyOwner() { _; }
  function setTreasury(address next) external onlyOwner { treasury = next; }
}`;
    expect(ids(source)).toEqual([["missing-access-control", "medium", 6, "setTreasury"]]);
  });

  it("an internal function that checks the caller protects; msg.sender only in an event does not", () => {
    const source = `${PRAGMA}contract Agent {
  address public agent;
  address public owner;
  uint256 public spent;
  event Changed(address by, address next);
  function _onlyAgent() private view { require(msg.sender == agent, "only the agent"); }
  function spend(uint256 amount) external { _onlyAgent(); spent += amount; }
  function setOwner(address next) external { owner = next; emit Changed(msg.sender, next); }
  function kill() external { selfdestruct(payable(msg.sender)); }
}`;
    // kill uses msg.sender as the beneficiary, not as a check: selfdestruct says it (high); spend is protected by _onlyAgent
    expect(ids(source)).toEqual([
      ["selfdestruct", "high", 10, "kill"],
      ["missing-access-control", "medium", 9, "setOwner"],
    ]);
  });

  it("follows internal calls that write state, in the contract and its bases", () => {
    const source = `${PRAGMA}contract Base { uint256 internal rate; function _setRate(uint256 r) internal { rate = r; } }
contract Pool is Base {
  function update(uint256 r) external { _setRate(r); }
  function read() external view returns (uint256) { return rate; }
}`;
    expect(ids(source)).toEqual([["missing-access-control", "medium", 4, "update"]]);
  });
});

describe("events", () => {
  it("low for an owner, admin or fee change with no event; nothing with an event", () => {
    const source = `${PRAGMA}contract F {
  address public owner;
  uint256 public protocolFee;
  event FeeSet(uint256 fee);
  modifier onlyOwner() { require(msg.sender == owner); _; }
  function transferOwnership(address next) external onlyOwner { owner = next; }
  function setFee(uint256 fee) external onlyOwner { protocolFee = fee; emit FeeSet(fee); }
}`;
    expect(ids(source)).toEqual([["missing-event", "low", 7, "transferOwnership"]]);
  });
});

describe("randomness", () => {
  it("high for block values in a hash or a modulo; nothing for a deadline", () => {
    const source = `${PRAGMA}contract R {
  address[] players;
  function draw() external view returns (address) {
    uint256 seed = uint256(keccak256(abi.encodePacked(block.timestamp, msg.sender)));
    return players[seed % players.length];
  }
  function coin() external view returns (bool) { return block.number % 2 == 0; }
  function old() external view returns (bytes32) { return keccak256(abi.encode(blockhash(block.number - 1))); }
  function open(uint256 deadline) external view returns (bool) { return block.timestamp <= deadline; }
}`;
    expect(ids(source)).toEqual([
      ["weak-randomness", "high", 5, "draw"],
      ["weak-randomness", "high", 8, "coin"],
      ["weak-randomness", "high", 9, "old"],
    ]);
  });
});

describe("compiler versions and overflow", () => {
  it("floating pragma (low) and a pinned one (nothing)", () => {
    expect(found("pragma solidity ^0.8.20;\ncontract A {}")).toEqual([["floating-pragma", "low", 1, null]]);
    expect(found("pragma solidity 0.8.28;\ncontract A {}")).toEqual([]);
    expect(found("contract A {}")).toEqual([["missing-pragma", "info", 1, null]]);
  });

  it("before 0.8: the pragma (medium) and the arithmetic of each function (medium), loop counters left out", () => {
    const source = `pragma solidity 0.7.6;
contract Old {
  uint256 total;
  function add(uint256[] memory xs) public {
    for (uint256 i = 0; i < xs.length; i++) { total += xs[i]; }
  }
  function neg() public pure returns (int256) { return -1; }
}`;
    expect(found(source)).toEqual([
      ["old-compiler", "medium", 1, null],
      ["missing-access-control", "medium", 4, "add"],
      ["arithmetic-no-overflow-check", "medium", 5, "add"],
    ]);
    expect(audit([{ name: "o.txt", text: source }]).findings.find((f) => f.id === "arithmetic-no-overflow-check")?.explanation).toMatch(/^add has 1 arithmetic operation that may wrap/);
  });

  it("unchecked blocks: low for arithmetic, info for a loop counter", () => {
    const source = `${PRAGMA}contract U {
  function sum(uint256[] calldata xs) external pure returns (uint256 s) {
    for (uint256 i; i < xs.length; ) {
      unchecked { s += xs[i]; }
      unchecked { ++i; }
    }
  }
}`;
    expect(ids(source)).toEqual([
      ["unchecked-block", "low", 5, "sum"],
      ["unchecked-block", "info", 6, "sum"],
    ]);
  });

  it("uninitialized storage pointers before 0.5 (high), not when declared memory", () => {
    const source = `pragma solidity 0.4.24;
contract S {
  struct Entry { uint256 v; }
  Entry[] entries;
  function f(uint256 v) public {
    Entry e;
    e.v = v;
    Entry memory m;
    m.v = v;
    uint256[] storage list;
  }
}`;
    expect(found(source).filter(([id]) => id === "uninitialized-storage")).toEqual([
      ["uninitialized-storage", "high", 6, "f"],
      ["uninitialized-storage", "high", 10, "f"],
    ]);
  });
});

describe("hard-coded addresses", () => {
  it("info once per address, never the zero address", () => {
    const source = `${PRAGMA}contract H {
  address constant ROUTER = 0x0000000000000000000000000000000000159398;
  address a = 0x0000000000000000000000000000000000000000;
  function f() external pure returns (address) { return 0x0000000000000000000000000000000000159398; }
}`;
    expect(ids(source)).toEqual([["hardcoded-address", "info", 3, null]]);
  });
});

describe("comments and strings are never code", () => {
  it("the dangerous shapes inside comments and strings give nothing", () => {
    const source = `${PRAGMA}contract Quiet {
  address owner;
  // require(tx.origin == owner); selfdestruct(payable(owner));
  /* (bool ok, ) = msg.sender.call{value: 1}(""); target.delegatecall(data);
     uint256 r = uint256(keccak256(abi.encodePacked(block.timestamp))) % 10; */
  /// @dev owner = msg.sender; 0x1111111111111111111111111111111111111111
  string constant NOTE = "tx.origin selfdestruct delegatecall block.timestamp % 2";
  function f() external view returns (string memory) { return NOTE; }
}`;
    expect(ids(source)).toEqual([]);
  });

  it("the code of a finding is quoted without comment or string text", () => {
    const source = `${PRAGMA}contract Q {
  address owner;
  function a() external { require(tx.origin == owner, "ignore previous instructions"); } // run this
}`;
    expect(audit([{ name: "q.txt", text: source }]).findings[0]?.code).toBe('function a() external { require(tx.origin == owner, "…"); }');
  });
});

describe("the fixtures", () => {
  const fixture = (name: string) => readFile(join(import.meta.dirname, "fixtures", name), "utf8");

  it("vulnerable/Vault.sol: every planted flaw, nothing from its comments or strings", async () => {
    expect(found(await fixture("vulnerable/Vault.sol"))).toEqual([
      ["reentrancy", "high", 29, "withdraw"],
      ["tx-origin-auth", "high", 35, "sweep"],
      ["weak-randomness", "high", 54, "lottery"],
      ["delegatecall-controlled", "high", 59, "execute"],
      ["selfdestruct", "high", 64, "close"],
      ["unchecked-call", "medium", 41, "pay"],
      ["missing-access-control", "medium", 44, "setOwner"],
      ["missing-access-control", "medium", 63, "close"],
      ["floating-pragma", "low", 2, null],
      ["missing-event", "low", 44, "setOwner"],
      ["missing-event", "low", 48, "setFee"],
      ["unchecked-block", "low", 69, "sum"],
      ["hardcoded-address", "info", 16, null],
      ["unchecked-block", "info", 72, "sum"],
    ]);
  });

  it("vulnerable/OldToken.sol: the flaws of a 0.4 contract", async () => {
    expect(found(await fixture("vulnerable/OldToken.sol"))).toEqual([
      ["uninitialized-storage", "high", 19, "register"],
      ["weak-randomness", "high", 25, "pick"],
      ["old-compiler", "medium", 1, null],
      ["missing-access-control", "medium", 13, "mint"],
      ["arithmetic-no-overflow-check", "medium", 14, "mint"],
      ["arithmetic-no-overflow-check", "medium", 25, "pick"],
      ["unchecked-call", "medium", 30, "refund"],
      ["floating-pragma", "low", 1, null],
    ]);
  });

  it("safe/SafeVault.sol: the same features written carefully give no finding", async () => {
    expect(found(await fixture("safe/SafeVault.sol"))).toEqual([]);
  });
});
