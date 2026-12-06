/**
 * The checks: deterministic patterns over the parsed sources (src/solidity.ts). Each finding has an
 * id, a severity, the file and line, a one-line explanation and the usual fix.
 *
 * These are heuristics of a pre-audit: they point at code to review. They read one function at a
 * time (no call graph across contracts, no data flow beyond a function), so they miss bugs and
 * some findings are false alarms. The report says so.
 */
import { ELEMENTARY, KEYWORDS, LOCATIONS, matchClose, matchOpen, type FunctionInfo, type ParsedSource, type Token, type UnitInfo, type VarInfo } from "./solidity.ts";

export const SEVERITIES = ["high", "medium", "low", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** The checks, by id: their severity (the usual one) and what they look for. */
export const CHECKS = {
  "tx-origin-auth": { severity: "high", what: "tx.origin used for authorization" },
  "tx-origin-eoa-only": { severity: "low", what: "tx.origin compared with msg.sender (callers limited to plain wallets)" },
  reentrancy: { severity: "high", what: "an external call before a state update in the same function (high for a low-level call, medium for a contract call, low for transfer or send)" },
  "unchecked-call": { severity: "medium", what: "a low-level call or send whose success is not checked" },
  "delegatecall-controlled": { severity: "high", what: "delegatecall to an address the caller controls" },
  "delegatecall-target": { severity: "info", what: "delegatecall to a stored address (to review)" },
  selfdestruct: { severity: "medium", what: "selfdestruct (high when any caller can reach it)" },
  "missing-access-control": { severity: "medium", what: "a public or external function that writes state or moves funds with no access modifier and no msg.sender check (to review)" },
  "floating-pragma": { severity: "low", what: "a pragma that allows several compiler versions" },
  "old-compiler": { severity: "medium", what: "a pragma that allows a compiler older than 0.8.0 (no built-in overflow checks)" },
  "arithmetic-no-overflow-check": { severity: "medium", what: "arithmetic in a file that may be compiled without overflow checks (before 0.8.0)" },
  "unchecked-block": { severity: "low", what: "an unchecked block (info when it only steps a loop counter)" },
  "weak-randomness": { severity: "high", what: "block values (timestamp, number, blockhash, prevrandao) used for randomness" },
  "uninitialized-storage": { severity: "high", what: "an uninitialized local storage pointer (before 0.5.0)" },
  "missing-event": { severity: "low", what: "an ownership, admin or fee change with no event" },
  "hardcoded-address": { severity: "info", what: "a hard-coded address" },
  "missing-pragma": { severity: "info", what: "no pragma solidity" },
} as const satisfies Record<string, { severity: Severity; what: string }>;

export type CheckId = keyof typeof CHECKS;

export type Finding = {
  id: CheckId;
  severity: Severity;
  file: string;
  line: number;
  contract: string | null;
  function: string | null;
  explanation: string;
  fix: string;
  /** The line of code, comments removed and string contents shortened (`"…"`), at most 160 characters. */
  code: string;
};

/** One source to check, with every other source of the project for the names of types and bases. */
export type CheckedSource = { path: string; parsed: ParsedSource };

/** What the whole project declares: the names of contracts, interfaces, libraries and value types, the units by name. */
export type Project = {
  units: Map<string, UnitInfo[]>;
  contracts: Set<string>;
  libraries: Set<string>;
  valueTypes: Set<string>;
};

export function projectOf(sources: readonly ParsedSource[]): Project {
  const project: Project = { units: new Map(), contracts: new Set(), libraries: new Set(), valueTypes: new Set() };
  for (const parsed of sources) {
    for (const unit of parsed.units) {
      if (unit.kind === "file") continue;
      project.units.set(unit.name, [...(project.units.get(unit.name) ?? []), unit]);
      (unit.kind === "library" ? project.libraries : project.contracts).add(unit.name);
    }
    for (const name of parsed.valueTypes) project.valueTypes.add(name);
  }
  return project;
}

/** Libraries everyone imports, known by name when their source is not given. */
const KNOWN_LIBRARIES = new Set(["SafeMath", "SignedSafeMath", "Math", "SignedMath", "SafeCast", "Address", "Strings", "ECDSA", "MessageHashUtils", "MerkleProof", "SignatureChecker", "EnumerableSet", "EnumerableMap", "SafeERC20", "StorageSlot", "Clones", "Create2", "Arrays", "Checkpoints", "BitMaps", "Base64", "ShortStrings", "FixedPointMathLib", "SafeTransferLib", "LibString", "console", "console2"]);
/** Internal functions of common bases that write state (OpenZeppelin and Solmate names). */
const KNOWN_WRITERS = new Set(["_mint", "_burn", "_transfer", "_update", "_approve", "_spendAllowance", "_transferOwnership", "_setOwner", "_grantRole", "_revokeRole", "_setupRole", "_setRoleAdmin", "_pause", "_unpause", "_upgradeTo", "_upgradeToAndCall", "_safeMint", "_safeTransfer", "_setApprovalForAll", "_setURI", "_setTokenURI", "_changeAdmin", "_setImplementation", "_setBeacon", "_increaseBalance"]);
/** Members that move value or tokens through a contract call. */
const TOKEN_MOVES = new Set(["transferFrom", "safeTransfer", "safeTransferFrom", "safeTransferETH", "sendValue", "functionCallWithValue"]);
const EXTERNAL_LIBRARY_CALLS = new Set(["safeTransfer", "safeTransferFrom", "safeApprove", "forceApprove", "safeIncreaseAllowance", "safeDecreaseAllowance", "safeTransferETH", "sendValue", "functionCall", "functionCallWithValue", "functionStaticCall"]);
const GUARD_MODIFIER = /reentran|nonreentrant|^lock$|^locked$|mutex|^guard/i;
const ACCESS_MODIFIER = /^only|owner|admin|auth|role|govern|guardian|operator|keeper|minter|whitelist|allowlist|allowed|permission|initializ|restricted|controller|manager|^requires/i;
/** Calls that check the caller, or verify a signature or a proof (a function open to anyone by design). */
const ACCESS_CALL = /^(?:_check[A-Za-z]*|hasRole|hasAnyRole|_isAuthorized|isAuthorized|isOwner|_onlyOwner|_checkOwner|_checkRole|_authorizeUpgrade|requireAuth[A-Za-z]*|isApprovedOrOwner|_isApprovedOrOwner|ecrecover|recover|tryRecover|isValidSignatureNow|isValidSignature|isValidERC1271SignatureNow|_?verify[A-Za-z0-9]*|_?validateSignature[A-Za-z0-9]*)$/;
const OWNERSHIP_OR_FEE = /owner|admin|fee/i;

type Interaction = {
  /** The index of the `.` before the member. */
  at: number;
  /** The index of the call's closing parenthesis. */
  end: number;
  member: string;
  kind: "lowlevel" | "delegate" | "static" | "native" | "external";
  withValue: boolean;
  baseStart: number;
  root: string | null;
  rootKind: "param" | "local" | "state" | "sender" | "other";
  line: number;
};

type StateWrite = { at: number; name: string; line: number };

type Decl = VarInfo & { at: number; initialized: boolean; /** Set to a contract this function creates (`new C(…)`). */ fresh: boolean };

/** The facts of one function or modifier body that the checks read. */
type Facts = {
  fn: FunctionInfo;
  start: number;
  end: number;
  inAsm: (index: number) => boolean;
  locals: Map<string, Decl>;
  decls: Decl[];
  params: Set<string>;
  writes: StateWrite[];
  interactions: Interaction[];
  internalCalls: Set<string>;
  /** msg.sender (or _msgSender(), tx.origin) is used outside an emit: a check, or per-caller logic (`balances[msg.sender]`). */
  referencesSender: boolean;
  /** msg.sender (or _msgSender(), tx.origin) is in a condition: require, if, ==, != … */
  checksSender: boolean;
  hasAccessCall: boolean;
  hasEmit: boolean;
  /** Statement ranges `[start, end)` in token order. */
  statements: Array<[number, number]>;
};

const isOp = (t: Token | undefined, value: string) => t !== undefined && t.kind === "op" && t.value === value;
const isId = (t: Token | undefined, value?: string) => t !== undefined && t.kind === "id" && (value === undefined || t.value === value);
const ASSIGN = new Set(["=", "+=", "-=", "*=", "/=", "%=", "|=", "&=", "^=", "<<=", ">>=", ">>>="]);

type TypeKind = "address" | "elementary" | "container" | "value" | "contract" | "unknown";
type BaseKind = TypeKind | "this" | "super" | "library" | "static";

export class Checker {
  readonly findings: Finding[] = [];
  private readonly facts = new Map<FunctionInfo, Facts>();
  private readonly writesMemo = new Map<FunctionInfo, boolean>();
  private readonly project: Project;
  private readonly source: CheckedSource;

  constructor(project: Project, source: CheckedSource) {
    this.project = project;
    this.source = source;
  }

  private get tokens(): Token[] {
    return this.source.parsed.tokens;
  }

  // ------------------------------------------------------------ the project

  /** The unit and its bases, most derived first (each once). */
  private lineage(unit: UnitInfo): UnitInfo[] {
    const seen = new Set<UnitInfo>();
    const out: UnitInfo[] = [];
    const visit = (u: UnitInfo, depth: number) => {
      if (seen.has(u) || depth > 32) return;
      seen.add(u);
      out.push(u);
      for (const base of [...u.bases].reverse()) for (const b of this.project.units.get(base) ?? []) visit(b, depth + 1);
    };
    visit(unit, 0);
    return out;
  }

  private stateVar(unit: UnitInfo, name: string): VarInfo | undefined {
    for (const u of this.lineage(unit)) {
      const v = u.stateVars.get(name);
      if (v !== undefined) return v;
    }
    return undefined;
  }

  private modifierOf(unit: UnitInfo, name: string): FunctionInfo | undefined {
    for (const u of this.lineage(unit)) {
      const m = u.modifiers.get(name);
      if (m !== undefined) return m;
    }
    return undefined;
  }

  private isTypeName(name: string): boolean {
    return /^[A-Z]/.test(name) || this.project.contracts.has(name) || this.project.valueTypes.has(name);
  }

  private isLibrary(name: string): boolean {
    return this.project.libraries.has(name) || KNOWN_LIBRARIES.has(name);
  }

  /** What a type is, for a call on a value of that type. */
  private typeKind(type: readonly string[]): TypeKind {
    const first = type[0];
    if (first === undefined) return "unknown";
    if (first === "mapping" || type.includes("[")) return "container";
    if (first === "address") return "address";
    if (ELEMENTARY.test(first)) return "elementary";
    const name = type.filter((t) => t !== "." && t !== "payable").at(-1) ?? first;
    if (this.project.valueTypes.has(name)) return "value";
    if (this.project.contracts.has(name)) return "contract";
    if (this.isLibrary(name)) return "unknown";
    return /^[A-Z]/.test(name) ? "contract" : "unknown";
  }

  /** The element type of a mapping or an array type (one index). */
  private elementType(type: readonly string[]): string[] {
    if (type[0] === "mapping") {
      let depth = 0;
      for (let k = 0; k < type.length; k++) {
        const t = type[k];
        if (t === "(") depth++;
        else if (t === ")") depth--;
        else if (t === "=>" && depth === 1) {
          const rest = type.slice(k + 1);
          let close = rest.length - 1;
          while (close >= 0 && rest[close] !== ")") close--;
          return rest.slice(0, close);
        }
      }
      return [];
    }
    const open = type.lastIndexOf("[");
    return open > 0 ? type.slice(0, open) : [...type];
  }

  // ------------------------------------------------------------ one body

  private factsOf(fn: FunctionInfo): Facts | null {
    if (fn.body === null) return null;
    const known = this.facts.get(fn);
    if (known) return known;
    const tokens = this.tokens;
    const [start, end] = fn.body;
    // assembly blocks: their Yul is not read by the checks
    const asm: Array<[number, number]> = [];
    for (let k = start; k < end; k++) {
      if (!isId(tokens[k], "assembly")) continue;
      let open = k + 1;
      while (open < end && !isOp(tokens[open], "{")) open++;
      if (open >= end) break;
      const close = matchClose(tokens, open);
      asm.push([k, close]);
      k = close;
    }
    const inAsm = (i: number) => asm.some(([a, b]) => i >= a && i <= b);
    // braces of call options (`.call{value: x}`, `new C{salt: s}`) and struct literals are expressions, not blocks
    const exprBrace = new Set<number>();
    for (let k = start; k < end; k++) {
      if (!isOp(tokens[k], "{")) continue;
      const prev = tokens[k - 1];
      const before = tokens[k - 2];
      if ((isId(prev) && (isOp(before, ".") || isId(before, "new"))) || isOp(prev, "(") || isOp(prev, ",") || isOp(prev, ":")) {
        exprBrace.add(k);
        exprBrace.add(matchClose(tokens, k));
      }
    }
    const statements: Array<[number, number]> = [];
    let from = start;
    let depth = 0;
    for (let k = start; k < end; k++) {
      const t = tokens[k]!;
      if (t.kind !== "op") continue;
      if (t.value === "(" || t.value === "[" || (t.value === "{" && exprBrace.has(k))) depth++;
      else if (t.value === ")" || t.value === "]" || (t.value === "}" && exprBrace.has(k))) depth = Math.max(0, depth - 1);
      else if (depth === 0 && (t.value === ";" || t.value === "{" || t.value === "}")) {
        if (k > from) statements.push([from, k]);
        from = k + 1;
      }
    }
    if (end > from) statements.push([from, end]);

    const params = new Set(fn.params.map((p) => p.name).filter((n) => n !== ""));
    const decls: Decl[] = [];
    const locals = new Map<string, Decl>();
    for (let k = start; k < end; k++) {
      const prev = tokens[k - 1];
      const boundary = k === start || (prev !== undefined && prev.kind === "op" && (prev.value === ";" || prev.value === "{" || prev.value === "}" || prev.value === "(" || prev.value === ","));
      if (!boundary || inAsm(k)) continue;
      const decl = this.declAt(k, end);
      if (decl !== null) {
        decls.push(decl);
        locals.set(decl.name, decl);
      }
    }
    const facts: Facts = { fn, start, end, inAsm, locals, decls, params, writes: [], interactions: [], internalCalls: new Set(), referencesSender: false, checksSender: false, hasAccessCall: false, hasEmit: false, statements };
    this.facts.set(fn, facts);
    this.readBody(facts, exprBrace);
    this.readSender(facts);
    return facts;
  }

  /** A local declaration at `k`: `type [location] name` followed by `=`, `;`, `,` or `)`. */
  private declAt(k: number, end: number): Decl | null {
    const tokens = this.tokens;
    const t = tokens[k];
    if (t === undefined || t.kind !== "id") return null;
    let j = k;
    if (t.value === "mapping" && isOp(tokens[k + 1], "(")) j = matchClose(tokens, k + 1) + 1;
    else if (ELEMENTARY.test(t.value) || (this.isTypeName(t.value) && !KEYWORDS.has(t.value))) {
      j = k + 1;
      if (t.value === "address" && isId(tokens[j], "payable")) j++;
      while (isOp(tokens[j], ".") && isId(tokens[j + 1])) j += 2;
    } else return null;
    while (j < end && isOp(tokens[j], "[")) j = matchClose(tokens, j) + 1;
    const typeEnd = j;
    let location: VarInfo["location"] = null;
    if (isId(tokens[j]) && LOCATIONS.has(tokens[j]!.value)) {
      location = tokens[j]!.value as VarInfo["location"];
      j++;
    }
    const name = tokens[j];
    if (name === undefined || name.kind !== "id" || KEYWORDS.has(name.value) || ELEMENTARY.test(name.value)) return null;
    const after = tokens[j + 1];
    if (after === undefined || after.kind !== "op" || !["=", ";", ",", ")"].includes(after.value)) return null;
    let fresh = false;
    if (after.value === "=") for (let x = j + 2; x < end && !isOp(tokens[x], ";"); x++) if (isId(tokens[x], "new")) fresh = true;
    // `initialized` is false only for a bare `type name;` (a tuple element or a parameter-like list is not checked)
    return { name: name.value, type: tokens.slice(k, typeEnd).map((x) => x.value), line: name.line, location, constant: false, at: j, initialized: after.value !== ";", fresh };
  }

  /** The base of a member call ending just before `dot`: where it starts, its root name and what it is. */
  private baseOf(facts: Facts, dot: number): { start: number; root: string | null; rootKind: Interaction["rootKind"]; kind: BaseKind; typeName?: string } {
    const tokens = this.tokens;
    const p = dot - 1;
    const t = tokens[p];
    const rootInfo = (name: string | null): { root: string | null; rootKind: Interaction["rootKind"] } => {
      if (name === null) return { root: null, rootKind: "other" };
      if (name === "msg.sender") return { root: name, rootKind: "sender" };
      if (facts.params.has(name)) return { root: name, rootKind: "param" };
      if (facts.locals.has(name)) return { root: name, rootKind: "local" };
      if (this.stateVar(facts.fn.unit, name)) return { root: name, rootKind: "state" };
      return { root: name, rootKind: "other" };
    };
    /** The first name inside a cast's parentheses (`payable(msg.sender)` → msg.sender). */
    const firstInside = (open: number, close: number): string | null => {
      for (let k = open + 1; k < close; k++) {
        const x = tokens[k]!;
        if (x.kind !== "id" || x.value === "payable" || x.value === "address" || x.value === "uint160") continue;
        if (x.value === "msg" && isOp(tokens[k + 1], ".") && isId(tokens[k + 2], "sender")) return "msg.sender";
        return x.value;
      }
      return null;
    };
    if (t === undefined) return { start: dot, root: null, rootKind: "other", kind: "unknown" };
    if (t.kind === "id") {
      if (isOp(tokens[p - 1], ".")) {
        const owner = tokens[p - 2];
        if (isId(owner, "msg") && t.value === "sender") return { start: p - 2, ...rootInfo("msg.sender"), kind: "address" };
        if ((isId(owner, "tx") && t.value === "origin") || (isId(owner, "block") && t.value === "coinbase")) return { start: p - 2, root: null, rootKind: "other", kind: "address" };
        // a member of a struct or of a call's result: walk to the start of the chain
        let s = p;
        while (isOp(tokens[s - 1], ".")) {
          const q = tokens[s - 2];
          if (q === undefined) break;
          if (q.kind === "id") s -= 2;
          else if (isOp(q, ")") || isOp(q, "]")) {
            const open = matchOpen(tokens, s - 2);
            if (open <= 0) break;
            s = isId(tokens[open - 1]) ? open - 1 : open;
          } else break;
        }
        return { start: s, ...rootInfo(isId(tokens[s]) ? tokens[s]!.value : null), kind: "unknown" };
      }
      const name = t.value;
      if (name === "this") return { start: p, root: null, rootKind: "other", kind: "this" };
      if (name === "super") return { start: p, root: null, rootKind: "other", kind: "super" };
      const v = facts.locals.get(name) ?? (facts.params.has(name) ? facts.fn.params.find((x) => x.name === name) : undefined) ?? this.stateVar(facts.fn.unit, name);
      if (v !== undefined) return { start: p, ...rootInfo(name), kind: this.typeKind(v.type), typeName: typeNameOf(v.type) };
      if (this.isLibrary(name)) return { start: p, root: null, rootKind: "other", kind: "library" };
      if (this.isTypeName(name)) return { start: p, root: null, rootKind: "other", kind: "static" };
      return { start: p, ...rootInfo(name), kind: "unknown" };
    }
    if (isOp(t, ")")) {
      const open = matchOpen(tokens, p);
      const callee = tokens[open - 1];
      if (open > 0 && callee !== undefined && callee.kind === "id" && !isOp(tokens[open - 2], ".")) {
        const root = rootInfo(firstInside(open, p));
        if (callee.value === "payable" || callee.value === "address") return { start: open - 1, ...root, kind: "address" };
        if (this.isTypeName(callee.value) && !this.project.valueTypes.has(callee.value) && !this.isLibrary(callee.value)) return { start: open - 1, ...root, kind: "contract", typeName: callee.value };
      }
      return { start: Math.max(open - 1, 0), root: null, rootKind: "other", kind: "unknown" };
    }
    if (isOp(t, "]")) {
      const open = matchOpen(tokens, p);
      const arr = tokens[open - 1];
      if (open > 0 && isId(arr) && !isOp(tokens[open - 2], ".")) {
        const v = facts.locals.get(arr!.value) ?? facts.fn.params.find((x) => x.name === arr!.value) ?? this.stateVar(facts.fn.unit, arr!.value);
        const element = v ? this.elementType(v.type) : [];
        return { start: open - 1, ...rootInfo(arr!.value), kind: v ? this.typeKind(element) : "unknown", typeName: typeNameOf(element) };
      }
      return { start: Math.max(open - 1, 0), root: null, rootKind: "other", kind: "unknown" };
    }
    return { start: p, root: null, rootKind: "other", kind: "unknown" };
  }

  /** The root name of an assignment's left side ending at `last` (`balances[a].x` → balances), or null. */
  private lhsRoot(last: number, start: number): { at: number; declared: boolean } | null {
    const tokens = this.tokens;
    let p = last;
    while (p >= start) {
      const t = tokens[p]!;
      if (isOp(t, "]")) {
        p = matchOpen(tokens, p) - 1;
        continue;
      }
      if (t.kind === "id") {
        if (isOp(tokens[p - 1], ".")) {
          p -= 2;
          continue;
        }
        const before = tokens[p - 1];
        const declared = before !== undefined && ((before.kind === "id" && (ELEMENTARY.test(before.value) || LOCATIONS.has(before.value) || before.value === "payable" || this.isTypeName(before.value))) || isOp(before, "]"));
        return { at: p, declared };
      }
      return null;
    }
    return null;
  }

  private readBody(facts: Facts, exprBrace: ReadonlySet<number>): void {
    const tokens = this.tokens;
    const { start, end, fn } = facts;
    const unit = fn.unit;
    const isStateName = (name: string) => {
      const local = facts.locals.get(name);
      if (local !== undefined) return local.location === "storage";
      if (facts.params.has(name)) return fn.params.find((p) => p.name === name)?.location === "storage";
      const v = this.stateVar(unit, name);
      return v !== undefined && !v.constant;
    };
    const write = (rootAt: number, opAt: number) => {
      const name = tokens[rootAt]!.value;
      if (isStateName(name)) facts.writes.push({ at: opAt, name, line: tokens[opAt]!.line });
    };
    for (let k = start; k < end; k++) {
      if (facts.inAsm(k)) continue;
      const t = tokens[k]!;
      if (t.kind === "id") {
        if (t.value === "emit") facts.hasEmit = true;
        if (ACCESS_CALL.test(t.value) && isOp(tokens[k + 1], "(")) facts.hasAccessCall = true;
        if (isOp(tokens[k + 1], "(") && !isOp(tokens[k - 1], ".") && !KEYWORDS.has(t.value)) facts.internalCalls.add(t.value);
        if (t.value === "delete") {
          const r = k + 1;
          if (isId(tokens[r])) write(r, k);
          else if (isOp(tokens[r], "(") && isId(tokens[r + 1])) write(r + 1, k);
        }
        continue;
      }
      if (t.kind !== "op") continue;
      if (ASSIGN.has(t.value)) {
        if (isOp(tokens[k - 1], ")")) {
          // a tuple on the left: `(a, b) = …` or `(bool ok, ) = …`
          const open = matchOpen(tokens, k - 1);
          const head = tokens[open - 1];
          if (open >= start && (head === undefined || head.kind === "op")) {
            let from = open + 1;
            for (let j = open + 1; j <= k - 1; j++) {
              if (j === k - 1 || isOp(tokens[j], ",")) {
                if (j - 1 >= from) {
                  const r = this.lhsRoot(j - 1, from);
                  if (r !== null && !r.declared) write(r.at, k);
                }
                from = j + 1;
              } else if (tokens[j]!.kind === "op" && (tokens[j]!.value === "(" || tokens[j]!.value === "[")) j = matchClose(tokens, j);
            }
          }
          continue;
        }
        const r = this.lhsRoot(k - 1, start);
        if (r !== null && !r.declared) write(r.at, k);
        continue;
      }
      if (t.value === "++" || t.value === "--") {
        const prev = tokens[k - 1];
        if (prev !== undefined && (prev.kind === "id" || isOp(prev, "]"))) {
          const r = this.lhsRoot(k - 1, start);
          if (r !== null) write(r.at, k);
        } else if (isId(tokens[k + 1])) write(k + 1, k);
        continue;
      }
      if (t.value === "." && isId(tokens[k + 1])) {
        const member = tokens[k + 1]!.value;
        let open = k + 2;
        let withValue = false;
        if (isOp(tokens[open], "{") && exprBrace.has(open)) {
          const close = matchClose(tokens, open);
          for (let j = open + 1; j < close; j++) if (isId(tokens[j], "value") && isOp(tokens[j + 1], ":")) withValue = true;
          open = close + 1;
        }
        if (!isOp(tokens[open], "(")) continue;
        const close = matchClose(tokens, open);
        if ((member === "push" || member === "pop") && !withValue) {
          const r = this.lhsRoot(k - 1, start);
          if (r !== null) write(r.at, k);
          continue;
        }
        const args = close > open + 1 ? splitTop(tokens, open + 1, close) : 0;
        const base = this.baseOf(facts, k);
        let kind: Interaction["kind"] | null = null;
        if (member === "call") kind = "lowlevel";
        else if (member === "delegatecall" || member === "functionDelegateCall") kind = "delegate";
        else if (member === "staticcall") kind = "static";
        else if (member === "send" || (member === "transfer" && args === 1)) kind = base.kind === "address" || base.kind === "unknown" ? "native" : "external";
        else if (base.kind === "this" || base.kind === "super" || base.kind === "static" || base.kind === "container" || base.kind === "value") kind = null;
        else if (EXTERNAL_LIBRARY_CALLS.has(member)) kind = "external";
        else if (base.kind === "contract") kind = "external";
        // a view or pure function (or a public variable's getter) is called with STATICCALL: it cannot re-enter
        if (kind === "external" && base.typeName !== undefined && this.isReadOnlyMember(base.typeName, member)) kind = "static";
        // a contract this function has just created runs our own code
        if (kind === "external" && base.rootKind === "local" && base.root !== null && facts.locals.get(base.root)?.fresh === true) kind = null;
        if (member === "sendValue" || member === "functionCallWithValue") withValue = true;
        if (kind !== null) facts.interactions.push({ at: k, end: close, member, kind, withValue, baseStart: base.start, root: base.root, rootKind: base.rootKind, line: t.line });
      }
    }
  }

  /** True when the project declares `member` of `typeName` (or its bases) as view or pure functions only, or as a public variable. */
  private isReadOnlyMember(typeName: string, member: string): boolean {
    let found = false;
    for (const unit of this.project.units.get(typeName) ?? []) {
      for (const u of this.lineage(unit)) {
        for (const fn of u.functions) {
          if (fn.name !== member) continue;
          if (fn.mutability !== "view" && fn.mutability !== "pure") return false;
          found = true;
        }
        if (u.stateVars.has(member)) found = true;
      }
    }
    return found;
  }

  /** Sets `referencesSender` and `checksSender` from the statements of the body. */
  private readSender(facts: Facts): void {
    const tokens = this.tokens;
    for (const [s, e] of facts.statements) {
      let sender = false;
      let condition = false;
      for (let k = s; k < e; k++) {
        if (facts.inAsm(k)) continue;
        const t = tokens[k]!;
        if ((isId(t, "msg") && isOp(tokens[k + 1], ".") && isId(tokens[k + 2], "sender")) || isId(t, "_msgSender") || (isId(t, "tx") && isOp(tokens[k + 1], ".") && isId(tokens[k + 2], "origin"))) sender = true;
        if ((t.kind === "id" && ["require", "assert", "if", "while", "revert"].includes(t.value)) || (t.kind === "op" && (t.value === "==" || t.value === "!="))) condition = true;
      }
      if (sender && !isId(tokens[s], "emit")) facts.referencesSender = true;
      if (sender && condition) facts.checksSender = true;
    }
  }

  // ------------------------------------------------------------ helpers of the checks

  private writesState(fn: FunctionInfo, depth = 0): boolean {
    const memo = this.writesMemo.get(fn);
    if (memo !== undefined) return memo;
    const facts = this.factsOf(fn);
    if (facts === null) return false;
    this.writesMemo.set(fn, false); // cycles: assume no write while visiting
    let writes = facts.writes.length > 0 || [...facts.internalCalls].some((n) => KNOWN_WRITERS.has(n));
    if (!writes && depth < 8) {
      outer: for (const u of this.lineage(fn.unit)) {
        for (const other of u.functions) {
          if (other === fn || !facts.internalCalls.has(other.name) || other.body === null) continue;
          const checker = this.checkerFor(other);
          if (checker.writesState(other, depth + 1)) {
            writes = true;
            break outer;
          }
        }
      }
    }
    this.writesMemo.set(fn, writes);
    return writes;
  }

  /** A function of another file is read with that file's tokens. */
  private readonly others = new Map<ParsedSource, Checker>();
  private checkerFor(fn: FunctionInfo): Checker {
    const parsed = this.ownerOf(fn);
    if (parsed === this.source.parsed || parsed === null) return this;
    let c = this.others.get(parsed);
    if (c === undefined) {
      c = new Checker(this.project, { path: "", parsed });
      this.others.set(parsed, c);
    }
    return c;
  }

  private static owners = new WeakMap<UnitInfo, ParsedSource>();
  static register(parsed: ParsedSource): void {
    for (const unit of parsed.units) Checker.owners.set(unit, parsed);
  }
  private ownerOf(fn: FunctionInfo): ParsedSource | null {
    return Checker.owners.get(fn.unit) ?? null;
  }

  private movesFunds(facts: Facts): boolean {
    return facts.interactions.some((i) => i.kind === "native" || i.withValue || TOKEN_MOVES.has(i.member) || (i.member === "transfer" && i.kind === "external") || i.kind === "delegate") || this.hasSelfdestruct(facts);
  }

  private hasSelfdestruct(facts: Facts): boolean {
    for (let k = facts.start; k < facts.end; k++) if ((isId(this.tokens[k], "selfdestruct") || isId(this.tokens[k], "suicide")) && isOp(this.tokens[k + 1], "(")) return true;
    return false;
  }

  /** True when a body checks the caller itself, or calls a function of the project that does (two levels), or an unresolved `_only…`, `_check…` function. */
  private checksCaller(facts: Facts, depth = 0): boolean {
    if (facts.checksSender || facts.hasAccessCall) return true;
    if (depth >= 2) return false;
    for (const name of facts.internalCalls) {
      let resolved = false;
      for (const u of this.lineage(facts.fn.unit)) {
        for (const callee of u.functions) {
          if (callee.name !== name || callee === facts.fn || callee.body === null) continue;
          resolved = true;
          const checker = this.checkerFor(callee);
          const calleeFacts = checker.factsOf(callee);
          if (calleeFacts !== null && checker.checksCaller(calleeFacts, depth + 1)) return true;
        }
      }
      if (!resolved && /^_(?:only|check|require|auth|assert)/i.test(name) && !GUARD_MODIFIER.test(name)) return true;
    }
    return false;
  }

  /** An access modifier: one of the project whose body checks the caller, or a known name. */
  private isProtected(fn: FunctionInfo): boolean {
    for (const name of fn.modifiers) {
      const mod = this.modifierOf(fn.unit, name);
      if (mod !== undefined) {
        // a modifier of the project is judged by its body only: one named onlyOwner that checks nothing protects nothing
        const checker = this.checkerFor(mod);
        const facts = checker.factsOf(mod);
        if (facts !== null && checker.checksCaller(facts)) return true;
        continue;
      }
      if (ACCESS_MODIFIER.test(name) && !GUARD_MODIFIER.test(name)) return true;
    }
    return false;
  }

  private isPublic(fn: FunctionInfo, oldDefault: boolean): boolean {
    return fn.visibility === "public" || fn.visibility === "external" || (fn.visibility === null && fn.kind === "function" && oldDefault);
  }

  private statementOf(facts: Facts, index: number): [number, number] {
    for (const s of facts.statements) if (index >= s[0] && index < s[1]) return s;
    return [index, index + 1];
  }

  private add(fn: FunctionInfo | null, id: CheckId, line: number, explanation: string, fix: string, severity: Severity = CHECKS[id].severity, unit: UnitInfo | null = fn?.unit ?? null): void {
    const raw = this.source.parsed.maskedLines[line - 1] ?? "";
    const flat = raw.replace(/\s+/g, " ").trim();
    const code = Array.from(flat).length > 160 ? `${Array.from(flat).slice(0, 159).join("")}…` : flat;
    this.findings.push({ id, severity, file: this.source.path, line, contract: unit === null || unit.kind === "file" ? null : unit.name, function: fn === null ? null : fn.kind === "function" || fn.kind === "modifier" ? fn.name : fn.kind, explanation, fix, code });
  }

  // ------------------------------------------------------------ the checks

  run(): Finding[] {
    const parsed = this.source.parsed;
    const version = parsed.pragmas[0] ? readPragma(parsed.pragmas[0].text) : null;
    this.checkPragma(version);
    const oldDefault = version !== null && compare(version.lowest, [0, 5, 0]) < 0;
    for (const unit of parsed.units) {
      if (unit.kind === "interface") continue;
      const bodies = [...unit.functions, ...unit.modifiers.values()].filter((f) => f.body !== null);
      for (const fn of bodies) {
        const facts = this.factsOf(fn);
        if (facts === null) continue;
        this.checkTxOrigin(facts);
        this.checkRandomness(facts);
        this.checkUncheckedCalls(facts);
        this.checkDelegatecall(facts, oldDefault);
        this.checkSelfdestruct(facts, oldDefault);
        this.checkUncheckedBlocks(facts);
        if (version !== null && compare(version.lowest, [0, 8, 0]) < 0) this.checkOldArithmetic(facts, version.text);
        if (version !== null && compare(version.lowest, [0, 5, 0]) < 0) this.checkUninitializedStorage(facts);
        if (fn.kind === "modifier" || unit.kind === "library") continue;
        this.checkReentrancy(facts);
        this.checkAccessControl(facts, oldDefault);
        this.checkMissingEvent(facts, oldDefault, version);
      }
    }
    this.checkAddresses();
    return this.findings;
  }

  private checkPragma(version: PragmaVersion | null): void {
    const parsed = this.source.parsed;
    const first = parsed.pragmas[0];
    if (first === undefined) {
      if (parsed.units.length > 0) this.add(null, "missing-pragma", parsed.units[0]!.line, "This file has no pragma solidity: any compiler version may build it.", "Add an exact pragma, such as pragma solidity 0.8.28;", "info", null);
      return;
    }
    if (version === null) return;
    if (version.floating) this.add(null, "floating-pragma", first.line, `The pragma (${version.text}) lets the file be built by several compiler versions, so the deployed bytecode depends on the build machine.`, "Pin the exact version the contract was tested with, such as pragma solidity 0.8.28;", "low", null);
    if (compare(version.lowest, [0, 8, 0]) < 0) this.add(null, "old-compiler", first.line, `The pragma (${version.text}) allows compilers older than 0.8.0, which have no built-in overflow and underflow checks.`, "Move to a 0.8 compiler, or use SafeMath for every operation, and pin the version.", "medium", null);
  }

  private checkTxOrigin(facts: Facts): void {
    const tokens = this.tokens;
    const seen = new Set<number>();
    for (let k = facts.start; k < facts.end; k++) {
      if (!(isId(tokens[k], "tx") && isOp(tokens[k + 1], ".") && isId(tokens[k + 2], "origin")) || facts.inAsm(k)) continue;
      const [s, e] = this.statementOf(facts, k);
      if (seen.has(s)) continue;
      const isSender = (i: number) => isId(tokens[i], "msg") && isOp(tokens[i + 1], ".") && isId(tokens[i + 2], "sender");
      const cmpAfter = isOp(tokens[k + 3], "==") || isOp(tokens[k + 3], "!=");
      const cmpBefore = isOp(tokens[k - 1], "==") || isOp(tokens[k - 1], "!=");
      if ((cmpAfter && isSender(k + 4)) || (cmpBefore && isSender(k - 4))) {
        seen.add(s);
        this.add(facts.fn, "tx-origin-eoa-only", tokens[k]!.line, "tx.origin is compared with msg.sender: contracts, smart accounts and EIP-7702 wallets cannot call this, and it does not stop a re-entering call.", "Do not rely on it to exclude contracts; if it guards against reentrancy, use a reentrancy guard.");
        continue;
      }
      const words = tokens.slice(s, e);
      const inCondition = cmpAfter || cmpBefore || words.some((w) => (w.kind === "id" && (w.value === "require" || w.value === "assert" || w.value === "if" || w.value === "while")) || (w.kind === "op" && (w.value === "==" || w.value === "!=")));
      if (!inCondition) continue;
      seen.add(s);
      this.add(facts.fn, "tx-origin-auth", tokens[k]!.line, "tx.origin decides who may act: a contract the owner is lured into calling can pass this check (phishing).", "Use msg.sender for authorization.");
    }
  }

  private checkRandomness(facts: Facts): void {
    const tokens = this.tokens;
    for (const [s, e] of facts.statements) {
      let source: number | null = null;
      let mixes = false;
      for (let k = s; k < e; k++) {
        if (facts.inAsm(k)) continue;
        const t = tokens[k]!;
        if (isId(t, "block") && isOp(tokens[k + 1], ".") && isId(tokens[k + 2]) && ["timestamp", "number", "difficulty", "prevrandao", "coinbase", "gaslimit"].includes(tokens[k + 2]!.value)) source ??= k;
        else if (isId(t, "blockhash") || (isId(t, "block") && isOp(tokens[k + 1], ".") && isId(tokens[k + 2], "blockhash"))) source ??= k;
        else if (isId(t, "now") && !facts.locals.has("now") && !facts.params.has("now") && !this.stateVar(facts.fn.unit, "now")) source ??= k;
        if ((t.kind === "id" && (t.value === "keccak256" || t.value === "sha3" || t.value === "sha256")) || isOp(t, "%")) mixes = true;
      }
      if (source === null || !mixes) continue;
      this.add(facts.fn, "weak-randomness", tokens[source]!.line, "A block value feeds a hash or a modulo, the shape of an on-chain random number: validators can steer it and callers can predict it.", "Use a verifiable random source (a VRF) or a commit-reveal scheme.");
    }
  }

  private checkUncheckedCalls(facts: Facts): void {
    const tokens = this.tokens;
    for (const call of facts.interactions) {
      if (!["call", "delegatecall", "staticcall", "send"].includes(call.member)) continue;
      const [s, e] = this.statementOf(facts, call.at);
      const before = tokens.slice(s, call.baseStart);
      if (before.some((w) => (w.kind === "id" && ["require", "assert", "if", "while", "return", "revert"].includes(w.value)) || (w.kind === "op" && ["!", "&&", "||", "==", "!=", "?"].includes(w.value)))) continue;
      const eq = before.findIndex((w) => isOp(w, "="));
      if (eq !== -1) {
        // stored: is the success flag read later?
        let name: string | null = null;
        if (isOp(tokens[s], "(")) {
          const close = matchClose(tokens, s);
          let firstEnd = s + 1;
          while (firstEnd < close && !isOp(tokens[firstEnd], ",")) firstEnd++;
          const last = tokens[firstEnd - 1];
          if (firstEnd - 1 > s && last !== undefined && last.kind === "id") name = last.value;
        } else {
          const last = tokens[s + eq - 1];
          if (last !== undefined && last.kind === "id") name = last.value;
        }
        if (name !== null) {
          let used = false;
          for (let k = e; k < facts.end; k++) if (isId(tokens[k], name)) used = true;
          if (used) continue;
        }
      }
      const what = call.member === "send" ? "send" : `a low-level ${call.member}`;
      this.add(facts.fn, "unchecked-call", call.line, `The result of ${what} is not checked: when it fails, the function goes on as if it had succeeded.`, "Check the returned flag (require(ok)) or revert when it is false.");
    }
  }

  private checkDelegatecall(facts: Facts, oldDefault: boolean): void {
    for (const call of facts.interactions) {
      if (call.kind !== "delegate") continue;
      let controlled = call.rootKind === "param" || call.rootKind === "sender";
      let how = call.rootKind === "param" ? `its target comes from the parameter ${call.root}` : "its target is the caller";
      if (!controlled && call.rootKind === "state" && call.root !== null) {
        const setter = this.unprotectedSetter(facts.fn.unit, call.root, oldDefault);
        if (setter !== null) {
          controlled = true;
          how = `its target ${call.root} can be changed by anyone through ${setter}`;
        }
      }
      if (controlled) this.add(facts.fn, "delegatecall-controlled", call.line, `delegatecall runs another contract's code with this contract's storage and balance, and ${how}.`, "Delegate only to a fixed or owner-approved implementation; never to an address a caller passes.");
      else this.add(facts.fn, "delegatecall-target", call.line, "delegatecall runs another contract's code with this contract's storage and balance.", "Make sure the target is fixed or set by the owner only, and its storage layout matches.");
    }
  }

  /** The name of a public function with no access control that writes `name`, or null. */
  private unprotectedSetter(unit: UnitInfo, name: string, oldDefault: boolean): string | null {
    for (const u of this.lineage(unit)) {
      for (const fn of u.functions) {
        if (fn.kind !== "function" || !this.isPublic(fn, oldDefault) || this.isProtected(fn)) continue;
        const facts = this.checkerFor(fn).factsOf(fn);
        if (facts !== null && !this.checkerFor(fn).checksCaller(facts) && facts.writes.some((w) => w.name === name)) return fn.name;
      }
    }
    return null;
  }

  private checkSelfdestruct(facts: Facts, oldDefault: boolean): void {
    const tokens = this.tokens;
    for (let k = facts.start; k < facts.end; k++) {
      if (!((isId(tokens[k], "selfdestruct") || isId(tokens[k], "suicide")) && isOp(tokens[k + 1], "(")) || facts.inAsm(k)) continue;
      const open = facts.fn.kind !== "modifier" && this.isPublic(facts.fn, oldDefault) && !this.isProtected(facts.fn) && !this.checksCaller(facts);
      this.add(facts.fn, "selfdestruct", tokens[k]!.line, open ? "selfdestruct can be reached by any caller: anyone can send the contract's whole balance away." : "selfdestruct is deprecated (0.8.18); since the Cancun upgrade it only sends the balance and no longer removes the code.", "Remove selfdestruct; use a pausable or withdrawable design instead.", open ? "high" : "medium");
    }
  }

  private checkUncheckedBlocks(facts: Facts): void {
    const tokens = this.tokens;
    for (let k = facts.start; k < facts.end; k++) {
      if (!(isId(tokens[k], "unchecked") && isOp(tokens[k + 1], "{"))) continue;
      const close = matchClose(tokens, k + 1);
      const inner = tokens.slice(k + 2, close).filter((t) => !isOp(t, ";"));
      const counterOnly = inner.length > 0 && inner.length <= 6 && inner.every((t) => t.kind === "id" || isOp(t, "++") || isOp(t, "--"));
      if (counterOnly) this.add(facts.fn, "unchecked-block", tokens[k]!.line, "An unchecked block steps a counter without overflow checks.", "Fine for a loop counter bounded by a length; keep it that small.", "info");
      else this.add(facts.fn, "unchecked-block", tokens[k]!.line, "An unchecked block turns off overflow and underflow checks for the arithmetic inside it.", "Keep only arithmetic proven not to overflow inside unchecked blocks, with a comment saying why.", "low");
      k = close;
    }
  }

  private checkOldArithmetic(facts: Facts, pragma: string): void {
    const tokens = this.tokens;
    let count = 0;
    let firstLine = 0;
    const forHeaders: Array<[number, number]> = [];
    for (let k = facts.start; k < facts.end; k++) if (isId(tokens[k], "for") && isOp(tokens[k + 1], "(")) forHeaders.push([k + 1, matchClose(tokens, k + 1)]);
    for (let k = facts.start; k < facts.end; k++) {
      const t = tokens[k]!;
      if (t.kind !== "op" || facts.inAsm(k)) continue;
      if (!["+", "-", "*", "**", "+=", "-=", "*=", "++", "--"].includes(t.value)) continue;
      if ((t.value === "++" || t.value === "--") && forHeaders.some(([a, b]) => k > a && k < b)) continue;
      const prev = tokens[k - 1];
      const next = tokens[k + 1];
      if (t.value === "-" && (prev === undefined || (prev.kind === "op" && prev.value !== ")" && prev.value !== "]") || isId(prev, "return"))) continue; // unary minus
      if (prev?.kind === "num" && next?.kind === "num") continue; // constants
      count++;
      if (firstLine === 0) firstLine = t.line;
    }
    if (count === 0) return;
    const name = facts.fn.kind === "function" || facts.fn.kind === "modifier" ? facts.fn.name : facts.fn.kind;
    this.add(facts.fn, "arithmetic-no-overflow-check", firstLine, `${name} has ${count} arithmetic operation${count === 1 ? "" : "s"} that may wrap around silently: the pragma (${pragma}) allows compilers without overflow checks.`, "Build with a 0.8 compiler, or use SafeMath (add, sub, mul) for each operation.");
  }

  private checkUninitializedStorage(facts: Facts): void {
    for (const decl of facts.decls) {
      if (decl.initialized) continue;
      const typeName = decl.type.filter((t) => t !== ".").at(-1) ?? "";
      const complex = decl.type[0] === "mapping" || decl.type.includes("[") || this.project.valueTypes.has(typeName);
      if (decl.location === "storage" || (decl.location === null && complex)) {
        this.add(facts.fn, "uninitialized-storage", decl.line, `The local ${decl.name} is an uninitialized storage pointer: it points at storage slot 0, so writing to it overwrites the first state variables.`, "Declare it memory, or point it at a storage variable when it is declared.");
      }
    }
  }

  private checkReentrancy(facts: Facts): void {
    const fn = facts.fn;
    if (fn.kind === "constructor" || fn.mutability === "view" || fn.mutability === "pure") return;
    if (fn.modifiers.some((m) => GUARD_MODIFIER.test(m))) return;
    const rank = (i: Interaction) => (i.kind === "lowlevel" || i.kind === "delegate" ? 0 : i.kind === "external" ? 1 : i.kind === "native" ? 2 : 3);
    let best: { call: Interaction; write: StateWrite } | null = null;
    for (const call of facts.interactions) {
      if (call.kind === "static") continue;
      const write = facts.writes.find((w) => w.at > call.end);
      if (write === undefined) continue;
      if (best === null || rank(call) < rank(best.call)) best = { call, write };
    }
    if (best === null) return;
    const { call, write } = best;
    const severity: Severity = rank(call) === 0 ? "high" : rank(call) === 1 ? "medium" : "low";
    const what = call.kind === "lowlevel" ? `a low-level call${call.withValue ? " that sends value" : ""}` : call.kind === "delegate" ? "a delegatecall" : call.kind === "native" ? `${call.member} (2,300 gas)` : `an external call (${call.member})`;
    this.add(fn, "reentrancy", call.line, `${what} happens before ${write.name} is updated (line ${write.line}): a re-entering call would still see the old value.`, "Update the state before the call (checks-effects-interactions) or add a reentrancy guard (nonReentrant).", severity);
  }

  private checkAccessControl(facts: Facts, oldDefault: boolean): void {
    const fn = facts.fn;
    if (fn.kind !== "function" || !this.isPublic(fn, oldDefault) || fn.mutability === "view" || fn.mutability === "pure" || fn.unit.kind === "file") return;
    if (this.isProtected(fn) || facts.referencesSender || this.checksCaller(facts)) return;
    const writes = this.writesState(fn);
    const moves = this.movesFunds(facts);
    if (!writes && !moves) return;
    const direct = [...new Set(facts.writes.map((w) => w.name))];
    const does = moves && writes ? "moves funds and writes state" : moves ? "moves funds" : direct.length > 0 ? `writes ${direct.slice(0, 3).join(", ")}` : "writes state";
    this.add(fn, "missing-access-control", fn.line, `${fn.name} is ${fn.visibility ?? "public"} and ${does}, with no access modifier and no msg.sender check: anyone can call it (to review).`, "If only an owner or a role may call it, add a modifier such as onlyOwner; otherwise note why it is open.");
  }

  private checkMissingEvent(facts: Facts, oldDefault: boolean, version: PragmaVersion | null): void {
    const fn = facts.fn;
    if (fn.kind !== "function" || !this.isPublic(fn, oldDefault) || facts.hasEmit) return;
    if (version !== null && compare(version.lowest, [0, 4, 21]) < 0) return; // events had no emit keyword
    const changed = [...new Set(facts.writes.map((w) => w.name).filter((n) => OWNERSHIP_OR_FEE.test(n)))];
    if (changed.length === 0) return;
    this.add(fn, "missing-event", fn.line, `${fn.name} changes ${changed.join(", ")} without emitting an event: off-chain monitors and users cannot see the change.`, "Emit an event with the old and the new value.");
  }

  private checkAddresses(): void {
    const seen = new Set<string>();
    const tokens = this.tokens;
    for (const t of tokens) {
      if (t.kind !== "num" || !/^0x[0-9a-fA-F]{40}$/.test(t.value) || /^0x0{40}$/.test(t.value)) continue;
      const key = t.value.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      let unit: UnitInfo | null = null;
      for (const u of this.source.parsed.units) if (u.kind !== "file" && u.line <= t.line) unit = u;
      this.add(null, "hardcoded-address", t.line, `The address ${t.value} is written in the code: it differs between networks and cannot be changed after deployment.`, "Pass it to the constructor (immutable), and check it on every network you deploy to.", "info", unit);
    }
  }
}

/** The name of a contract type (`IERC20`, `Lib.IPool` → IPool), or undefined for any other type. */
function typeNameOf(type: readonly string[]): string | undefined {
  if (type.length === 0 || type[0] === "mapping" || type.includes("[")) return undefined;
  const name = type.filter((t) => t !== "." && t !== "payable").at(-1);
  return name !== undefined && !ELEMENTARY.test(name) ? name : undefined;
}

/** How many arguments between `[start, end)` (commas at depth 0, plus one). */
function splitTop(tokens: readonly Token[], start: number, end: number): number {
  let count = 1;
  for (let k = start; k < end; k++) {
    const t = tokens[k]!;
    if (t.kind === "op" && (t.value === "(" || t.value === "[" || t.value === "{")) k = matchClose(tokens, k);
    else if (isOp(t, ",")) count++;
  }
  return count;
}

// ---------------------------------------------------------------- the pragma

export type PragmaVersion = { text: string; lowest: [number, number, number]; floating: boolean };

/** The last release of each old minor version: `>0.7.6` means 0.8.0 or later. */
const LAST_PATCH: Readonly<Record<string, number>> = { "0.4": 26, "0.5": 17, "0.6": 12, "0.7": 6 };

export function compare(a: readonly number[], b: readonly number[]): number {
  for (let k = 0; k < 3; k++) if ((a[k] ?? 0) !== (b[k] ?? 0)) return (a[k] ?? 0) - (b[k] ?? 0);
  return 0;
}

/** Reads a `pragma solidity` constraint: the lowest version it allows and whether it allows more than one. */
export function readPragma(text: string): PragmaVersion | null {
  const sets = text.split("||").map((s) => s.trim()).filter((s) => s !== "");
  if (sets.length === 0) return null;
  let lowest: [number, number, number] | null = null;
  let floating = sets.length > 1;
  for (const set of sets) {
    const comparators = set.replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1").split(/\s+/).filter((c) => c !== "");
    let low: [number, number, number] = [0, 0, 0];
    if (comparators.length !== 1) floating = true;
    for (const c of comparators) {
      const m = /^(>=|<=|>|<|=|\^|~)?v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/.exec(c);
      if (m === null) {
        floating = true;
        continue;
      }
      const op = m[1] ?? "";
      const parts = [m[2], m[3], m[4]];
      const wild = parts.some((p) => p === undefined || /[xX*]/.test(p));
      const v: [number, number, number] = [Number(/\d+/.test(m[2] ?? "") ? m[2] : 0), Number(/^\d+$/.test(m[3] ?? "") ? m[3] : 0), Number(/^\d+$/.test(m[4] ?? "") ? m[4] : 0)];
      if (op === "" || op === "=") {
        if (wild) floating = true;
        if (compare(v, low) > 0) low = v;
      } else if (op === "^" || op === "~" || op === ">=") {
        floating = true;
        if (compare(v, low) > 0) low = v;
      } else if (op === ">") {
        floating = true;
        const last = LAST_PATCH[`${v[0]}.${v[1]}`];
        const next: [number, number, number] = last !== undefined && v[2] >= last ? [v[0], v[1] + 1, 0] : [v[0], v[1], v[2] + 1];
        if (compare(next, low) > 0) low = next;
      } else floating = true; // < and <= only bound from above
    }
    if (lowest === null || compare(low, lowest) < 0) lowest = low;
  }
  return { text: text.replace(/\s+/g, " ").trim(), lowest: lowest ?? [0, 0, 0], floating };
}
