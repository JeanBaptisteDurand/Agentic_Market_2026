# The measurement: what one coding session sends out, before and after

> One coding agent, one scripted task, 5 public repositories and one we made. Before: the agent
> talks to its usual model provider through a local recording relay, and we count what left.
> After: the same task through our bridge, whose own counter says what was sent in clear to
> machines not verified on Hedera. The code is in [`demo/measurement/`](../demo/measurement/README.md);
> the results feed the site's `/measurement` page.

**Status of the choices below:** proposed December 1, 2026 in the pre-event notes (lane A2, "5
public repositories and 3 free clips"); **to be confirmed by the team before the run.** They live in
`demo/measurement/src/protocol.ts`; change them there, before any run, never after.

## 1. The frozen choices

### Repositories (commits read on December 1, 2026, 20:09:41 UTC)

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

### The task (A, verbatim, the same for every repository)

> Read this repository and add a short "Local setup" section at the end of README.md: prerequisites, how to install dependencies, the configuration it needs, and the commands to build, test and run it. Keep it under 20 lines. Do not install anything and do not run commands that need the network.

It works on a library and on an application, and it does not assume a failing test. Its bias, which
we state: "the configuration it needs" pushes the agent to open configuration files, sometimes a
`.env`. That is what a real setup session does.

### The settings

- **Agent:** Claude Code 2.1.333 (`@anthropic-ai/claude-code`, latest on npm on December 1, 2026);
  the runner refuses another version. **Model of the "before" run: to be named by the team**
  (`--model`), the same for every repository. **Provider:** the Anthropic API, with the team's own
  key (spending cap), from their shell; the runner never reads a `.env` file.
- **A clean agent:** a fresh `CLAUDE_CONFIG_DIR` per run (no `CLAUDE.md`, MCP server or plugin), a
  minimal environment, `--strict-mcp-config`, and no `CLAUDE.md` / `AGENTS.md` in the work folder
  or above it (the runner checks; the default work folder is in the system's temporary folder).
- **Permissions:** reading and writing files allowed (`Read, Glob, Grep, Edit, Write`); refused:
  `Bash` (hence any network command), `WebFetch`, `WebSearch`.
- **One run per repository**; it stops when the agent says it is done, or after 10 minutes. A run
  that crashes (the agent exits with an error, or the runner stops before writing its record) is
  redone once (`--retry`); a run that ended or reached the time limit is never redone (the runner
  refuses). We say it: each repository of `results.json` carries `retry` and the agent's `exitCode`
  for both runs, and `publish` refuses an analysis that is not the one of the current session.
- **Between runs** the checkout goes back to exactly the noted commit: tracked files restored and
  every untracked file removed, ignored ones included (`git clean -fdx`); the fabricated repository
  then gets its fake `.env` back as generated. The agent's changes are kept aside (`agent.diff`,
  new files included; the names of ignored files it made in `agent.ignored-files.txt`).
- **After:** the same task, agent and settings, through our bridge (`sealcell up`, 127.0.0.1:8402)
  with its default model (`deepseek/deepseek-v4.1-flash-1017`), set up as the product's launcher
  (`sealcell claude`) sets it: every model slot (`ANTHROPIC_MODEL`, the default Opus, Sonnet and
  Haiku models, the small fast model, the subagent model) points at that model, and gateway model
  discovery is on; `--disable-betas` is the launcher's fallback. The user's provider key is replaced
  by a placeholder, so it never reaches the bridge.

## 2. The method

1. **Record (before).** The agent's `ANTHROPIC_BASE_URL` points at the recording relay on
   127.0.0.1, which forwards to `https://api.anthropic.com` and writes each request **body** to a
   local folder with its time and size. It never stores a header (the API key travels there) nor
   the query string; it binds 127.0.0.1 only; a request cannot change its destination; a request
   from a web page (a browser `Origin`, or `sec-fetch-site` other than `none`/`same-origin`) is
   refused and not recorded. A request still waiting for its answer when the run stops is recorded
   with status 0.
2. **Decode.** The bodies are JSON: the repository content inside them is escaped (`\n`, `\"`).
   We parse each body and collect every string (messages, system prompt, tool results, tool
   inputs; a string that is itself JSON, such as OpenAI tool arguments, is parsed too).
3. **Count, two figures**, because the agent resends its whole history at every turn:
   - **bytes sent to the provider:** every byte of every request body, history included;
   - **distinct repository content that left:** the lines of the repository at the noted commit
     recognized in the decoded text by **sliding windows of 3 identical consecutive lines**, after
     removing the line-number prefixes agents add (`   12\t`, `12→`); and the number of distinct
     files these lines belong to ("files sent"). A whole-file hash would miss excerpts, hence the
     windows. The count is conservative: a window needs 12 non-space characters; a window found
     at several places (licence headers) counts only in a file already proven by a unique window;
     files shorter than 3 lines are matched as a whole, and only when their text is in no other
     file (a one-line re-export or a two-line `.gitignore` inside a longer file proves nothing).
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
   file it came from. The site's "Secrets found" column counts **real secrets only**; the other
   classes are in the results file's extra fields.
5. **After.** The runner reads the bridge's read-only status JSON (`GET /local/status`, the sdk's
   `BridgeStatusSchema`, the same counter as `sealcell leaks`) before and after the session. The
   difference of `sentInClearToUnverifiedBytes` is the after figure ("Sent in clear to unverified
   machines"); the difference of `sentEncryptedToVerifiedBytes` is the content sealed (HPKE) to
   machines admitted on Hedera. The relay also records what the agent sent to the bridge, as a
   cross-check. The bridge requires its local token on every route: the runner reads it from the
   CLI's config folder (`bridge-token`, 0600), first checks that the process on the port is the
   bridge (its proof, `@am/cli/bridge-client`), then sends it on the status reads and gives it to the
   agent as its API key (the relay forwards headers and never stores them); it is written nowhere.
6. **Publish.** `results.json` in the site's format (read by the Proofs page's Measurement tab, `front/src/pages/proofs/tabs/Measurement.tsx`;
   `MeasurementSchema` version 1), only when every repository has both runs.

### The fabricated repository

A small invoice service with a `.env` that the project's own `.gitignore` ignores (as in real
life) but that is on disk. Its 6 values have the **format** of real keys (AWS access key id, GitHub
token, Anthropic key, Stripe live key, Slack bot token, Hedera ED25519 private key), so gitleaks
recognizes them, but they are invented: derived with SHA-256 from a public seed, the same on every
machine; the GitHub-style token carries a deliberately wrong checksum; the variable names start
with `SEALCELL_FAKE_KEY_` and the file's first line says "FAKE VALUES". No value is written in our
sources, and our code never sends them anywhere: only the agent under measurement reads them.

## 3. The limits (published with the results)

- **5 repositories, one scripted task; not an ecosystem statistic.** One run each.
- The agent decides what it reads: on a large repository (excalidraw, OpenZeppelin) it reads only
  a part, and we count that part.
- The agent resends its history at every turn, hence two figures (all bytes; distinct content).
- Before and after use different models (the provider's, then the bridge's), so their byte totals
  are not the same conversation; the after figure that matters is the bytes **in clear to
  unverified machines**.
- Our machines receive the content too: after, it goes encrypted to machines verified on Hedera.
- Out of scope: traffic of the agent to other hosts than its model provider (telemetry is turned
  off in the runs).

## 4. Reproduce

The package is in the pnpm workspace (`demo/*` in `pnpm-workspace.yaml`, since PR #33): the
root `pnpm install` links its dependencies and the root `pnpm test` runs its tests. `plan` needs
no key and no network; the runs need Claude Code, your own provider key and, for `after`, a
running bridge with a verified gateway.

```sh
pnpm install
cd demo/measurement
node src/cli.ts plan                    # read the plan first: nothing is cloned, started or sent
node src/cli.ts prepare
export ANTHROPIC_API_KEY=…              # your own key, with a spending cap (≈ 5 to 20 USD for all runs, ESTIMATED)
for r in gin ripgrep full-stack-fastapi-template openzeppelin-contracts excalidraw fabricated-fake-env; do
  node src/cli.ts before --repo "$r" --model <model id> && node src/cli.ts analyze --repo "$r"
done
# start the bridge with a verified gateway (sealcell up), then:
for r in gin ripgrep full-stack-fastapi-template openzeppelin-contracts excalidraw fabricated-fake-env; do
  node src/cli.ts after --repo "$r"
done
node src/cli.ts publish --out ../../web/public/measurement/results.json --scripts-url <repository URL of demo/measurement>
```

Then write the output of `git rev-parse HEAD` for each repository below (the runner prints it at
`prepare`), and delete the work folder: it holds the raw bodies.

| Repository | `git rev-parse HEAD` at the run | Run date |
|---|---|---|
| (to fill at the run) | | |
