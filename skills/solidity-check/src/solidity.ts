/**
 * A light reader of Solidity: a tokenizer and a structural parser, enough for pattern checks.
 *
 * - The tokenizer removes the comments (`//`, `/* *\/`, NatSpec) and keeps string literals as
 *   tokens **without their text**, so a commented line or a word in a string is never read as code.
 *   `pragma … ;` is one token, as solc's own scanner reads it.
 * - The parser finds the contracts, interfaces and libraries, their bases, state variables,
 *   modifiers and functions (header, parameters, body as a token range), the structs and enums.
 *
 * It is not a compiler: it never rejects code, it reads what it recognises and steps over the rest.
 * Pure and synchronous: no file, no clock, no randomness.
 */

export type TokenKind = "id" | "num" | "str" | "op" | "pragma";

export type Token = { kind: TokenKind; value: string; line: number };

export type Lexed = { tokens: Token[] };

const OPERATORS = [">>>=", "<<=", ">>=", ">>>", "...", "**", "==", "!=", "<=", ">=", "&&", "||", "++", "--", "+=", "-=", "*=", "/=", "%=", "|=", "&=", "^=", "<<", ">>", "=>", "->", ":="];
const OPERATOR_START = new Set(OPERATORS.map((o) => o.charCodeAt(0)));

const isIdStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
const isIdPart = (c: number) => isIdStart(c) || (c >= 48 && c <= 57);
const isDigit = (c: number) => c >= 48 && c <= 57;

/** The end of a string literal opened at `i` (after its closing quote, or at the line break: a string never spans lines). */
function stringEnd(source: string, i: number): number {
  const quote = source.charCodeAt(i);
  let end = i + 1;
  while (end < source.length) {
    const d = source.charCodeAt(end);
    if (d === 92) {
      end += 2;
      continue;
    }
    if (d === quote) return end + 1;
    if (d === 10 || d === 13) return end;
    end++;
  }
  return source.length;
}

/**
 * The source by line (line 1 at index 0), with the comments blanked and the string contents
 * shortened to `…`: what a finding quotes, so no comment or string text of the code reaches the report.
 */
export function maskLines(source: string): string[] {
  const out: string[] = [];
  const n = source.length;
  let i = 0;
  let from = 0;
  while (i < n) {
    const c = source.charCodeAt(i);
    if (c === 47 && (source.charCodeAt(i + 1) === 47 || source.charCodeAt(i + 1) === 42)) {
      let end: number;
      if (source.charCodeAt(i + 1) === 47) {
        end = i + 2;
        while (end < n && source.charCodeAt(end) !== 10 && source.charCodeAt(end) !== 13) end++;
      } else {
        const close = source.indexOf("*/", i + 2);
        end = close === -1 ? n : close + 2;
      }
      out.push(source.slice(from, i), source.slice(i, end).replace(/[^\r\n]/g, " "));
      from = i = end;
      continue;
    }
    if (c === 34 || c === 39) {
      const end = stringEnd(source, i);
      const q = String.fromCharCode(c);
      out.push(source.slice(from, i), `${q}…${q}`);
      from = i = end;
      continue;
    }
    i++;
  }
  out.push(source.slice(from));
  return out.join("").split(/\r\n|\r|\n/);
}

/** Tokenizes a Solidity source. Never throws: an unterminated comment or string ends at the end of the text (or line). */
export function tokenize(source: string): Lexed {
  const tokens: Token[] = [];
  const n = source.length;
  let i = 0;
  let line = 1;
  const countLines = (start: number, end: number) => {
    for (let k = start; k < end; k++) {
      const c = source.charCodeAt(k);
      if (c === 10 || (c === 13 && source.charCodeAt(k + 1) !== 10)) line++;
    }
  };

  while (i < n) {
    const c = source.charCodeAt(i);
    // whitespace
    if (c === 10 || c === 13 || c === 32 || c === 9 || c === 12 || c === 11 || c === 0xfeff || c === 0xa0) {
      if (c === 10 || (c === 13 && source.charCodeAt(i + 1) !== 10)) line++;
      i++;
      continue;
    }
    // comments
    if (c === 47 && source.charCodeAt(i + 1) === 47) {
      let end = i + 2;
      while (end < n && source.charCodeAt(end) !== 10 && source.charCodeAt(end) !== 13) end++;
      i = end;
      continue;
    }
    if (c === 47 && source.charCodeAt(i + 1) === 42) {
      const close = source.indexOf("*/", i + 2);
      const end = close === -1 ? n : close + 2;
      countLines(i, end);
      i = end;
      continue;
    }
    // strings (and hex"…", unicode"…" through the identifier branch below)
    if (c === 34 || c === 39) {
      tokens.push({ kind: "str", value: "", line });
      i = stringEnd(source, i);
      continue;
    }
    if (isIdStart(c)) {
      let end = i + 1;
      while (end < n && isIdPart(source.charCodeAt(end))) end++;
      const word = source.slice(i, end);
      const next = source.charCodeAt(end);
      if ((word === "hex" || word === "unicode") && (next === 34 || next === 39)) {
        i = end; // the string branch reads the literal
        continue;
      }
      if (word === "pragma") {
        const semi = source.indexOf(";", end);
        const stop = semi === -1 ? n : semi;
        const text = source.slice(end, stop).replace(/\/\/[^\n\r]*|\/\*[\s\S]*?\*\//g, " ").replace(/\s+/g, " ").trim();
        tokens.push({ kind: "pragma", value: text, line });
        countLines(i, stop);
        i = stop; // the `;` is read as an operator
        continue;
      }
      tokens.push({ kind: "id", value: word, line });
      i = end;
      continue;
    }
    if (isDigit(c) || (c === 46 && isDigit(source.charCodeAt(i + 1)))) {
      let end = i + 1;
      if (c === 48 && (source.charCodeAt(i + 1) === 120 || source.charCodeAt(i + 1) === 88)) {
        end = i + 2;
        while (end < n && /[0-9a-fA-F_]/.test(source[end] ?? "")) end++;
      } else {
        while (end < n && /[0-9_.]/.test(source[end] ?? "")) {
          if (source[end] === "." && !isDigit(source.charCodeAt(end + 1))) break;
          end++;
        }
        if (/[eE]/.test(source[end] ?? "") && /[-+0-9]/.test(source[end + 1] ?? "")) {
          end += 2;
          while (end < n && /[0-9_]/.test(source[end] ?? "")) end++;
        }
      }
      tokens.push({ kind: "num", value: source.slice(i, end), line });
      i = end;
      continue;
    }
    const op = OPERATOR_START.has(c) ? (OPERATORS.find((o) => source.startsWith(o, i)) ?? source[i] ?? "") : (source[i] ?? "");
    tokens.push({ kind: "op", value: op, line });
    i += op.length;
  }
  return { tokens };
}

// ---------------------------------------------------------------- structure

export type VarInfo = {
  name: string;
  /** The type's tokens (`mapping ( address => uint256 )`, `IERC20`, `address payable`, `uint256 [ ]`). */
  type: string[];
  line: number;
  location: "memory" | "storage" | "calldata" | null;
  constant: boolean;
};

export type FunctionKind = "function" | "constructor" | "fallback" | "receive" | "modifier";

export type FunctionInfo = {
  kind: FunctionKind;
  name: string;
  line: number;
  visibility: "public" | "external" | "internal" | "private" | null;
  mutability: "pure" | "view" | "payable" | null;
  /** The modifiers invoked in the header (base constructors of a constructor too). */
  modifiers: string[];
  params: VarInfo[];
  /** The body's tokens, between the braces: `[start, end)`; null without a body. */
  body: [number, number] | null;
  unit: UnitInfo;
};

export type UnitKind = "contract" | "abstract" | "interface" | "library" | "file";

export type UnitInfo = {
  kind: UnitKind;
  name: string;
  line: number;
  bases: string[];
  stateVars: Map<string, VarInfo>;
  functions: FunctionInfo[];
  modifiers: Map<string, FunctionInfo>;
};

export type ParsedSource = {
  tokens: Token[];
  /** Filled for the checked sources only (`maskLines`): the lines a finding quotes. */
  maskedLines: string[];
  pragmas: Array<{ text: string; line: number }>;
  units: UnitInfo[];
  /** Struct, enum and user-defined value type names declared here (types, not contracts). */
  valueTypes: Set<string>;
  /** True when the text holds Solidity declarations (a pragma, a contract, a library, an interface or a function). */
  looksLikeSolidity: boolean;
};

const CLOSERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };

/** The index of the token that closes the bracket at `open` (the last token when it is never closed). */
export function matchClose(tokens: readonly Token[], open: number): number {
  const opener = tokens[open]?.value ?? "";
  const closer = CLOSERS[opener];
  if (closer === undefined) return open;
  let depth = 0;
  for (let k = open; k < tokens.length; k++) {
    const v = tokens[k]!;
    if (v.kind !== "op") continue;
    if (v.value === opener) depth++;
    else if (v.value === closer) {
      depth--;
      if (depth === 0) return k;
    }
  }
  return tokens.length - 1;
}

/** The index of the bracket that opens the one closing at `close`, or -1. */
export function matchOpen(tokens: readonly Token[], close: number): number {
  const closer = tokens[close]?.value ?? "";
  const opener = closer === ")" ? "(" : closer === "]" ? "[" : closer === "}" ? "{" : "";
  if (opener === "") return -1;
  let depth = 0;
  for (let k = close; k >= 0; k--) {
    const v = tokens[k]!;
    if (v.kind !== "op") continue;
    if (v.value === closer) depth++;
    else if (v.value === opener) {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}

export const ELEMENTARY = /^(?:address|bool|string|bytes(?:[1-9]|[12][0-9]|3[0-2])?|byte|u?int(?:8|16|24|32|40|48|56|64|72|80|88|96|104|112|120|128|136|144|152|160|168|176|184|192|200|208|216|224|232|240|248|256)?|u?fixed(?:\d+x\d+)?|var)$/;
export const LOCATIONS = new Set(["memory", "storage", "calldata"]);
const VISIBILITIES = new Set(["public", "external", "internal", "private"]);
const STATE_VAR_WORDS = new Set(["public", "private", "internal", "external", "constant", "immutable", "override", "transient", "payable"]);
/** Words that are never a variable's name. */
export const KEYWORDS = new Set([
  "abstract", "after", "alias", "anonymous", "apply", "as", "assembly", "auto", "break", "case", "catch", "constant", "constructor", "continue",
  "contract", "default", "delete", "do", "else", "emit", "enum", "error", "event", "external", "fallback", "false", "final", "for", "function",
  "if", "immutable", "import", "indexed", "interface", "internal", "is", "let", "library", "mapping", "memory", "modifier", "new", "override",
  "payable", "pragma", "private", "public", "pure", "receive", "return", "returns", "revert", "storage", "calldata", "struct", "super", "this",
  "throw", "true", "try", "type", "unchecked", "using", "view", "virtual", "while", "transient",
]);

const isOp = (t: Token | undefined, value: string) => t !== undefined && t.kind === "op" && t.value === value;
const isId = (t: Token | undefined, value?: string) => t !== undefined && t.kind === "id" && (value === undefined || t.value === value);

/** The index after the next `;` at bracket depth 0 from `from` (or `limit`). */
function skipStatement(tokens: readonly Token[], from: number, limit: number): number {
  let k = from;
  while (k < limit) {
    const t = tokens[k]!;
    if (t.kind === "op" && (t.value === "(" || t.value === "[" || t.value === "{")) {
      k = matchClose(tokens, k) + 1;
      continue;
    }
    if (isOp(t, ";")) return k + 1;
    if (isOp(t, "}")) return k; // never run past the end of the enclosing block
    k++;
  }
  return limit;
}

/** Splits `[start, end)` at the commas of depth 0. */
function splitCommas(tokens: readonly Token[], start: number, end: number): Array<[number, number]> {
  const parts: Array<[number, number]> = [];
  let from = start;
  let k = start;
  while (k < end) {
    const t = tokens[k]!;
    if (t.kind === "op" && (t.value === "(" || t.value === "[" || t.value === "{")) {
      k = matchClose(tokens, k) + 1;
      continue;
    }
    if (isOp(t, ",")) {
      parts.push([from, k]);
      from = k + 1;
    }
    k++;
  }
  if (end > from || parts.length > 0) parts.push([from, end]);
  return parts;
}

/** A parameter or a declaration: `type [location] [name]`. */
function readVar(tokens: readonly Token[], start: number, end: number): VarInfo | null {
  if (end <= start) return null;
  let last = end - 1;
  let name = "";
  const lastToken = tokens[last]!;
  if (lastToken.kind === "id" && !KEYWORDS.has(lastToken.value) && !ELEMENTARY.test(lastToken.value) && last > start) {
    name = lastToken.value;
    last--;
  }
  let location: VarInfo["location"] = null;
  const type: string[] = [];
  for (let k = start; k <= last; k++) {
    const t = tokens[k]!;
    if (t.kind === "id" && LOCATIONS.has(t.value)) location = t.value as VarInfo["location"];
    else if (t.kind === "id" && (t.value === "indexed" || t.value === "constant" || t.value === "immutable")) continue;
    else type.push(t.value);
  }
  return { name, type, line: tokens[start]!.line, location, constant: false };
}

function readParams(tokens: readonly Token[], open: number): { params: VarInfo[]; next: number } {
  const close = matchClose(tokens, open);
  const params = splitCommas(tokens, open + 1, close)
    .map(([s, e]) => readVar(tokens, s, e))
    .filter((v): v is VarInfo => v !== null);
  return { params, next: close + 1 };
}

/** A function, constructor, fallback, receive or modifier from its keyword at `at`. Returns the index after it. */
function readFunction(tokens: readonly Token[], at: number, limit: number, unit: UnitInfo): number {
  const keyword = tokens[at]!.value as FunctionKind;
  let k = at + 1;
  let name: string = keyword;
  let kind: FunctionKind = keyword;
  if (keyword === "function" || keyword === "modifier") {
    if (isId(tokens[k]) && !isOp(tokens[k], "(")) {
      name = tokens[k]!.value;
      k++;
    } else if (keyword === "function") {
      name = "fallback"; // `function () payable` before 0.6
      kind = "fallback";
    }
    if (keyword === "function" && (name === "fallback" || name === "receive") && unit.kind !== "file") kind = name as FunctionKind;
    if (keyword === "function" && name === unit.name && unit.kind !== "file") kind = "constructor"; // before 0.4.22
  }
  let params: VarInfo[] = [];
  if (isOp(tokens[k], "(")) ({ params, next: k } = readParams(tokens, k));
  const fn: FunctionInfo = { kind, name, line: tokens[at]!.line, visibility: null, mutability: null, modifiers: [], params, body: null, unit };
  while (k < limit) {
    const t = tokens[k]!;
    if (isOp(t, "{") || isOp(t, ";") || isOp(t, "}")) break;
    if (t.kind === "id" && VISIBILITIES.has(t.value)) fn.visibility = t.value as FunctionInfo["visibility"];
    else if (t.kind === "id" && (t.value === "pure" || t.value === "view" || t.value === "payable")) fn.mutability = t.value;
    else if (isId(t, "constant")) fn.mutability = "view";
    else if (isId(t, "virtual")) {
      // nothing
    } else if (isId(t, "override")) {
      if (isOp(tokens[k + 1], "(")) k = matchClose(tokens, k + 1);
    } else if (isId(t, "returns")) {
      if (isOp(tokens[k + 1], "(")) k = matchClose(tokens, k + 1);
    } else if (t.kind === "id") {
      let modName = t.value;
      while (isOp(tokens[k + 1], ".") && isId(tokens[k + 2])) {
        modName = tokens[k + 2]!.value;
        k += 2;
      }
      fn.modifiers.push(modName);
      if (isOp(tokens[k + 1], "(")) k = matchClose(tokens, k + 1);
    }
    k++;
  }
  if (isOp(tokens[k], "{")) {
    const close = matchClose(tokens, k);
    fn.body = [k + 1, close];
    k = close + 1;
  } else if (isOp(tokens[k], ";")) k++;
  if (kind === "modifier") unit.modifiers.set(name, fn);
  else unit.functions.push(fn);
  return k;
}

/** A state variable declaration `[start, end)` (without its `;`). */
function readStateVar(tokens: readonly Token[], start: number, end: number): VarInfo | null {
  let stop = end;
  for (let k = start; k < end; k++) {
    if (isOp(tokens[k], "=")) {
      stop = k;
      break;
    }
    if (tokens[k]!.kind === "op" && (tokens[k]!.value === "(" || tokens[k]!.value === "[")) k = matchClose(tokens, k);
  }
  let nameAt = -1;
  for (let k = stop - 1; k >= start; k--) {
    const t = tokens[k]!;
    if (t.kind === "id" && STATE_VAR_WORDS.has(t.value)) continue;
    if (isOp(t, ")") && isId(tokens[matchOpen(tokens, k) - 1], "override")) {
      k = matchOpen(tokens, k) - 1;
      continue;
    }
    if (t.kind === "id" && !KEYWORDS.has(t.value)) nameAt = k;
    break;
  }
  if (nameAt <= start) return null;
  const type: string[] = [];
  let constant = false;
  for (let k = start; k < stop; k++) {
    const t = tokens[k]!;
    if (k === nameAt) continue;
    if (t.kind === "id" && (t.value === "constant" || t.value === "immutable")) constant = true;
    if (k < nameAt && !(t.kind === "id" && STATE_VAR_WORDS.has(t.value) && t.value !== "payable")) type.push(t.value);
  }
  return { name: tokens[nameAt]!.value, type, line: tokens[nameAt]!.line, location: null, constant };
}

function readUnitBody(tokens: readonly Token[], start: number, end: number, unit: UnitInfo, valueTypes: Set<string>): void {
  let k = start;
  while (k < end) {
    const t = tokens[k]!;
    if (t.kind === "id" && (t.value === "function" || t.value === "constructor" || t.value === "fallback" || t.value === "receive" || t.value === "modifier")) {
      k = readFunction(tokens, k, end, unit);
      continue;
    }
    if (isId(t, "struct") || isId(t, "enum")) {
      if (isId(tokens[k + 1])) valueTypes.add(tokens[k + 1]!.value);
      let open = k + 1;
      while (open < end && !isOp(tokens[open], "{")) open++;
      k = open < end ? matchClose(tokens, open) + 1 : end;
      continue;
    }
    if (isId(t, "type") && isId(tokens[k + 1]) && isId(tokens[k + 2], "is")) {
      valueTypes.add(tokens[k + 1]!.value);
      k = skipStatement(tokens, k, end);
      continue;
    }
    if (isId(t, "event") || isId(t, "error") || isId(t, "using")) {
      k = skipStatement(tokens, k, end);
      continue;
    }
    if (t.kind === "op" && (t.value === ";" || t.value === "}" || t.value === "{")) {
      k = t.value === "{" ? matchClose(tokens, k) + 1 : k + 1;
      continue;
    }
    const next = skipStatement(tokens, k, end);
    const declEnd = isOp(tokens[next - 1], ";") ? next - 1 : next;
    const v = readStateVar(tokens, k, declEnd);
    if (v !== null) unit.stateVars.set(v.name, v);
    k = next > k ? next : k + 1;
  }
}

/** Parses a lexed source into its units. */
export function parseSource(lexed: Lexed): ParsedSource {
  const { tokens } = lexed;
  const pragmas: ParsedSource["pragmas"] = [];
  const units: UnitInfo[] = [];
  const valueTypes = new Set<string>();
  const fileUnit: UnitInfo = { kind: "file", name: "(file level)", line: 1, bases: [], stateVars: new Map(), functions: [], modifiers: new Map() };
  let looksLikeSolidity = false;
  let k = 0;
  const end = tokens.length;
  while (k < end) {
    const t = tokens[k]!;
    if (t.kind === "pragma") {
      if (/^solidity\b/.test(t.value)) {
        pragmas.push({ text: t.value.replace(/^solidity\s*/, ""), line: t.line });
        looksLikeSolidity = true;
      }
      k++;
      continue;
    }
    if (isId(t, "import")) {
      k = skipStatement(tokens, k, end);
      continue;
    }
    const isAbstract = isId(t, "abstract") && isId(tokens[k + 1], "contract");
    const unitAt = isAbstract ? k + 1 : k;
    const u = tokens[unitAt];
    if (u !== undefined && u.kind === "id" && (u.value === "contract" || u.value === "interface" || u.value === "library") && isId(tokens[unitAt + 1]) && !KEYWORDS.has(tokens[unitAt + 1]!.value)) {
      const unit: UnitInfo = { kind: isAbstract ? "abstract" : (u.value as UnitKind), name: tokens[unitAt + 1]!.value, line: u.line, bases: [], stateVars: new Map(), functions: [], modifiers: new Map() };
      let j = unitAt + 2;
      if (isId(tokens[j], "is")) {
        j++;
        while (j < end && !isOp(tokens[j], "{")) {
          const b = tokens[j]!;
          if (b.kind === "id") {
            let base = b.value;
            while (isOp(tokens[j + 1], ".") && isId(tokens[j + 2])) {
              base = tokens[j + 2]!.value;
              j += 2;
            }
            unit.bases.push(base);
            if (isOp(tokens[j + 1], "(")) j = matchClose(tokens, j + 1);
          }
          j++;
        }
      }
      while (j < end && !isOp(tokens[j], "{") && !isOp(tokens[j], ";")) j++;
      if (isOp(tokens[j], "{")) {
        const close = matchClose(tokens, j);
        readUnitBody(tokens, j + 1, close, unit, valueTypes);
        j = close + 1;
        looksLikeSolidity = true;
      }
      units.push(unit);
      k = Math.max(j, k + 1);
      continue;
    }
    if (isId(t, "function") && isId(tokens[k + 1]) && isOp(tokens[k + 2], "(")) {
      k = readFunction(tokens, k, end, fileUnit);
      looksLikeSolidity = true;
      continue;
    }
    if ((isId(t, "struct") || isId(t, "enum")) && isId(tokens[k + 1])) {
      valueTypes.add(tokens[k + 1]!.value);
      let open = k + 1;
      while (open < end && !isOp(tokens[open], "{") && !isOp(tokens[open], ";")) open++;
      k = isOp(tokens[open], "{") ? matchClose(tokens, open) + 1 : open + 1;
      continue;
    }
    if (isId(t, "type") && isId(tokens[k + 1]) && isId(tokens[k + 2], "is")) {
      valueTypes.add(tokens[k + 1]!.value);
      k = skipStatement(tokens, k, end);
      continue;
    }
    k++;
  }
  if (fileUnit.functions.length > 0) units.push(fileUnit);
  return { tokens, maskedLines: [], pragmas, units, valueTypes, looksLikeSolidity };
}

/** Tokenizes and parses a source. */
export function readSolidity(source: string): ParsedSource {
  return parseSource(tokenize(source));
}
