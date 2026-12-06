# The sealed skill `solidity-check`

A **security pre-audit** of Solidity code before it is deployed or shown to anyone: deterministic
checks for the common flaws, each finding with a severity, its file and line, a one-line
explanation and the usual fix. The code is read in a sealed machine with no network, so an
unaudited contract never leaks before its launch.

**It is a pre-audit, not a professional audit, and it does not replace one.** It does not judge
the business logic; it reads one function at a time (no call graph across contracts, no data flow
beyond a function); it misses bugs, and some findings are false alarms to review. No finding does
not mean the code is safe. The report says so in its `notice`.

Price: 0.03 USDC per call (creator 85 %, operator 10 %, platform 5 %). The path, the rules and what
the creator earns: [`docs/creators.md`](../../docs/creators.md).

## Inputs

| Input (agent's name) | What | Limits |
|---|---|---|
| `files` (`file_1`) | the Solidity code: text files of any text type (`text/*`: `.sol` once the sdk's table has it, `.txt`, `.md`…) | 1 to 20 files, 4 MiB in all |
| `focus` (`text_1`) | the person's request (`skill_run` puts it here), for example "focus on the vault" | 500 characters |

**File names.** The gate never keeps the caller's file names: each file becomes `files-<n><ext>` in
`/in` (`files-1.sol`, `files-2.txt`: the position in the call, the extension of its media type). The
report names each file by that gate name, with its lines, and `skill_run` maps the name back to the
caller's path. Each file is one of:

1. **One source** (the usual case): a `.sol` file, or any text file. A text that does not parse as
   Solidity (no pragma, contract, interface, library or function) is listed as skipped with a note.
2. **A text bundle**, for more than 20 files: the sources one after the other, each after a line
   `// File: <path>.sol` (`// File <path>.sol`, the form Hardhat's `flatten` writes, works too). The
   report names them by those paths, and counts lines from the line after each marker, so they are
   the lines of the original files. For example:

   ```sh
   for f in $(git ls-files 'src/*.sol'); do echo "// File: $f"; cat "$f"; done > sources.txt
   ```

3. **A Solidity standard JSON input sent as text** (`.txt`): `{ "language": "Solidity", "sources": { "<path>": { "content": "…" } } }`,
   the format `solc --standard-json` reads; a Hardhat build-info file (the same input under `input`)
   works too, if it fits in 4 MiB. The report names the sources by their paths.

At most **50 sources are checked per call** (the others are listed as skipped).

**Dependencies and tests are read for their names, not checked**: by path in a bundle or a JSON
input (`@…/`, `node_modules/`, `lib/`, `forge-std/`, `.deps/`; tests and scripts: `*.t.sol`,
`*.s.sol`, `test/`, `script/`), and by content for a plain file, whose path the worker never sees (a
file that imports `forge-std/` or `ds-test/` is a test or a script; a file with the
`// OpenZeppelin Contracts` header is a dependency). Their contracts, modifiers and state variables
still inform the checks (an `onlyOwner` modifier from OpenZeppelin's `Ownable` is known to check the
caller). Naming one in the request (its path in a bundle, or a contract's name) checks it too.

**The request only focuses.** A word that names a file or a contract (or a part of its name: "vault"
for `TokenVault`) marks its findings `focus: true` and lists them first within each severity; the
file of a focused contract is focused too. Any other text changes nothing: the same findings, the
same counts.

## Output: `report.json`

```json
{
  "v": 1,
  "kind": "solidity-pre-audit",
  "notice": "A pre-audit: deterministic checks for common Solidity flaws, run in a sealed machine. It is not a professional audit …",
  "counts": { "high": 1, "medium": 0, "low": 1, "info": 0, "total": 2 },
  "findings": [
    {
      "id": "reentrancy", "severity": "high", "file": "files-1.sol", "line": 29,
      "contract": "Vault", "function": "withdraw",
      "explanation": "a low-level call that sends value happens before balances is updated (line 31): a re-entering call would still see the old value.",
      "fix": "Update the state before the call (checks-effects-interactions) or add a reentrancy guard (nonReentrant).",
      "code": "(bool ok, ) = msg.sender.call{value: amount}(\"…\");",
      "focus": true
    },
    { "id": "floating-pragma", "severity": "low", "file": "files-1.sol", "line": 2, "contract": null, "function": null, "…": "…" }
  ],
  "omitted": 0,
  "files": {
    "read": [{ "path": "files-1.sol", "from": "files-1.sol", "lines": 76, "contracts": ["IOracle", "Vault"], "pragma": "^0.8.20" }],
    "skipped": [{ "path": "files-2.sol", "from": "files-2.sol", "reason": "a test or a script: it imports forge-std (name it in the request to check it)" }],
    "skippedOmitted": 0
  },
  "focus": { "files": ["files-1.sol"], "contracts": ["Vault"] },
  "checks": [{ "id": "tx-origin-auth", "severity": "high", "what": "tx.origin used for authorization" }, "…"]
}
```

Findings are sorted by severity (high, medium, low, info), then focus, file and line. `code` is the
line of the finding with the comments removed and the string contents shortened to `"…"`: no comment
or string text of the code reaches the report. At most 1,000 findings and 300 skipped sources are
listed (`omitted`, `skippedOmitted`); the counts cover them all. The same inputs give the same bytes.

## The checks

The code is read with a light tokenizer (comments and strings removed first, the pragma read whole)
and a structural parser (contracts, bases, state variables, modifiers, functions, locals), never
with regular expressions on the raw text: commented code is never flagged.

| Id | Severity | What it looks for |
|---|---|---|
| `tx-origin-auth` | high | `tx.origin` in a condition or a comparison (phishing through a contract the owner calls) |
| `tx-origin-eoa-only` | low | `tx.origin == msg.sender`: smart accounts and EIP-7702 wallets are shut out, and it is no reentrancy guard |
| `reentrancy` | high, medium, low | an external call, then a write to a state variable in the same function: high for a low-level `call` or `delegatecall`, medium for a contract call (`token.transfer(to, x)`), low for `transfer` or `send` of ether (2,300 gas). Not reported with a guard modifier (`nonReentrant`, `lock`), for a call to a function the project declares `view` or `pure` (STATICCALL), or on a contract the function has just created |
| `unchecked-call` | medium | a low-level `call`, `delegatecall`, `staticcall` or `send` whose returned flag is dropped or never read |
| `delegatecall-controlled` | high | `delegatecall` to a parameter, to `msg.sender`, or to a stored address any caller can change |
| `delegatecall-target` | info | any other `delegatecall`, to review |
| `selfdestruct` | high, medium | high when any caller reaches it (no access modifier, no check of `msg.sender`), medium otherwise (deprecated; since Cancun it no longer removes the code) |
| `missing-access-control` | medium | a public or external function that writes state (directly, or through an internal function of the contract or its bases, or `_mint`, `_transferOwnership`…) or moves funds, with no access modifier and no use of `msg.sender`: **to review** |
| `floating-pragma` | low | a pragma with `^`, `~`, `>=`, a range or a partial version |
| `old-compiler` | medium | a pragma that allows a compiler older than 0.8.0 (no built-in overflow checks) |
| `arithmetic-no-overflow-check` | medium | in such a file, one finding per function with `+ - * **` and their assignments (loop counters of a `for` header left out) |
| `unchecked-block` | low, info | an `unchecked` block (info when it only steps a counter) |
| `weak-randomness` | high | `block.timestamp`, `block.number`, `blockhash`, `block.prevrandao`, `now`… in a statement with `keccak256`, `sha256` or `%` |
| `uninitialized-storage` | high | before 0.5.0, a local struct, array or mapping declared with no location and no value (a pointer to slot 0) |
| `missing-event` | low | a public function that writes an `owner`, `admin` or `fee` state variable with no `emit` |
| `hardcoded-address` | info | a 20-byte address literal (once per address and file; never the zero address) |
| `missing-pragma` | info | a file with no `pragma solidity` |

An access modifier is one of the project whose body checks the caller (`msg.sender` in a
condition, `_checkOwner()`, `hasRole`…), or, when its source is not given, one whose name says so
(`onlyOwner`, `onlyRole`, `auth`, `initializer`…): a modifier of the project named `onlyOwner` that
checks nothing protects nothing. A function counts as checked when it calls an internal function of
the project that checks the caller (`_onlyAgent()`, followed two levels deep; an unresolved
`_only…`, `_check…` or `_require…` call counts too), or verifies a signature or a proof
(`ecrecover`, `recover`, `isValidSignatureNow`, `verify…`): it is open by design.

**Known limits** (heuristics): inline assembly is not read; a write in another branch, or before the
call in a loop, still counts as after it; interprocedural reentrancy (a call in one function, the
write in another) is not seen; the type of an expression is guessed from declarations, so a call
through an unusual expression may be missed. On this repository's own contracts (`contracts/src`,
17 files): no high finding, one `missing-access-control` to review (`EnclaveRegistry.answerValidation`,
open to anyone by design) and the floating pragmas.

## Try the worker on your machine

```sh
mkdir -p /tmp/sc/in /tmp/sc/out
cp skills/solidity-check/test/fixtures/vulnerable/Vault.sol /tmp/sc/in/files-1.sol
echo '{"files": ["files-1.sol"], "focus": "focus on the vault"}' > /tmp/sc/in/job.json
node skills/solidity-check/src/cli.ts --in /tmp/sc/in --out /tmp/sc/out && cat /tmp/sc/out/report.json
```

Exit codes: 0 done (a file that is not Solidity, not JSON or not UTF-8 is listed as skipped, and the
call still answers), 2 refused (a malformed job, more than 20 files, more than 4 MiB, a link or a
folder in `/in`: not charged), 1 failed.

## Machine and size

`machine/gate.json`: driver `single`, output `report` in `report.json` (4 MiB at most), 30 s per
command, 120 s per call. Measured on 4 MiB inputs (628 sources, 50 checked), in the worker image the
verifier built, with no network: it completes with a 256 MB or a 160 MB memory limit and is stopped
at 128 MB; it takes about 0.2 s on a laptop. So `machine/compose.example.json` keeps the template's
size: **256 MB**, half a CPU, 64 processes, and 16 MB for `/in` and `/out`.

## Files and tests

- `src/solidity.ts`: the tokenizer and the parser; `src/checks.ts`: the checks and the pragma;
  `src/sources.ts`: the three input forms, dependencies and tests; `src/audit.ts`: the report;
  `src/job.ts`, `src/cli.ts`: `/in` to `/out`.
- `test/fixtures/`: a vulnerable 0.8 vault, an old 0.4 token and a safe vault (the same features
  written carefully: no finding).

```sh
pnpm --filter @am/skill-solidity-check test          # offline: the logic, and the checks of the verifier, skill_add and the machine
node services/verifier/src/cli.ts skills/solidity-check --dry-run --out /tmp/verify-reports   # with Docker
```

Only `package.json` and `src/` reach the worker image (`.dockerignore`, and the `COPY` lines of
the `Dockerfile`, always under `/app`).
