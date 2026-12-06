# The sealed skill `leak-scan`

Finds the secrets left in code before it is shared: private keys, API keys and tokens of common
providers, passwords in connection strings and in `KEY=value` settings, seed phrases, and long
random strings in assignments. It writes a report where every value found is masked.

Your code is scanned in a sealed machine with no network: nobody sees it, not even us. Made from
the sealed skill template (`skills/_template`); the path, the rules and what the creator earns:
[`docs/creators.md`](../../docs/creators.md). This page is for the people who review the package,
never for the user's agent (it reads only the manifest's summary, filtered, in the `SKILL.md` we
generate).

| | |
|---|---|
| Id, version | `leak-scan` 1.0.0, published by the team's creator account (the same as `video-cut`) |
| Price | 0.02 USDC per call |
| Summary | Finds leaked keys, tokens and passwords in code; takes text files, or a JSON map of relative paths to file texts. |
| Status expected | `verified` (offline checks and the Docker dry run) |

## Inputs and output

- **`files`** (`file_1` in the generated `SKILL.md`): 1 to 20 text files, 8 MB in all. The
  manifest accepts the whole `text/*` family and `application/json`: today `skill_run` uploads only
  `.txt`, `.md` and `.json` among text files; the code and config types the platform adds to its
  table (`text/x-typescript`, `text/x-python`, `text/yaml`, `text/x-dotenv`…) are accepted as
  they come, with no new version. The gate writes them under its own names, `files-<n><ext>` in the
  order given, and **the report names a file by that name**: the person's CLI maps it back to the
  real path. Any file is read as UTF-8 text whatever its extension; a binary file is skipped and
  listed.
  - **A larger folder** (more than 20 files) can come as one **bundle** that keeps the relative
    paths, up to 200 files: a JSON object of paths to texts (`{"src/app.ts": "…"}`), the same
    under `"files"`, a list of `{"path", "text"}` (or `content`), or the text that
    `tail -n +1 <files>` prints (each file after `==> <path> <==`). A bundle's findings name the
    relative paths. A JSON file that is not a bundle (a service account key, `package.json`) is
    scanned as one file.
- **`scope`** (`text_1`, where `skill_run` puts the person's request): any text of 300 characters
  at most. It can only narrow the scan to paths that exist: a word counts after `only`, `just`,
  `in`, `under` (or `backend only`) to include, after `skip`, `ignore`, `except`, `without`, `not`
  to leave out (French `seulement`, `dans`, `sauf`, `sans` too), and only when it matches a path:
  a folder or file word (`tests` matches `test/`, `app.test.ts`), a sub-path (`src/api`), an
  extension (`.md`), a glob (`*.test.ts`). For files sent one by one the paths are the gate's names,
  so the request filters by extension; the agent chooses which files to send. "Test input." or
  "find keys in my repo" change nothing; a word that matches no path is listed in `unmatched`. The
  request never changes the rules nor the masking.
- **`report`** (`output_1`): `report.json`, below.

## The report

```json
{
  "v": 1,
  "summary": { "findings": 3, "secrets": 3, "filesScanned": 4, "filesWithFindings": 2, "lines": 61,
    "bytes": 1840, "skipped": 1, "outOfScope": 0, "truncated": false },
  "counts": { "stripe-key": 1, "url-credentials": 1, "env-assignment": 1 },
  "confidence": { "high": 1, "medium": 2, "low": 0 },
  "findings": [
    { "file": "files-2.env", "line": 1, "kind": "url-credentials", "confidence": "medium",
      "excerpt": "DATABASE_URL=postgres://api:****@db:5432/api", "secret": 1 },
    { "file": "files-2.env", "line": 2, "kind": "stripe-key", "confidence": "high",
      "excerpt": "STRIPE_SECRET=sk_live_****", "secret": 2 },
    { "file": "files-1.ts", "line": 14, "kind": "env-assignment", "confidence": "medium",
      "excerpt": "const adminPassword = \"****\";", "secret": 3 }
  ],
  "skipped": [{ "file": "files-4.txt", "reason": "binary", "bytes": 5120 }],
  "scope": { "include": [], "exclude": [], "unmatched": [] },
  "inputs": [{ "file": "files-1.ts", "as": "file", "files": 1 }, "…"],
  "limits": { "maxFiles": 200, "maxFileBytes": 1048576, "maxFindings": 1000 }
}
```

- **An excerpt never holds a value found**: only the public prefix of its format (`AKIA`, `ghp_`,
  `sk_live_`, `302e` for a Hedera key, the first line of a key block) is kept, the rest is `****`,
  and so is every other place of that value on the line. `secret` numbers the distinct values, so
  the places of one key (to rotate once) can be told apart. Excerpts are 160 characters at most,
  without control or bidi characters.
- Lines count from 1. Findings are in file and line order. The same inputs give the same bytes
  (no clock, no randomness).
- `skipped`: `binary` (not UTF-8, or a NUL byte), `too-large` (over 1 MiB: minified or generated
  code), `over-limit` (past 200 files), `unreadable` (a bundle entry without a text).

## What it finds

| Kind | What | Confidence |
|---|---|---|
| `private-key` | a private key block (RSA, EC, DSA, OpenSSH, PKCS#8, PGP), also inside a JSON string; an encrypted one is medium | high |
| `hedera-der-key` | a Hedera private key in DER hex (ED25519 `302e…`, ECDSA `3030…`) | high |
| `hex-private-key` | 64 hex digits after a private key's name (`PRIVATE_KEY=`, `operatorKey:`, `new Wallet("…")`), never after a hash's, an address's or a public key's | high |
| `mnemonic` | 12 to 24 words assigned to `MNEMONIC`, `SEED_PHRASE`… | high |
| `aws-access-key`, `github-token`, `gitlab-token`, `slack-token`, `slack-webhook`, `stripe-key`, `openai-style-key`, `google-api-key`, `npm-token`, `sendgrid-key`, `huggingface-token` | the documented formats of these providers | high |
| `jwt` | a signed token (`eyJ….eyJ….…`) | medium |
| `url-credentials` | the password of a `scheme://user:password@host` connection string | medium |
| `env-assignment` | a name holding `KEY`, `SECRET`, `TOKEN` or `PASSWORD` (also `apiKey`, `DB_PASS`, `clientsecret`) given a literal value: `.env`, YAML, shell, JSON, and quoted strings in code (`api_key: str = "…"`) | medium |
| `high-entropy` | a long random string (base64 or hex, 20 characters or more) assigned to any other name | low |

**Left alone**: placeholders (`<…>`, `${…}`, `{{…}}`, `$NAME`, `xxx`, `changeme`, `example`,
`your_api_key_here`, `fake`, one repeated character, all zeros), references (the process
environment, `os.environ[…]`, paths, links, numbers), names about a secret rather than the secret
(`TOKEN_URL`, `KEY_FILE`, `passwordMinLength`, `tokenType`), types and code (`password: string`,
`token: user.token,`), hashes, addresses, ids and package integrities.

**Limits**: the rules are text patterns written for honest mistakes. They do not read the git
history, decode base64 or follow imports, and they do not find everything; a random-looking
placeholder can be reported. The person who owns the code reads the report.

## Commands

```sh
pnpm --filter @am/skill-leak-scan test          # offline: the logic, the command, and the checks of the verifier, skill_add and the machine
node services/verifier/src/cli.ts skills/leak-scan --dry-run --out /tmp/verify-reports   # with Docker: prints verified
```

Try the worker on your machine:

```sh
mkdir -p /tmp/in /tmp/out && cp skills/leak-scan/README.md /tmp/in/files-1.md
echo '{"files": ["files-1.md"], "scope": "skip tests"}' > /tmp/in/job.json
node skills/leak-scan/src/cli.ts --in /tmp/in --out /tmp/out && cat /tmp/out/report.json
```

## The machine

`machine/gate.json`: driver `single`, output `report.json` (2 MiB at most), 30 s per command,
120 s per call, 4 calls waiting, net split (the template's times). `machine/compose.example.json`:
512 MB of memory, half a CPU, 64 processes, `/in` of 16 MB (8 MB of inputs and the job), `/out` of
8 MB. Measured on 6/12 on a Mac (Node 25, other work running): a JSON bundle of 7.8 MB with 200
files is scanned in 0.2 to 0.6 s, 125 MB at most; seven files of 1 MB where every line is a finding
(315 000 findings) in 1.6 s of CPU, 252 MB at most (216 MB with the heap held to 96 MB), which is
why the memory is 512 MB and not the template's 256 MB. Half a CPU in the machine leaves a wide
margin under the 30 s limit.

Only `package.json` and `src/` reach the worker image (`.dockerignore`, and the `COPY` lines of the
`Dockerfile`, always under `/app`). The worker uses Node's built-in modules only.
