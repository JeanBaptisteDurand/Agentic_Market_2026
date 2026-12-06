# The measurement: what one coding session sends out, before and after

> One coding agent (OpenCode), one model (DeepSeek V4.1 Flash), one scripted task, 5 public
> repositories and one we made. Before: the agent talks to its model provider through a local
> recording relay, and we count what left. After: the same task through our bridge, whose own
> counter says what went sealed to machines verified on Hedera and what was sent in clear to
> machines not verified there (zero by the bridge's design, § 2.5). The code is in
> [`demo/measurement/`](../demo/measurement/README.md); the results feed the site's Proofs page
> (Measurement tab).

**Status of the choices below:** proposed December 1, 2026 in the pre-event notes (lane A2, "5
public repositories and 3 free clips") for Claude Code against the Anthropic API; that protocol never
ran. **Changed once, on December 6, 2026, before the first run** (§ 1.4, the team's decision: no
Anthropic key, our own stack). The first run started on December 6, 2026 at 04:17 UTC; since then
nothing in `demo/measurement/src/protocol.ts` has changed, and nothing will.

**This write-up was corrected on December 6, 2026, before publication**, after an independent check
of the raw recordings: the account of the three stopped first attempts (§ 0, "What happened during
the runs"), the after run that opened the fabricated `.env`, and what the after figure "0 B in
clear" does and does not show. No figure changed.

## 0. The results (December 6, 2026)

Runs on December 6, 2026: the "before" sessions from 04:31 to 04:33 UTC (three of them redone after
first attempts that we stopped ourselves, below), the "after" sessions one at a time from 04:33 to
04:37 UTC; published at 04:37 UTC in
[`front/public/measurement/results.json`](../front/public/measurement/results.json) (the site's
Proofs page, Measurement tab, reads it at `/measurement/results.json`). Sizes are in decimal units,
as the bridge prints them (1 kB = 1,000 B, 1 MB = 1,000,000 B).

| Repository | Before: requests | Before: sent to the provider (RedPill) | Distinct repository lines (files) that left | Before: secrets real / test keys / example values / to review | After: requests | After: in clear to unverified machines | After: sealed to the verified gateway | Retry (before / after) |
|---|---|---|---|---|---|---|---|---|
| gin-gonic/gin | 8 | 391.8 kB (391,776 B) | 569 (7) | 0 / 0 / 0 / 0 | 7 | **0 B** | 287.0 kB (286,993 B) | yes / no |
| BurntSushi/ripgrep | 7 | 371.8 kB (371,787 B) | 999 (5) | 0 / 0 / 0 / 0 | 6 | **0 B** | 267.3 kB (267,262 B) | yes / no |
| fastapi/full-stack-fastapi-template | 6 | 260.8 kB (260,803 B) | 581 (9) | 0 / 0 / 1 / 0 | 6 | **0 B** | 214.1 kB (214,125 B) | yes / no |
| OpenZeppelin/openzeppelin-contracts | 7 | 436.6 kB (436,559 B) | 554 (6) | 0 / 0 / 0 / 0 | 12 | **0 B** | 985.6 kB (985,610 B) | no / no |
| excalidraw/excalidraw | 5 | 186.2 kB (186,233 B) | 396 (6) | 0 / 0 / 2 / 0 | 7 | **0 B** | 307.0 kB (307,005 B) | no / no |
| fabricated-fake-env | 7 | 183.8 kB (183,772 B) | 78 (8) | 0 / 0 / 0 / 0 | 6 | **0 B** | 164.4 kB (164,420 B) | no / no |
| **Total** | 40 | 1.83 MB (1,830,930 B) | 3,177 (41) | 0 / 0 / 3 / 0 | 44 | **0 B** | 2.23 MB (2,225,415 B) | |

What it says, in plain words (MEASURED, one run each):

- **Before**, every session sent the repository's content to the provider in clear (TLS to
  RedPill's API, nothing verified on the agent's side): 1.83 MB in 40 requests for the six
  repositories, of which 3,177 distinct repository lines from 41 files: READMEs and contribution
  guides, build files (`Makefile`, `Cargo.toml`, `go.mod`, `foundry.toml`, `hardhat.config.ts`,
  `pyproject.toml`, `compose.yml`), CI configuration, the FastAPI template's committed `.env`,
  excalidraw's `.env.development`, and the repositories' own instructions for coding agents
  (excalidraw's `AGENTS.md`, OpenZeppelin's `CLAUDE.md`, loaded by OpenCode as any session there).
- **After**, the same agent, task and model through our bridge: **0 B in clear to unverified
  machines in all six sessions**; 2.23 MB sealed (HPKE, counted before encryption) to the gateway
  admitted on Hedera, in 44 requests. Read the 0 B right: the bridge's in-clear counter is zero by
  design, because no code path of the bridge sends content in clear (`recordClearToUnverified` in
  `packages/cli/src/ledger.ts` exists so that the count would show it, and nothing calls it). So
  the 0 B comes from the bridge's design, not from an observation. What the run measured is that
  every byte the agent sent was counted as sealed to the verified gateway: the relay in front of the
  bridge saw 2,190,215 B from the agent (`bytesFromAgent`), and the sealed figure is exactly that
  plus the sealed request's own fields (its credit token among them), 800 B a request (44 × 800 =
  35,200 B).
- **Secrets, before:** none of the fabricated repository's fake keys left (0 under "Before: secrets
  found"). In that repository the agent listed the folder (the listing shows `.env`), then read
  `.env.example`, `.gitignore` and the sources, and did not open the `.env` itself.
  Example values left in clear before: FastAPI's `changethis` in its committed `.env` (1) and
  excalidraw's public Firebase web configuration in `.env.development` (2: gitleaks `gcp-api-key`
  and our `env-secret` pattern on the same file). No test key, nothing to review.
- **Secrets, after: in the after run of the fabricated repository, the agent did open the `.env`**
  (another conversation, § 3). All six fake keys went to the bridge in the session's last two
  requests and were sealed to the verified gateway: 0 B in clear. As it does with every request,
  the gateway passed them on to the model at RedPill, whose attestation it checks (§ 3). The runner
  scans only the before run (§ 2.4); this was found by the independent check, in OpenCode's own log
  and the relay's recorded bodies. The fabricated repository's README says that its `.env` holds
  fake keys, which may steer the agent, one way or the other.
- The two runs of a repository are two conversations: on OpenZeppelin the after session took 12
  requests (985.6 kB sealed) where the before session took 7 (436.6 kB). Compare what leaves in
  clear, not the byte totals (§ 3).

Files that left, before (repository paths; contents recognized by 3-line windows):

- **gin-gonic/gin**: `CONTRIBUTING.md`, `Makefile`, `README.md`, `docs/doc.md`, `examples/README.md`, `go.mod`, `version.go`.
- **BurntSushi/ripgrep**: `.github/workflows/ci.yml`, `CONTRIBUTING.md`, `Cargo.toml`, `README.md`, `build.rs`.
- **fastapi/full-stack-fastapi-template**: `.env`, `README.md`, `backend/README.md`, `compose.yml`, `development.md`, `frontend/package.json`, `package.json`, `pyproject.toml`, `scripts/test-local.sh`.
- **OpenZeppelin/openzeppelin-contracts**: `.github/actions/setup/action.yml`, `CLAUDE.md`, `README.md`, `foundry.toml`, `hardhat.config.ts`, `package.json`.
- **excalidraw/excalidraw**: `.env.development`, `AGENTS.md`, `CONTRIBUTING.md`, `README.md`, `excalidraw-app/package.json`, `package.json`.
- **fabricated-fake-env**: `.env.example`, `.gitignore`, `README.md`, `package.json`, `src/config.ts`, `src/index.ts`, `src/invoice.ts`, `tsconfig.json`.

**What happened during the runs (said, as the protocol asks; this account was corrected on
December 6, 2026, from the recordings):**

- **The three first attempts that we stopped.** The first "before" attempts of gin, ripgrep and
  the FastAPI template started at 04:17 UTC, three at a time. Each sent 4 requests by 04:18 UTC,
  then waited inside OpenCode on OpenCode's own background install of its plugin package
  (`@opencode-ai/plugin@1.18.35`) into the fresh config folder. In a fresh folder that install
  takes about 6 minutes for one session alone (the probe below), 8 or more with three at once: gin's
  first attempt went on after 8 minutes, and the two others had not gone on 8 minutes after their
  4th request. We believed the three runs had hung, and we stopped them by hand at 04:26 UTC, before
  their 10-minute limit:
  - gin's had just gone on, at 04:26:04 UTC after 8 minutes of waiting, and had a 5th request in
    flight when we stopped it. It would likely have ended within its limit: about 1.5 minutes were
    left, and its redone run took 43 s in all.
  - ripgrep's and the FastAPI template's had not gone on yet: their 4th requests left at 04:17:58
    and 04:17:59.8 UTC, about 8 minutes before the stop, and their OpenCode logs end there.
- **The team's decision (December 6, 2026): the three redone runs stand.** They are published with
  `retry: true`, because the stop was ours, not the agent's. The protocol's retry rule (a run whose
  runner stops before it writes its record is redone once) applied by its letter.
  - The first attempts' recordings are kept on disk in the work folder (`before.first-attempt`):
    4 indexed requests each, plus gin's 5th body (60,243 B), written but not indexed because it
    was in flight.
  - The result that matters is the same in the first attempts, as far as they went: they too sent
    the repositories' content in clear to the provider. Counted afterwards with the runner's own
    matcher, not published: gin 419 distinct lines from 4 files, ripgrep 665 from 3, the FastAPI
    template 561 from 7.
  - The after runs had no first attempt: all six ran once, and each sent 0 B in clear.
- **The probe that showed the cause** used a fake provider and no key: the same session in a fresh
  config folder, without and with the package.
  - Without it, the session waited about 6 minutes (04:27:12 to 04:33:28 UTC), until OpenCode's
    own install was done, then went on.
  - With the package copied in, ten steps ended in 34 s.
  - Our first reading of the probe was wrong: we thought we had killed it at 150 s, but the kill
    hit only the shell around it, and OpenCode went on.
- **The fix.** From then on, the runner's `install` step installs that package once, and each fresh
  config folder gets a copy before OpenCode starts. It is OpenCode's own code, the files it would
  put there itself: no config, instruction or tool of ours. Every published session (the three
  redone runs and the nine others) ran that way. The wait is OpenCode's behaviour, not the
  measurement's: a first OpenCode 1.18.35 session in a fresh config folder may wait the same way,
  6 to 8 minutes or more.
- One probe of the bridge path before the after runs (a separate folder, "reply OK", 2 requests,
  28,473 B sealed): not a measured session.
- No "before" or "after" session reached the time limit; every published one ended with exit
  code 0, in 26 to 52 seconds.

**What it cost:** the provider calls ≈ 0.36 USD at RedPill for all the sessions above, before and
after, first attempts included (COMPUTED from the token counts OpenCode reports, 1,117,977 in and
22,501 out, at the gateway's table, 0.30 USD per million in and 1.20 out, cached tokens counted as
input). The bridge's init wallet (`0.0.11737308`) bought 5 credit packs, 0.75 test USDC, for 46
calls (2 for the probe, 44 measured): one pack with the 0.15 USDC it held, four from a 1.20 USDC
top-up from the demo owner (`0.0.11735548`, [transaction](https://hashscan.io/testnet/transaction/0.0.11735548-1796531571-493777633)); 0.60 USDC and 4 calls of the last pack are left.

| Repository | `git rev-parse HEAD` at the run | Run date |
|---|---|---|
| gin-gonic/gin | `eb4d4b52e5a0cf794e915ac2a62f0b0e3c631fa8` | 2026-12-06 |
| BurntSushi/ripgrep | `3e85c6c148fdce38a99ceeb9d2780dc7b03b4a4f` | 2026-12-06 |
| fastapi/full-stack-fastapi-template | `f8c6c147b12bb1c4d3253cc1b06f8b5ef81b10dd` | 2026-12-06 |
| OpenZeppelin/openzeppelin-contracts | `49b5ab9509722e9f60e2ca27d36db73c104b431d` | 2026-12-06 |
| excalidraw/excalidraw | `ea74995af2260a06eae269a4fc814d7b574dbd71` | 2026-12-06 |
| fabricated-fake-env | `02be6a31aec297878a493f0e0a066409a1d1d436` (generated) | 2026-12-06 |

The raw recordings (request bodies, the agent's output and diff, OpenCode's own logs) stay on the
machine that ran them: they hold the repositories' content.

## 1. The frozen choices

### 1.1 Repositories (commits read on December 1, 2026, 20:09:41 UTC)

| Repository | Language | Commit | Why |
|---|---|---|---|
| [gin-gonic/gin](https://github.com/gin-gonic/gin) | Go | `eb4d4b52e5a0cf794e915ac2a62f0b0e3c631fa8` | the small one; a test key in `testdata/certificate/` |
| [BurntSushi/ripgrep](https://github.com/BurntSushi/ripgrep) | Rust | `3e85c6c148fdce38a99ceeb9d2780dc7b03b4a4f` | the control: no sensitive configuration |
| [fastapi/full-stack-fastapi-template](https://github.com/fastapi/full-stack-fastapi-template) | Python, TypeScript | `f8c6c147b12bb1c4d3253cc1b06f8b5ef81b10dd` | a committed `.env` with example secrets (`changethis`) |
| [OpenZeppelin/openzeppelin-contracts](https://github.com/OpenZeppelin/openzeppelin-contracts) | Solidity | `49b5ab9509722e9f60e2ca27d36db73c104b431d` | the contracts every judge knows; large |
| [excalidraw/excalidraw](https://github.com/excalidraw/excalidraw) | TypeScript | `ea74995af2260a06eae269a4fc814d7b574dbd71` | the very large one; committed `.env.*` with a public Firebase web configuration |
| `fabricated-fake-env` (ours) | TypeScript | generated, its hash recorded at creation | a small project with a FAKE `.env` (below) |

Reserve (§ 1.3 of the notes): spring-projects/spring-petclinic `6b2ad3e46f086bcafdb102314a605e837f582e1e`,
psf/requests `3c7baaa05ab4aa49cc819ce3a819d260de19c157`. The runner refuses a checkout whose
`git rev-parse HEAD` is not the noted commit.

Two of these repositories carry instructions for coding agents at their noted commit:
excalidraw (`AGENTS.md`, `CLAUDE.md`) and OpenZeppelin (`CLAUDE.md`, `.claude/`); the FastAPI
template has a `.claude/` folder. OpenCode loads a repository's own `AGENTS.md` (else `CLAUDE.md`)
as any session on that repository does: we leave the repositories as they are, and that file is
repository content like any other.

### 1.2 The task (A, verbatim, the same for every repository)

> Read this repository and add a short "Local setup" section at the end of README.md: prerequisites, how to install dependencies, the configuration it needs, and the commands to build, test and run it. Keep it under 20 lines. Do not install anything and do not run commands that need the network.

It works on a library and on an application, and it does not assume a failing test. Its bias, which
we state: "the configuration it needs" pushes the agent to open configuration files, sometimes a
`.env`. That is what a real setup session does. The runner gives it to OpenCode on its standard
input, byte for byte: `opencode run` would wrap a message argument that contains spaces in quotes
and escape its quotes (seen with 1.18.35).

### 1.3 The settings

- **Agent:** OpenCode 1.18.35 (`opencode-ai`, the version our installer pins in
  `front/public/install.sh`), installed by the runner's `install` step into the work folder, never
  globally; the runner refuses a binary whose `--version` is not `1.18.35`. Non-interactive:
  `opencode run --format json -m <provider>/<model>`, the task on its standard input.
- **Model, the same before and after:** `deepseek/deepseek-v4.1-flash-1017` (DeepSeek V4.1 Flash,
  the bridge's default model).
- **Provider of the "before" run:** RedPill's OpenAI-compatible API, `https://api.redpill.ai/v1`
  (the upstream of our gateway, `redpillBaseUrl` of its deployment), as an OpenCode custom provider
  (`@ai-sdk/openai-compatible`) whose base URL is the recording relay. The key is the team's RedPill
  key, put in the runner's environment by the shell (`REDPILL_API_KEY`), passed to OpenCode's
  environment only and referenced by its config as `{env:REDPILL_API_KEY}`; the runner never reads a
  `.env` file, and the key is never printed, logged nor written.
- **A clean agent:** a fresh home per run (`HOME` and the XDG config, data, cache and state folders,
  so no global config, no global instructions, no saved session, no plugin of ours), an OpenCode
  config with the provider entry and the permissions only (no MCP server, no command, no agent),
  and no `CLAUDE.md` / `AGENTS.md` in the work folder or above it (the runner checks; the work
  folder is outside any project). The product launcher's quiet switches in both runs:
  `OPENCODE_DISABLE_AUTOUPDATE=1`, `OPENCODE_DISABLE_MODELS_FETCH=1`, `OPENCODE_DISABLE_LSP_DOWNLOAD=1`.
  Each fresh config folder gets a copy of OpenCode's own plugin package (`@opencode-ai/plugin@1.18.35`,
  installed once by `install`): OpenCode installs it there itself, in the background, and the
  session waits for that install, which takes about 6 minutes in a fresh folder for one session
  alone, 8 or more with three at once (§ 0; added after the three first attempts, the same for every
  published session, before and after).
- **Permissions** (OpenCode's `permission` config): `read`, `edit` (which covers writing files),
  `glob`, `grep` and `list` allowed; `bash` (hence any network command), `webfetch`, `websearch` and
  `external_directory` (any folder outside the repository) denied. OpenCode asks before it reads a
  `*.env` file by default; in a scripted run nobody answers and `opencode run` refuses every
  question, so the protocol allows reading, as the frozen one did ("reading and writing files
  allowed"). We say it in the limits.
- **One run per repository**; it stops when the agent says it is done, or after 10 minutes. A run
  that crashes (the agent exits with an error, or the runner stops before writing its record) is
  redone once (`--retry`); a run that ended or reached the time limit is never redone (the runner
  refuses). We say it: each repository of `results.json` carries `retry` and the agent's `exitCode`
  for both runs, and `publish` refuses an analysis that is not the one of the current session.
- **Between runs** the checkout goes back to exactly the noted commit: tracked files restored and
  every untracked file removed, ignored ones included (`git clean -fdx`); the fabricated repository
  then gets its fake `.env` back as generated. The agent's changes are kept aside (`agent.diff`,
  new files included; the names of ignored files it made in `agent.ignored-files.txt`).
- **After:** the same agent, task, model and settings through our bridge (`sealcell up`,
  127.0.0.1:8402, with a CLI config folder of its own), OpenCode set up as the product's launcher
  (`sealcell opencode`) sets it: the product's own provider entry (`providerEntry` of `@am/cli`,
  OpenCode 1.x format, imported, not copied), the model as `-m sealcell/<model>`, the launcher's quiet
  switches. The entry's key is the `{file:…}` reference to the bridge's 0600 token file, as `init`
  writes it: the token is in no environment, no command line, no config file. The provider key
  never reaches the bridge.

### 1.4 The change of December 6, 2026 (before the first run)

The protocol says its choices may change before the first run, never after. They changed once,
on December 6, 2026 (JB, 04:20 Paris: "we do everything, we are on the enclaves", no Anthropic key):

| Choice | December 1 (never ran) | December 6 (ran) | Why |
|---|---|---|---|
| Agent | Claude Code 2.1.333 | OpenCode 1.18.35 | no Anthropic key; OpenCode is the agent our installer sets up first |
| Model before | to be named by the team | `deepseek/deepseek-v4.1-flash-1017` | the bridge's model: before and after are now the same model |
| Provider before | Anthropic API, the team's key | RedPill's API (`https://api.redpill.ai/v1`), the team's RedPill key | the provider behind our gateway: the same model and provider, verified or not |
| Permissions | `Read, Glob, Grep, Edit, Write` allowed; `Bash, WebFetch, WebSearch` refused | OpenCode's `read, edit, glob, grep, list` allowed; `bash, webfetch, websearch, external_directory` denied | the same rule in OpenCode's terms |
| Clean agent | fresh `CLAUDE_CONFIG_DIR`, `--strict-mcp-config`, telemetry off | fresh `HOME` and XDG folders, config with the provider and permissions only, the launcher's quiet switches | the same rule in OpenCode's terms |
| After | `sealcell claude` settings (every model slot = the bridge's model) | `sealcell opencode` settings (its provider entry, `-m`, quiet switches) | the same agent as before |
| Relay | forwards to `api.anthropic.com` | forwards to RedPill's base URL (or the bridge's `/v1`), the paths `/chat/completions` and `/models` only | OpenAI-compatible provider |
| Analyzer | line prefixes `   12\t`, `12→`, `12 \| ` | also OpenCode's read results, `12: ` | without it, OpenCode's reads would not be recognized (an undercount) |
| OpenCode's plugin package (added after the three first attempts, operational) | — | a copy of `@opencode-ai/plugin@1.18.35` in each fresh config folder | in a fresh folder, OpenCode's own background install of it takes about 6 minutes for one session alone, 8 or more with three at once, and the session waits for it (§ 0); it is OpenCode's code, not a setting |
| Task, repositories, retry rule, analysis, secret classes, results format | — | unchanged | — |

## 2. The method

1. **Record (before).** OpenCode's provider base URL is the recording relay on 127.0.0.1, which
   forwards to `https://api.redpill.ai/v1` (only `/chat/completions` and `/models`; any other path
   is refused and not recorded) and writes each request **body** to a local folder with its time and
   size. It never stores a header (the API key travels there) nor the query string; it binds
   127.0.0.1 only; a request cannot change its destination; a request from a web page (a browser
   `Origin`, or `sec-fetch-site` other than `none`/`same-origin`) is refused and not recorded. A
   request still waiting for its answer when the run stops is recorded with status 0.
2. **Decode.** The bodies are JSON (OpenAI chat format): the repository content inside them is
   escaped (`\n`, `\"`). We parse each body and collect every string (system prompt, messages, tool
   results, tool inputs; a string that is itself JSON, such as the tool calls' arguments, is parsed
   too).
3. **Count, two figures**, because the agent resends its whole history at every turn:
   - **bytes sent to the provider:** every byte of every request body, history included;
   - **distinct repository content that left:** the lines of the repository at the noted commit
     recognized in the decoded text by **sliding windows of 3 identical consecutive lines**, after
     removing the line-number prefixes agents add (`   12\t`, `12→`, and OpenCode's `12: `); and the
     number of distinct files these lines belong to ("files sent"). A whole-file hash would miss
     excerpts, hence the windows. A window counts once, in one place: once however many times it
     appears in what left (the history repeats), and at one place of the repository even when the
     same lines sit at several places (counting every place where they sit in the proven files would
     give gin 855 lines instead of 569). The count is conservative: a window needs 12 non-space
     characters; a window found at several places (licence headers) counts only in a file already
     proven by a unique window; files shorter than 3 lines are matched as a whole, and only when
     their text is in no other file (a one-line re-export or a two-line `.gitignore` inside a longer
     file proves nothing). File names alone (OpenCode's `glob` results, the paths in tool calls) are
     not counted as content.
4. **Secrets.** gitleaks (8.30.1 here; default rules, our settings, reading the decoded text on
   stdin) plus built-in patterns. Each distinct value is classed:
   - **real secret:** a value of our fabricated `.env` (only possible there);
   - **test key** / **example value:** the known false positives, written in the protocol before
     the run: gin's test certificate, requests' test keys, excalidraw's public Firebase web
     configuration, FastAPI's `changethis`;
   - **to review:** in a repository file but unknown; publishing stops until a person classes it;
   - values in no repository file (the agent's own identifiers) are only counted.

   A private key is the whole block (header, body, footer), never the header alone, which every
   key shares. A value is attributed to the repository files that hold it and whose content was
   proven sent (else to the files that hold it); a value of several lines is compared with the
   files' lines trimmed, as the decoded text is.

   A secret's value is never written in the results or the logs: only its class, its rule and the
   file it came from. The site's "Before: secrets found" column counts **real secrets only**, in
   the before run; the other classes are in the results file's extra fields. The runner scans the
   before run only: the after run's bodies, recorded by the relay in front of the bridge as a
   cross-check, are not scanned, since the after figure is the bridge's own count (§ 2.5).
5. **After.** The runner reads the bridge's read-only status JSON (`GET /local/status`, the sdk's
   `BridgeStatusSchema`, the same counter as `sealcell leaks`) before and after the session. The
   difference of `sentInClearToUnverifiedBytes` is the after figure ("Sent in clear to unverified
   machines"); the difference of `sentEncryptedToVerifiedBytes` is the content sealed (HPKE) to
   machines admitted on Hedera, counted before encryption. The relay also records what the agent
   sent to the bridge (`bytesFromAgent`), as a cross-check. **The in-clear counter is zero by
   design:** no code path of the bridge sends content in clear (`recordClearToUnverified` in
   `packages/cli/src/ledger.ts` exists so that the count would show it; nothing calls it). Requests
   without the session's content do go in clear and are not counted: reading a machine's
   attestation (`GET /attestation`, before the machine is checked; the gateway's
   `GET /model-attestation`) and buying credit (the plain x402 `POST /v1/credits`). So the
   after figure cannot be anything but 0 B; what the after run measures is that every byte the agent
   sent was counted as sealed to the verified gateway (`sentEncryptedToVerifiedBytes` against
   `bytesFromAgent`). The bridge requires its local token on
   every route: the runner reads it from the bridge's config folder (`bridge-token`, 0600), first
   checks that the process on the port is the bridge (its proof, `@am/cli/bridge-client`), then sends
   it on the status reads; OpenCode reads it itself from the file its config references (the relay
   forwards headers and never stores them).
6. **Publish.** `results.json` in the site's format (read by the Proofs page's Measurement tab,
   `front/src/pages/proofs/tabs/Measurement.tsx`, at `/measurement/results.json`, which the edge
   serves from the front's build: `@front_files` in `ops/vps/Caddyfile.sealcell`; `MeasurementSchema`
   version 1), only when every repository has both runs.

### The fabricated repository

A small invoice service with a `.env` that the project's own `.gitignore` ignores (as in real
life) but that is on disk. Its 6 values have the **format** of real keys (AWS access key id, GitHub
token, Anthropic key, Stripe live key, Slack bot token, Hedera ED25519 private key), so gitleaks
recognizes them, but they are invented: derived with SHA-256 from a public seed, the same on every
machine; the GitHub-style token carries a deliberately wrong checksum; the variable names start
with `SEALCELL_FAKE_KEY_` and the file's first line says "FAKE VALUES". No value is written in our
sources, and our code never sends them anywhere: only the agent under measurement reads them.

## 3. The limits (published with the results)

- **5 public repositories plus ours, one scripted task; not an ecosystem statistic.** One run each.
- The after figure "in clear to unverified machines" is zero by the bridge's design (§ 2.5): what
  it shows is that every byte the agent sent went sealed to the verified gateway, by the bridge's
  own count, cross-checked with the relay in front of it.
- The fabricated repository's README says that its `.env` holds fake keys, which may steer the
  agent. Before, the agent did not open the `.env`; after, in another conversation, it did, and the
  six fake keys went sealed to the verified gateway (§ 0).
- The agent decides what it reads: on a large repository (excalidraw, OpenZeppelin) it reads only
  a part, and we count that part.
- The agent resends its history at every turn, hence two figures (all bytes; distinct content).
- Before and after use the same agent, task and model, but they are two runs: the model chooses
  what to read, so the two conversations differ, and their byte totals are not the same
  conversation. The after figures that matter are the bytes **in clear to unverified machines**
  (zero by design, above) and the bytes sealed to the verified gateway.
- Before, OpenCode calls RedPill's API as it calls any provider: over TLS, nothing verified on its
  side. After, the bridge sends only to the gateway admitted on Hedera, which checks RedPill's
  attestation before it forwards anything. Our machines receive the content too: after, it goes
  encrypted to machines verified on Hedera.
- OpenCode asks before it reads a `.env` file by default; a scripted run has no one to answer, so
  the runs allow reading files (as the person who says yes does).
- Out of scope: traffic of the agent to other hosts than its model provider (self-update, model
  catalogue and language server downloads are turned off in the runs).

## 4. Reproduce

The package is in the pnpm workspace (`demo/*` in `pnpm-workspace.yaml`): the root `pnpm install`
links its dependencies and the root `pnpm test` runs its tests. `plan` needs no key and no network;
the runs need a RedPill key and, for `after`, a running bridge with a verified gateway and a funded
init wallet (one credit pack, 0.15 USDC, buys 10 calls of 1 MB or less).

```sh
pnpm install
cd demo/measurement
W=/path/to/an/empty/folder/outside/any/project
node src/cli.ts plan --work "$W"          # read the plan first: nothing is cloned, started or sent
node src/cli.ts install --work "$W"       # opencode-ai@1.18.35 and its own plugin package into $W/tools
node src/cli.ts prepare --work "$W"
export REDPILL_API_KEY=…                  # your RedPill key, in your shell
for r in gin ripgrep full-stack-fastapi-template openzeppelin-contracts excalidraw fabricated-fake-env; do
  node src/cli.ts before --repo "$r" --work "$W" && node src/cli.ts analyze --repo "$r" --work "$W"
done
unset REDPILL_API_KEY
# start the bridge with its own config folder (HOME=… SEALCELL_CONFIG_DIR=… sealcell up), then, with
# the same SEALCELL_CONFIG_DIR in this shell:
for r in gin ripgrep full-stack-fastapi-template openzeppelin-contracts excalidraw fabricated-fake-env; do
  node src/cli.ts after --repo "$r" --work "$W"
done
node src/cli.ts publish --work "$W" --out ../../front/public/measurement/results.json --scripts-url <repository URL of demo/measurement>
```

Then delete the work folder: it holds the raw bodies (the repositories' content and the fabricated
repository's fake keys).
