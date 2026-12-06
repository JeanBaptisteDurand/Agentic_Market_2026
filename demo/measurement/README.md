# `@am/measurement`: what one coding session sends out, before and after

The measured figure of the project: the same scripted task, run by the same coding agent (OpenCode
1.18.35) with the same model (DeepSeek V4.1 Flash) on public repositories, first against its usual
model provider (RedPill's API, through a recording relay), then through our bridge (whose own leak
counter gives "Sent in clear to unverified machines"). The method, the frozen choices (changed once,
on December 6, 2026, before the first run), the limits and the results are in
[`docs/measurement.md`](../../docs/measurement.md).

**Measurement only.** The relay binds 127.0.0.1, forwards only to the configured provider, and never
stores a header. Tests never run an agent and never touch the network.

## Pieces

| File | What it does |
|---|---|
| `src/relay.ts` | the recording relay: a local proxy the agent points at (the base URL of OpenCode's provider); forwards only `/chat/completions` and `/models` under the provider's base URL; records each request body, its time and size; never a header, never the query string |
| `src/decode.ts` | decodes the JSON bodies (messages, tool results, tool inputs; `\n`, `\"`) into text |
| `src/repoIndex.ts` | recognizes repository content: sliding windows of 3 identical lines, line-number prefixes removed, conservative |
| `src/secrets.ts` | gitleaks (stdin, our settings) on the decoded text plus built-in patterns; classes: real secret, test key, example value, to review; never a value in the output |
| `src/analyze.ts` | the two figures (all bytes sent; distinct repository content) and the secrets of one session |
| `src/fixture.ts` | the fabricated repository with a FAKE `.env` (key-shaped values derived from a public seed, names marked `SEALCELL_FAKE_KEY_…`) |
| `src/protocol.ts` | the frozen protocol: the 5 repositories and their commits, task A, the settings (agent, model, provider, OpenCode permissions), the known false positives, the limits |
| `src/run.ts`, `src/cli.ts` | the runner: plan (dry run), install (the pinned OpenCode, in the work folder), prepare, before, after, analyze, publish |
| `src/results.ts` | the results file: `MeasurementSchema` of `@am/sdk` (version 1, read by the site) plus extra fields the site ignores |

## Commands

The package is in the pnpm workspace (`demo/*`): the root `pnpm install` links its dependencies
and the root `pnpm test` runs its tests. `plan` needs no key and no network (it prints the frozen
settings, the task, the 5 repositories at their commits and the steps, and exits 0).

```sh
cd demo/measurement
node src/cli.ts plan                     # the dry run: settings, task, repositories, steps
node src/cli.ts install                  # opencode-ai@1.18.35 and its plugin package into the work folder (never globally)
node src/cli.ts prepare                  # clone, check out the noted commits (refused if HEAD differs)
export REDPILL_API_KEY=…                 # the provider key, in YOUR shell (never in a file the runner reads)
node src/cli.ts before --repo gin        # one session per repository, ≤ 10 minutes
node src/cli.ts analyze --repo gin
# start the bridge (sealcell up) with a verified gateway, in a shell whose SEALCELL_CONFIG_DIR is the
# bridge's config folder (the runner reads its token file there), then:
node src/cli.ts after --repo gin
node src/cli.ts publish --out ../../front/public/measurement/results.json \
  --scripts-url https://github.com/JeanBaptisteDurand/Agentic_Market_2026/tree/main/demo/measurement
```

Options: `--work <dir>` (default: a folder in the system's temporary folder; it must have no
`CLAUDE.md` or `AGENTS.md` above it), `--retry` (redo a run once, only if it crashed: the agent
exited with an error or no record was written; the first attempt is kept aside and `results.json`
says `retry: true`), `--bridge-port <n>`, `--agent-bin <path>` (another OpenCode binary; its
`--version` must still say 1.18.35). `relay` and `fixture` run the relay or write the fabricated
repository alone.

Each session starts OpenCode with a fresh home (its own config, data, cache and state folders, the
config folder holding a copy of OpenCode's own plugin package `@opencode-ai/plugin@1.18.35`, which
`install` fetched once: in a fresh folder, OpenCode's own background install of it takes about 6
minutes for one session alone, 8 or more with three at once, and the session waits for it; the three
first attempts stopped during that wait are told in [`docs/measurement.md`](../../docs/measurement.md)
§ 0), a config with the provider entry and the permissions only, the product launcher's quiet switches
(`OPENCODE_DISABLE_AUTOUPDATE`, `OPENCODE_DISABLE_MODELS_FETCH`, `OPENCODE_DISABLE_LSP_DOWNLOAD`),
and the task on its standard input, verbatim (`opencode run` wraps a message argument that contains
spaces in quotes). Before: the provider `redpill` (base URL = the relay, key `{env:REDPILL_API_KEY}`).
After: the product's own provider entry (`providerEntry` of `@am/cli`, imported, not copied), its base
URL the relay in front of the bridge, its key the `{file:…}` reference to the bridge's token.

The work folder holds raw data (request bodies, the agent's output and diff): it contains the
repositories' content and the fabricated repository's fake keys. It stays local; only `publish`
writes something meant to be shared, and that file has counts, paths and classes only.

## Tests

`pnpm --filter @am/measurement test` (offline, no key): the relay never stores a header or the query
string; it binds 127.0.0.1 only, cannot be pointed elsewhere by a request, forwards only the allowed
API paths, refuses web pages, and records a request still in flight at close; the analyzer on
recorded sample bodies (escaped JSON, excerpts with line numbers, OpenCode's `<n>: ` read results,
repeated history); the secret classes with no value in the output (and with the real gitleaks when
it is installed); the runner installs OpenCode in the work folder only, refuses a wrong commit, a
missing key, another agent version, an instruction file above the work folder; the after run's
OpenCode config is the product launcher's own entry; a full offline run (local git, a fake OpenCode,
a fake provider and bridge) whose results parse with the site's own schema.
