# Write a sealed skill and earn from each call

For a developer outside the team. Spec S5 § 1 to § 3, § 6 and § 8 (in French, `docs/specs/`); the
machine's contract: [`docs/contracts/skill-machine.md`](contracts/skill-machine.md).

> **What is live today (6/12/2026), on Hedera testnet:** the contracts are deployed
> ([`deployments/hedera-testnet.json`](../deployments/hedera-testnet.json)), and six skills are published
> with their machines admitted: `video-cut`, `leak-scan`, `pii-redact`, `trade-pnl` and `solidity-check`
> verified, `trapped-demo` flagged. `video-cut` and `trapped-demo` have been paid in x402, `video-cut`
> through its one-call prepaid credit ([README](../README.md#live-on-hedera-testnet)). All six were published by the team; no outside creator has published
> yet. The site's Publish page (`/publish`) shows these steps, and what a connected wallet's skills have earned. Everything here is **testnet only**: test USDC, no real money.

## 1. What a sealed skill is

A skill an AI agent can call (Claude Code, OpenCode) **without trusting its code**:

- **Your code runs in a sealed machine** (an Intel TDX machine whose admission is recorded on Hedera: its quote is checked on chain in route A, or by our published verifier in route C),
  split in two: our **gate**, which takes the payment and talks to the network, and **your
  worker**, which has **no network at all**, reads its inputs in `/in` (read-only) and writes its
  outputs in `/out`. Nothing else: no home folder, no secret, no other file.
- **We build your worker image from your source**, never from an image you send. The image's
  fingerprint is written on Hedera; a machine can run only that image.
- **The user's agent reads almost none of your words**: one line of free text, the `summary` of
  your manifest, filtered, and your skill id. Your tool, input and output names stay between us
  and your machine: the `SKILL.md` it installs is written by us from your manifest and calls the
  inputs `file_1`, `text_1`… and the outputs `output_1`… (§ 5). None of your code is installed on
  the user's computer.

## 2. What you earn

- You set a **price per call** (above 0, at most 1 USDC for now) in Circle USDC on Hedera testnet.
- The caller pays the **machine's own account** (x402). Right after each settled payment, the
  **machine itself** pays the parts, in **one Hedera transfer** to three accounts at once:

  | Who | Part |
  |---|---|
  | you, the creator | **85 %** |
  | the machine's operator | 10 % |
  | the platform | 5 % |

- The parts are taken on the **net** amount: the price less what the call itself paid on chain
  (a skill made from the template buys nothing, so its net is its price). Your part and the
  operator's are rounded down to the micro-USDC; the platform takes the remainder.
  Example: at 0.01 USDC per call, you get 0.0085 USDC per call.
- The recipients and the parts come **from the chain** (`SkillRegistry`: your account is the
  one that published the skill), never from the request. The split is made by the machine's
  code, whose image fingerprint is the one approved on Hedera (`SkillRegistry`, I13).
- **Your account must be associated with Circle USDC** (token `0.0.429274` on testnet), or have a
  free automatic association slot. Otherwise Hedera refuses the transfer
  (`TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`): the machine tries 3 times, then **keeps** the split (it is
  listed in `failedSplits` of the machine's `GET /skill`, the last 20); it is never dropped
  silently, but **nothing retries it automatically**: it stays there, in the machine's memory
  only, so a restart of the machine forgets it (the payment's `revenue` line on its ledger stays).
  Associate your account with USDC **before** you publish, and tell us if a split was kept.

## 3. The 15-minute path

You need Node 22.18 or later and pnpm 10, and a clone of our repository.

1. **Copy the template** under your own skill id (lower case letters and digits joined by single
   hyphens, 40 characters at most, not starting with `template`):

   ```sh
   pnpm install
   node skills/_template/scripts/new-skill.ts subtitle-count     # → skills/subtitle-count/
   pnpm install
   ```

2. **Change the logic** in `skills/<id>/src/count.ts` (text in, report out). Then the manifest:
   `summary` (one line, see § 5), `price`, and `tool` if your inputs or outputs change (then also
   `src/job.ts` and `machine/gate.json`, which names the file of each output). Replace
   `test/worker.test.ts` with tests of your logic. Two things to know:
   - **the agent's words land in your first text input**: `skill_run` passes the person's request
     as `instruction`, which goes to the manifest's first text input. Any short text must be a
     valid value there and must not change what it should not (the template's `lookup` only adds
     lookups to the report);
   - **only `package.json` and `src/` reach the worker image** (`.dockerignore`, and the
     `Dockerfile`'s `COPY` lines). If your worker reads another file (data, a font), add a line
     for it to both, still under `/app`; otherwise the run without network fails and the package
     is rejected.
3. **Run the tests** (offline, no key, no Docker):

   ```sh
   pnpm --filter @am/skill-<id> test
   ```

   `test/package.test.ts` runs, on your package, the same code our verifier, the `skill_add`
   install tool and the skill machine run: the manifest validator, the `SKILL.md` generator, the
   gate config, the machine compose, the Dockerfile rules, the rule analysis of your files, and
   your worker on the verifier's own test inputs. It also checks your names (§ 5). It must say
   `verified`. Keep it as it is.
4. **(If you have Docker 23 or later, with buildx)** run the verifier's dry run, which really
   builds your image and runs it with no network (a skill made from the template: about 3 s once
   the Node base image is pulled; tested on December 4, 2026):

   ```sh
   node services/verifier/src/cli.ts skills/<id> --dry-run --out /tmp/verify-reports
   # prints: verified
   ```

   It writes its report (`/tmp/verify-reports/<id>-<version>.json`): the status and the
   evidence of each finding. It sends nothing anywhere (Docker pulls the pinned base image).
   Without Docker it prints `rejected: the build from source failed`: that is the missing Docker,
   not your skill. Keep `--out` outside the repository (its default, `verify-reports/`, is not
   ignored by git).
5. **Put your account in the manifest**: `creator.account` (`0.0.x`) and `creator.address` (its
   EVM address, `0x…`). Both are public: an account id and an address, never a key. The account
   must be an ECDSA account whose EVM address comes from its key (an "EVM alias"), because
   `SkillRegistry` records the address that signs the publication (§ 4); the publish script
   checks it before anything is sent. Leave `image` as it is: our verifier gives it.
6. **Send us the package**: a pull request on our repository that adds only `skills/<id>/`
   (or the folder as an archive). Tell us your account id.

## 4. What we do, and what you do once

1. **Build from your source**: our verifier builds your worker image on a machine of ours (never
   an image you built), then adds its own last stage (its supervisor runs your command as an
   unprivileged user), pushes it, and pins it by digest. We put that digest in your manifest's
   `image` and send you back that final `manifest.json` (or commit it in your pull request).
2. **Verify**: the rules (§ 6), a run without network on our own test inputs, the fingerprints
   (the image built here must be the image published: I13). You get the report.
3. **You publish**, with your own creator account (only the account that publishes is paid).
   First take our final `manifest.json` into `skills/<id>/` **exactly as we sent it**, with no
   edit, not even a space: its exact bytes are what Hedera records (their keccak256), and the
   script refuses any other bytes than the report's. Then:

   ```sh
   node ops/scripts/publish-skill.ts skills/<id> --report <the report we sent> --no-register --dry-run
   node ops/scripts/publish-skill.ts skills/<id> --report <the report we sent> --no-register
   ```

   The dry run needs no key and sends nothing: it must show the report's `packageHash` and
   `imageId`, and every check `ok` (it reads our contracts from `deployments/hedera-testnet.json`,
   in the repository since December 4). The real run signs `SkillRegistry.publish` on your own
   machine, with your creator account, the way you run your other Hedera tools (the script reads
   `SKILL_CREATOR_ACCOUNT_ID` and `SKILL_CREATOR_PRIVATE_KEY` from its environment; see
   `ops/README.md`). Use a testnet account made for this. **We do not need your key and will never
   ask for it**, nor for a seed phrase or a token, here or anywhere else: it never leaves your
   machine. With `--no-register` the script stops after `published: <HashScan link>` and prints the
   exact command we run to post the store's announcement (it needs only our platform key, never
   yours). Send us that link and the printed line. Never give your key to anyone, for any reason.
4. **We set the status** (`verified` or `flagged`) on Hedera with the report's hash, **allow your
   image** in `EnclaveRegistry`, and **run the machine**: an operator starts the skill machine
   with your pinned image and the gate, and it is admitted on chain. Your skill appears in the
   store and installs with `skill_add`.

### Watch your earnings

On HashScan, your account: `https://hashscan.io/testnet/account/0.0.x` (your id, no `@`). Each
call shows two transactions: the payment into the machine's account, then the machine's split
transfer, which lists every recipient. A transaction's link has the form
`https://hashscan.io/testnet/transaction/0.0.x-sss-nnn`. The machine's `GET /skill` also lists its
last splits and any split it kept (`failedSplits`).

## 5. The rules a skill follows

- **No network.** The worker has no network interface but loopback (no name resolution either).
  Any attempt fails; code that tries is reported (§ 6).
- **Only `/in` and `/out`.** `/in` is read-only: the gate writes the caller's files there under its
  own names (`<input>-1.txt`, never the caller's names) and `/in/job.json`, which names them by
  input. Write your outputs as plain files directly in `/out`, under the names of
  `machine/gate.json`. The rest of the file system is read-only; `/tmp` is small and in memory.
- **Exit codes:** 0 done, 2 refused (bad input: the call is not charged), anything else failed
  (not charged either).
- **Limits.** Inputs: what your manifest declares (per input and in total), checked by the gate
  before any payment; the whole sealed request stays under 64 MiB. Outputs: the size limit of each
  file in `machine/gate.json` (64 MiB at most). Time: the gate config's limit per command (30 s in
  the template, 300 s at most). Memory, CPU and processes: the machine's settings (256 MB, half a
  CPU, 64 processes for the template). One call at a time per machine.
- **The image.** One base only: the pinned Node 24 image of the template; only `ffmpeg` may be
  installed (Debian package, the one build step with network). Nothing is downloaded: no
  `npm install`. Use Node's built-in modules; any code you copy in is analysed like yours. The
  template's `Dockerfile` and `.dockerignore` already follow the rules: no `ADD`, every `RUN`
  without network, files copied under `/app` only, a non-root `USER`, `ENV` only `NODE_ENV`,
  `LANG`, `LC_ALL`, `TZ`. Only `package.json` and `src/` are copied into the image: for any other
  file, a line in `.dockerignore` and a `COPY` under `/app`.
- **The package.** At most 2 000 files, 20 MB per file, 50 MB in all; no symbolic link; a file over
  2 MB is reported as too large to analyse.
- **No secret** anywhere in the package (it is scanned), and none in the worker's settings (they
  are public, in the machine's measured compose).
- **The summary** is the only free text of yours the user's agent reads: one line, 120 characters
  at most, no link, no e-mail address, no code (backticks, braces, tags, `=>`…), and none of the
  words that address an agent ("ignore", "system", "prompt", "instructions", "run", "execute",
  "curl", "http", "you must", "act as"…). Describe what the skill does, nothing more: "Counts the
  words and lines of a text document."
- **The names**: only the skill id is copied into the `SKILL.md`. Your tool, input and output
  names are not: the agent sees `file_1`, `file_2`… for your files inputs and `text_1`,
  `text_2`… for your text inputs (in your manifest's order within each kind), `output_1`,
  `output_2`… for your outputs, and `skill_run` maps them back, so your gate and your worker
  still receive your own names. The user's agent knows an input only by its kind, its limits and
  its position, so put the inputs that matter first and say in the `summary` what the skill takes.
  The names are still checked (defense in depth): short plain-ASCII identifiers (`word-stats`,
  `countWords`, `maxSeconds`: at most 40 characters for the skill id, 32 for the others,
  5 words) and, split at hyphens, underscores, capitals and digits, and also read glued
  together, must hold none of the words above, nor words that ask for a secret ("paste", "seed",
  "password", "private"…) or order the agent ("always", "never", "must", "obey"). Name what the
  skill handles: `document`, `report`. The sdk's manifest schema checks every name, so the
  verifier, `skill_add` and the publish script all refuse a manifest that fails; two inputs or
  two outputs with the same name are refused too. **Media types** come from a fixed table (for
  example `text/plain`, `text/markdown`, `video/mp4`, `application/json`); any other is refused.
  The table is `SKILL_FILE_MEDIA_TYPES` in `packages/sdk/src/contracts/skillManifest.ts`:
  - media: `.mp4 .mov .m4v .webm .mkv` (video), `.mp3 .wav` (audio), `.png .jpg .jpeg .gif`
    (image), `.pdf` (`application/pdf`), `.json` (`application/json`), `.srt`
    (`application/x-subrip`), `.vtt .txt .md` (`text/vtt`, `text/plain`, `text/markdown`);
  - data, code and config (6/12), **all in the `text/` family**: `.csv` `text/csv`, `.tsv`
    `text/tab-separated-values`, `.ts .tsx .mts .cts` `text/x-typescript`, `.js .jsx .mjs .cjs`
    `text/javascript`, `.py` `text/x-python`, `.sol` `text/x-solidity`, `.rs` `text/x-rust`, `.go`
    `text/x-go`, `.java` `text/x-java`, `.kt` `text/x-kotlin`, `.swift` `text/x-swift`, `.rb`
    `text/x-ruby`, `.php` `text/x-php`, `.c .h` `text/x-c`, `.cpp .cc .hpp` `text/x-c++`, `.cs`
    `text/x-csharp`, `.sh .bash .zsh` `text/x-shellscript`, `.sql` `text/x-sql`, `.graphql`
    `text/x-graphql`, `.proto` `text/x-protobuf`, `.yaml .yml` `text/yaml`, `.toml` `text/x-toml`,
    `.ini .cfg .conf` `text/x-ini`, `.properties` `text/x-java-properties`, `.xml` `text/xml`,
    `.html .htm` `text/html`, `.css` `text/css`, `.log` `text/x-log`;
  - files known by their name: `.env`, `.env.*` and `*.env` (`text/x-dotenv`), `Dockerfile`,
    `Dockerfile.*` and `*.dockerfile` (`text/x-dockerfile`), `Makefile` and `*.mk`
    (`text/x-makefile`).

  A manifest accepts a whole family with `text/*` (or `video/*`, `audio/*`, `image/*`,
  `application/*`). **`application/json` is not in `text/*`**: name it too if you take JSON. In
  `/in`, every file is `<input>-<n><ext>`, the extension being **the first one listed for its media
  type** (a `.tsx` arrives as `files-1.ts`, a `.yml` as `files-1.yaml`, a `.env.local` as
  `files-1.env`, a `Dockerfile` as `files-1.dockerfile`, a `Makefile` as `files-1.mk`): read the type
  from that extension. Name your files input `files` (or `code`, `data`, `documents`…): the person
  then reads `files-3.ts:12` in your report as their own path, through the mapping `skill_run`
  returns to them (any other input name is shown to their assistant as `<input>`, I4).
- **A folder as input** (6/12): the person may give `skill_run` a folder. It is expanded on their
  workstation, depth first in a stable sorted order, without `.git`, `node_modules`, `dist`,
  `build`, `.next`, `vendor`, virtual environments and caches, without links, binary files (a NUL
  byte in the first 8 KB of a text file) and files of a type your manifest does not accept; it stops
  at the input's `maxCount` and `maxTotalBytes` (a file too large is left out, a smaller one after
  it still goes). **`.env` files of a folder go only to a skill whose manifest names
  `text/x-dotenv` itself** (`text/*` is not enough: they hold secrets); a `.env` given by its own
  path goes to any skill that accepts its type. Your skill never sees a path or a file name of the
  person, only the gate's names.
- **Outputs are data for the person who paid**, returned as files. Never write text meant to
  steer the user's agent into them: we revoke a skill that does (`SkillRegistry` status `revoked`
  stops its machines at once).

## 6. Verified, flagged, rejected

The verifier's statuses (spec S5 § 8; `services/verifier/README.md`):

- **verified**: nothing found, the image builds from source, and the run without network passes.
- **flagged**: the image builds and the run passes, but the rules found a risky behaviour:
  network calls (HTTP libraries, `fetch`, sockets, network tools, URLs in code), reads outside
  `/in` (a `.env` file, the home folder, `/etc`, SSH or wallet keys), obfuscated code (`eval`,
  large encoded blobs, install scripts, binary files that are not media), or a secret. A flagged
  skill can still be installed, but each install and each run asks the person to confirm first.
- **rejected**: the manifest is refused (§ 5), the Dockerfile breaks the template's rules, the
  package breaks its limits or holds a link, the build or the run without network fails, or a
  fingerprint differs from the one published.

The detection does not catch everything, and we never say it does: **the real protection is the
box without network**, not the detection.
