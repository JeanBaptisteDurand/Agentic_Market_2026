# The sealed skill template (`template-word-count`)

The smallest real sealed skill, to copy: it counts the words and lines of a text document and
returns a short JSON report. It is a **template**: we never publish it as it is (its id starts
with `template-`, and its image and creator are placeholders that `publish-skill` refuses).

The whole path for a creator, what they earn and the rules: [`docs/creators.md`](../../docs/creators.md).

## Make your skill from it

```sh
node skills/_template/scripts/new-skill.ts <your-skill-id>    # copies it to skills/<your-skill-id>/
pnpm install
# change src/count.ts (the logic), the manifest's summary, price and tool, and test/worker.test.ts
pnpm --filter @am/skill-<your-skill-id> test
```

## What is in it

| File | What it is | Do you change it? |
|---|---|---|
| `manifest.json` | the skill's id, version, one-line summary, tool (inputs and outputs), price, split, image, creator | yes: `summary`, `price`, `tool`, `creator`; `image` is given by our verifier |
| `src/count.ts` | the logic: text in, report out, nothing else | yes: this is your skill |
| `src/job.ts` | reads `/in/job.json` and the input files (plain files only, no link, size limits), writes `/out` | only if your inputs or outputs change |
| `src/cli.ts` | the worker's command: `node src/cli.ts --in /in --out /out`; exit 0 done, 2 refused, 1 failed | rarely |
| `Dockerfile`, `.dockerignore` | the worker image, written the way the verifier accepts it: the pinned Node base, no install, no network, files under `/app` only, a non-root user. **Only `package.json` and `src/` reach the image** | only to add a file the worker reads outside `src/`: a line in `.dockerignore` and a `COPY` under `/app` |
| `machine/gate.json` | the gate's settings: driver `single`, the file of each output in `/out` and its size limit, the time limits | the outputs, if they change |
| `machine/compose.example.json` | the operator's settings for the skill machine (we fill the TODOs) | no |
| `test/checks.ts`, `test/names.ts`, `test/package.test.ts` | the offline checks of the verifier, `skill_add` and the skill machine, on this package, and the check of the names (id, tool, inputs, outputs) | no: they must stay green |
| `test/worker.test.ts` | the template's own logic tests | yes: replace them with yours |
| `test/template.test.ts`, `scripts/` | the template's own checks and the copy script (not copied) | — |

## How it runs

In the skill machine the worker has **no network** (`network_mode: none`), reads `/in`
(read-only) and writes `/out`, as user 10001, under our supervisor, 30 s at most per call here
(`machine/gate.json`). The gate (ours) takes the payment, writes the caller's file in `/in` under
its own name (`document-1.txt`) with `/in/job.json`:

```json
{ "document": ["document-1.txt"], "lookup": "sealed network" }
```

and returns `/out/report.json` to the caller, sealed. For the document `# Notes`, a blank line,
`Sealed skills have no network.`:

```json
{ "v": 1, "words": 6, "uniqueWords": 6, "lines": 3, "characters": 40,
  "top": [{ "word": "have", "count": 1 }, { "word": "network", "count": 1 }, "…"],
  "lookup": [{ "word": "sealed", "count": 1 }, { "word": "network", "count": 1 }] }
```

**The first text input receives the agent's words.** `skill_run` passes the person's request as
`instruction`, which goes to the manifest's first text input (here `lookup`). Design that input so
that any short text is a valid value and changes nothing it should not: here, "count the words of
notes.md" only adds lookups ("count", "the"…), never a different total or top list.

Try the worker on your machine:

```sh
mkdir -p /tmp/in /tmp/out && cp README.md /tmp/in/document-1.md
echo '{"document": ["document-1.md"]}' > /tmp/in/job.json
node skills/_template/src/cli.ts --in /tmp/in --out /tmp/out && cat /tmp/out/report.json
```

## Tests

`pnpm --filter @am/skill-template test` (offline, no key, no Docker).
