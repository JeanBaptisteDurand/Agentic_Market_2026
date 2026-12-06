# Front: landing and Chat

The public face of Sealy (technical name `sealcell`): a landing that leads with the private AI in Claude Code and
OpenCode and plays the trapped button demo, a Chat page (formerly the Market: the sealed machines and online agents on
Hedera, a chat with the mascot Sealy, the sealed services, a guided tour), a Technology page (each piece, how it works,
its proof) and a Publish page (a read-only wallet, publishing a skill or an agent).
Vite 7, React 19, TypeScript, Tailwind 4, GSAP, Lenis, Motion and three.js for the dithered seal head. Design,
layout, motion and copy style: Florent's.

It is the `@am/front` package of the workspace:

```sh
pnpm install                         # at the root of the repository
pnpm --filter @am/front dev          # dev server, http://localhost:5321, with the proxies below
pnpm --filter @am/front build        # static files in front/dist
pnpm --filter @am/front preview      # the built site, served with the site's Content-Security-Policy header
pnpm --filter @am/front typecheck    # the front's own TypeScript (5.9), sources and tests
pnpm --filter @am/front test         # Vitest, offline
```

## Pages

| Path | Page |
|---|---|
| `/` | the hero (private AI in Claude Code, or in OpenCode, and the install line), The problem (the trapped button demo, then The fix: the animated schema), Built for Hedera, then our three arguments (the private AI, agents under your rules, agents that earn in an open market, each with Sealy's line, a line schema, a live sheet and its Proofs tab), the live receipts, the live count of verified machines |
| `/chat` (alias `/market`, its name until December 5) | the sealed machines and online agents with search, a chat console with Sealy and preset requests, the services with a "Use in chat" switch on each skill (kept in the browser; the switched-on skills become Sealy's tools: `trapped-demo` runs for real after a Run / Skip card, `video-cut` is explained with its `/sealy-run` command), a compact "Connect wallet" (read only until the visitor signs a command): the visitor's own agents are listed, paused, resumed or stopped from the chat, each command confirmed by a card then signed in their own wallet (`src/ai/agents.ts`); a "Tour" button and a guided tour (driver.js) |
| `/technology` | the machines, payments, sealed skills, online agents, private AI, identity and discovery, and the open market with its tokenomics (the 85/10/5 split, votes bound to paid receipts, the creators' pool and its first epoch on Hedera): how each works, with its proof page and HashScan links; live figures from the indexer; our guarantees |
| `/publish` | the open market's door: "Your wallet" (connect a browser wallet, read only: its Hedera account, whether it can receive Circle USDC, the skills it published with what they earned, its online agents) and two tabs, "Publish a skill" (six steps, in the order of `docs/creators.md` § 4: the template, the tests, the pull request, our build and report with the final manifest, the creator's own publication on Hedera with that manifest, then our status on `SkillRegistry` and the sealed machine; then the 85/10/5 split, votes and the creators' pool) and "Publish an agent" (a recipe, our review, the fleet host's next image; its creator paid from the creators' pool under rule v2, live: 30 % of each epoch's pool to the validated templates in use, none paid today since every template is ours); `/publish#agent` opens the second tab |

Since December 5 the front also serves the Proofs page (`src/pages/proofs/`, eight tabs) at the explorer's old URLs, the explorer (`web/`) keeping every other path; it is linked from the navigation, the footer and each
Chat card: `/proofs`, `/skills`, `/skills/<id>`, `/agents`, `/agents/<name>?owner=<0.0.x>`, `/templates`,
`/data-seller`, `/inference`, `/trapped`, `/measurement`.

## Data

Everything shown is read from our indexer (`services/api`) on the same origin, never from a hard-coded host
(`src/data/api.ts`), checked against the indexer's shapes (`src/data/indexer.ts`: an answer that does not fit is an
error, never shown half-read) and converted to the page's shapes (`src/data/live.ts`):

| What | Read from |
|---|---|
| Chat agents | `GET /api/machines` (each sealed machine, admitted now or not), `GET /api/ledger` (its last call), `GET /api/health` then `GET /api/fleet?owner=<demoOwner>` (the online agents) |
| Chat services | `GET /api/skills` (the published skills; `trapped-demo` is sealed and flagged), the private AI (from 0.015 USDC a call, `AI_UNIT_PRICES` of `@am/sdk`) and the data seller's snapshot (its current price from its books) when their machines are admitted |
| Receipts (landing) | `GET /api/ledger?kind=revenue`: the newest paid calls whose settlement the indexer verified, every 12 s |
| Verify (landing) | `GET /api/machines`: the machines verified now, `EnclaveRegistry` on HashScan, and `/proofs` |
| Arguments (landing) | `GET /api/machines` (the AI machine admitted now), `GET /api/ledger?limit=500` (its settled payments; the data seller's settled sales and the AI costs it paid), `GET /api/skills` (published, verified), `GET /api/health` then `GET /api/fleet?owner=<demoOwner>` (the demo owner's agents and their newest decision), one read for the three chapters, every 30 s (`src/sections/argsData.ts`). The dated proofs they cite (the first outside buyer, the first epoch and its vote) are in one file, `src/sections/recorded.ts` |
| Technology | `GET /api/machines` (verified now, routes), `GET /api/skills` (verified, flagged), `GET /api/ledger?kind=revenue&limit=500` (paid calls whose settlement is verified), `GET /api/health` (the deployment's contracts and topics, so no Hedera id is written in the front), every 30 s (`src/data/tech.ts`) |
| Publish | `GET /api/skills` (the store, and a wallet's own skills by the address that published them, with `creatorEarnings`), `GET /api/templates`, every 30 s; for a connected wallet, the testnet mirror node (`/api/v1/accounts/<0x…>`, then its Circle USDC association) and `GET /api/fleet?owner=<0.0.x>` (`src/lib/wallet.ts`). The wallet is EIP-1193 (`window.ethereum`): the page asks for the address and the chain only, never a signature, and keeps nothing |
| Chat | a typed question goes to the private AI, sealed in the browser (below); the chips stay scripted |
| Run (Chat) | `trapped-demo` only, for real, paid by our demo account: `POST /demo-runner/run`, `GET /demo-runner/run/<id>`, then `GET /attacker/feed?run=<id>` for what the attacker received. The other services show the real way to run them (the command line, x402), never a fake success |

Sealy's chips and the fallbacks are scripted over the real catalogue; Sealy never recommends a trade or an asset.
Every account, call and price links to HashScan testnet.

## The private AI in the chat (`src/ai/`)

A typed question is answered by the real private AI, sealed **in the browser** (spec S2; the demo runner's AI relay,
`services/demo-runner/src/ai.ts`, sees a hash and ciphertext only):

1. the working folder (Folder button at the bottom edge of the console, `data-tour="folder"`) is read in the browser
   (`src/ai/folder.ts`: text files only, 64 KB each, 256 KB and 300 files in all; `node_modules`, `.git`, build
   output, dot-folders, lockfiles and `.env`/key files skipped), kept in memory only;
2. the gateway is checked from the browser: the admitted `inference` machine of `GET /api/machines` must be the one
   `GET /demo-runner/ai/health` names, and `EnclaveRegistry` (address from `deployments/hedera-testnet.json`, built in)
   is read through Hedera's public relays (`isAdmitted`, then `admissionOf` for the HPKE key, never the machine's);
3. the OpenAI body (system message with the real catalogue and the folder, the last turns, the question, 6000
   tokens, the tools) is hashed (`sha256(JSON.stringify(body))`, the string the gateway hashes for the credit proof),
   `POST /demo-runner/ai/credit` gives a credit for that hash, the inner request is sealed with `sealRequest` of
   `@am/sdk` and posted to `/demo-runner/ai/sealed`; the answer is opened and its signed receipt checked (signer = the
   admitted gateway, role `inference`, payer = our demo account, request hash = what we sent);
4. the model may call the page's tools, run in the browser with the page's own APIs (`src/ai/tools.ts`: the catalogue,
   the admissions, the paid calls, the switched-on skills, the visitor's own agents), and, with a folder, the coding
   tools below; 8 sealed answers (8 paid rounds) at most per question, the count shown;
5. any failure says why in one line and Sealy answers from its script. The chats are kept in this browser only
   (`localStorage`, keys `sealcell-chat-…`, `src/ai/history.ts`); a folder keeps its name and paths, never its text.

### Like a coding assistant in a terminal (`src/ai/slash.ts`, `codeTools.ts`, `plan.ts`, `transcript.ts`, `Terminal.tsx`)

The chat reads and behaves like Claude Code or OpenCode, online and sealed:

- **Slash commands.** Typing `/` opens a menu above the input (↑ ↓ move, Enter or Tab picks, Esc closes). A command
  answers in the thread and is never sent to the model; only `/run trapped-demo` pays anything (our demo account, as
  the Run button). The OpenCode names are aliases.

  | Command | Aliases | What it does |
  | --- | --- | --- |
  | `/help` | `/sealy`, `/?` | the commands and the keys |
  | `/clear` | `/new` | a new conversation (the old one stays in `/chats`) |
  | `/folder` | | opens the working folder panel |
  | `/skills [on\|off <skill>]` | `/sealy-skills` | the store with the Use in chat switches; switches one |
  | `/run <skill>` | `/sealy-run` | trapped-demo for real here; any other skill, the exact OpenCode or Claude Code line |
  | `/agents` | `/sealy-agents` | the connected wallet's agents (state, caps, last decision) and the templates (`/api/templates`); a launch here with `/launch`, or in the terminal |
  | `/launch [resume [name] \| dca <name> <usdc> [per day] [days] \| threshold <name> <usdc> [%] [days]]` | | alone: the two templates and their questions; with arguments: the same launch as the `launch_agent` tool (below); `resume` continues a stopped launch |
  | `/proofs` | `/sealy-proofs` | the machines admitted on Hedera now, with their HashScan links |
  | `/model` | `/models` | the model that answers and the gateway's prices; this free chat cannot switch (the relay buys credits for one model; in OpenCode or Claude Code you choose) |
  | `/cost` | | this conversation's sealed answers, USDC and signed receipts, paid by the shared test wallet |
  | `/plan` | `/todos` | the plan Sealy keeps |
  | `/chats` | `/sessions`, `/resume` | the past conversations kept in this browser |

- **Coding tools**, run in the browser on the folder (the writable handle in Chrome and Edge, the folder read in memory
  elsewhere), with the folder's filters: `list_files`; `glob {pattern, path?}` (`**`, `*`, `?`, `{a,b}`, `[ab]`; a
  pattern without `/` matches the name at any depth; 200 paths at most); `grep {pattern, glob?, path?, ignore_case?,
  literal?}` (a JavaScript regular expression or an exact text, `path:line: text`, 100 lines at most, 20 per file);
  `read_file {path, offset?, limit?}` (400 lines by default, the total and how to read on); with a writable folder,
  `write_file` and `edit_file` (below). A read-only folder gets the reads, never the writes.
- **A plan list**: `update_plan {steps: [{text, status: pending | in_progress | done}]}`, offered with a folder; the
  page shows it in the thread at each change and gives it back to the model with the next question (`/plan` shows it).
- **The transcript**: each tool call is one compact row (the tool, its argument, a short result such as `3 files`,
  `2 matches in 1 file`, `+2 −1, applied`), a `<details>` that expands to the full output; the model's text between its
  tool rounds is shown as it comes; every write is a change card (below).
- **The status line** under the input: the model, the sealed gateway's address, the sealed answers and the USDC the
  shared wallet paid in this conversation, the folder (edit or read), and the keys.
- **Keys**: Enter sends, Shift+Enter is a new line, ↑ and ↓ recall the earlier prompts, Esc (or the Stop button that
  replaces Send) interrupts the running answer: no more sealed answer or tool round is asked, open cards count as
  Skip, and what was already paid is said. Sending a prompt also finishes at once whatever Sealy was still typing.

### The folder Sealy can edit (`src/ai/workspace.ts`, `fileTools.ts`, `changes.ts`, `ChangeCard.tsx`)

Where the browser has `window.showDirectoryPicker` (Chrome, Edge and other Chromium browsers, on https or
localhost), the folder panel offers "Open a folder to edit": a directory handle in `readwrite` mode, kept in memory for
the page's life (never stored, never sent). Elsewhere (Firefox, Safari, phones) the folder stays read-only and the panel
says "Writing in the folder needs Chrome or Edge; here Sealy reads it only."

- Each question carries the folder's tree and its text files up to 16 KB (same filters and caps as the read-only
  folder: 300 files, 256 KB in all); the model reads the rest with `read_file`.
- File tools (OpenAI `tools` format, run in the browser on the handle): the reads above (`list_files`, `glob`, `grep`,
  `read_file`), `write_file {path, content}`, `edit_file {path, old_string, new_string}` (old string found exactly once). Refused:
  `..`, absolute paths, ignored folders (`.git`, `node_modules`, dot-folders, build output), secrets (`.env`, keys),
  lockfiles, binaries, a write over 256 KB.
- A proposed write or edit never touches the disk: it is a change card in the chat (the file, a compact line diff,
  "Apply" and "Skip", "Apply all in this answer" when there are several). The model's tool result says what the visitor
  chose. An applied change can be undone for the page's life ("Undo"), unless the file changed since.
- Change cards carry file text: they are never saved in the chat history.

### The visitor's agents from the chat (`src/ai/agents.ts`, `useChatWallet.ts`)

- Pause, resume and stop are signed by the visitor's own wallet after a confirm card. The calls go to the vault's own
  EVM address, read on the mirror node (`/api/v1/contracts/<0.0.x>`, its `evm_address`): a vault is born from the
  factory's CREATE, so its long-zero form is refused by the token service as an allowance spender. Stop is `kill()`,
  then `approve(vault, 0)` on each token at that address; a refused approval does not stop the next one.
- The cards never say the money is in the vault: AgentVault holds nothing, the owner's USDC stays on the owner's account
  under HIP-336 allowances.
- An agent its host stopped (an order filled once) whose vault is still live can be paused and stopped; a killed vault
  only gets its open allowances zeroed. A command whose receipt was not read in time is "sent, not confirmed yet",
  never "done".
- The wallet chip: a failed mirror-node read says so with Retry (never "no account"), another network shows Switch and
  Disconnect, and Disconnect holds (a `sessionStorage` flag) until Connect, through account or network changes and
  reloads.

The encryption part (`src/ai/sealed.ts`: the sdk, viem, zod in jitless mode) is a separate chunk loaded at the first
question; the page's own bundle does not carry it.

Switches (in the address):

- `?demo=1`: example data in the indexer's shapes (`src/data/example.ts`), labelled "Example data" on the page; kept
  for the tab, like the explorer (same `sessionStorage` key); `?demo=0` leaves it.
- `?api=loading|empty|error|runerror`: forces each state of the Market, the receipts and the Verify panel (screenshots).
- `?ai=thinking|answer|error`: forces each state of the private AI in the chat, with no call (screenshots; the answer is
  labelled example). With `?demo=1`, a typed question gets an example answer, never the AI.
- `?s=<chapter>@<fraction>`, `?px=<0..1>`, `?think=1`, `?gl=0`: still positions for screenshots (Florent's).

## The guided tour of the Chat

`src/components/Tour.ts`, with driver.js 1.14.0 (MIT): its stylesheet comes from the package (bundled, served under
`/assets/`) and is repainted with Florent's tokens in `src/styles/tour.css` (the cream sheet on the ink, the narrow
capital titles, the dotted rule, square buttons). driver.js writes no inline `style` attribute (only `element.style`
from script, which the policy allows); the browser check walks the tour under the site's policy.

- The steps follow `data-tour="…"` attributes of `src/pages/Market.tsx` (`market`, `agents`, `services`,
  `service-verified`, `service-trapped`, `chat`, `hashscan`) and the working folder control (`folder`) when it is on
  the page; a step whose element is missing is skipped. On a phone, each step opens its tab first.
- The "Tour" button in the Chat's header starts it. It also starts by itself once, on a first visit
  (`localStorage` key `sealcell-tour-seen`), never on a screenshot's forced state (`?demo=`, `?api=`, `?s=`,
  `?think=`, `?px=`) unless `?tour=1`; `?tour=0` keeps it off.
- Escape or the close button ends it, the arrow keys move through it, and the focus goes back to where it was.

## The install command

The CLI ships with the repository, through our own one-line installer (no npm package): the landing and the Technology page show the hosted installer's line, `curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh` (OpenCode) or `| sh -s -- claude` (Claude Code), with a Copy button and a note; the Chat shows the CLI's other commands as `node packages/cli/src/cli.ts …` (run from a clone of the
repository, the README says how), with no Copy button and a note that says so. When it is published, set
`CLI_PUBLISHED = true` and `CLI_VERSION` to the exact version in `src/lib/brand.ts`: every command becomes
`npx sealcell@x.y.z …` and the Copy button comes back. Never a bare `npx sealcell`; the installer's clone is the path.

## Locally, next to the services

`vite dev` and `vite preview` send `/api` to `127.0.0.1:8788` (the indexer), `/demo-runner/` to `:8789` and
`/attacker/` to `:8787`, like `web/` (`API_PORT`, `DEMO_RUNNER_PORT`, `ATTACKER_PORT` move them):

```sh
pnpm --filter @am/api start            # the indexer (reads deployments/hedera-testnet.json)
pnpm --filter @am/attacker start       # the fake attacker
pnpm --filter @am/demo-runner start    # without its key it says it cannot run now
pnpm --filter @am/front dev
```

## Content-Security-Policy

The site's policy (`web/csp.ts`, one list for the whole domain: `default-src 'self'`, no inline script or style
element, `img-src 'self' data:` (data: images only, for the pixel titles in browsers without a paint worklet), `connect-src 'self'`, the two public relays and the testnet mirror node (since the Publish page: a connected wallet's account), `worker-src 'none'`…) is sent by
`vite preview` and carried by the built page as a meta tag. What that changed in the front:

- the market's dithered textures are fixed files (`src/assets/tx/`, built under `/assets/`, written and checked by `test/textures.test.ts` from
  `src/lib/dither.ts` and `tokens.css`), not `data:` images made at run time;
- the pixel titles' mask is painted by a CSS paint worklet (`src/components/px-worklet.js`, built under `/assets/`, loaded as a script of the site);
  a browser without paint worklets (Firefox, Safari) paints the same mask on a canvas, used as a `data:` image, which
  the site's policy allows since PR #95;
- no font or image is inlined as `data:` (`assetsInlineLimit: 0`); the seal model has no embedded image (no `blob:`).

The check in a real browser (the three pages, 1440 and 390 px, live, example and forced states, the trapped run, the
guided tour from start to end, then Escape):

```sh
npm install --prefix /tmp/front-check playwright-core@1.63.0 axe-core@4.11.0
npx --prefix /tmp/front-check playwright-core install chromium-headless-shell
pnpm --filter @am/front build
CHECK_TOOLS=/tmp/front-check node front/check/check-front.ts /tmp/front-shots
```

`landing-steps` walks the whole landing one wheel notch at a time with the pointer over the argument chapters' text and sheet: every chapter must hold the middle of the screen, the wheel over the new elements must move the page, and the walk must reach the bottom. `CHECK_PAGES=market,market-tour,technology` checks only those views; `CHECK_PORT_OFFSET=100` moves its ports (4321,
18787 to 18789) so two checks can run on one machine at once.

It starts a fake indexer, demo runner (with its AI relay) and attacker in the API's real shapes (`test/fixtures.ts`),
and a fake AI gateway (`test/fakeGateway.ts`) whose admission Playwright serves in place of the two public relays
(nothing leaves the machine); it opens the folder panel and asks one sealed question. It fails on any
console error or warning, policy violation, request to another origin, horizontal overflow or axe finding.

## Notes

- Without WebGL, Sealy and the water fall back to still images (`public/seal/`, `public/water-still.png`).
- Under reduced motion, every scene is shown without movement.
- Third-party logos and their sources: `src/assets/logos/SOURCES.md`.
- Sound is off by default and only plays after the visitor turns it on (`localStorage` key `sealcell-sound`).

## Launching an agent from the Chat (December 5, 23:10)

A visitor launches an online agent from the Chat with their own wallet, as they already pause, resume and stop one:
the model's tool `launch_agent` or `/launch` (`src/ai/launchChat.ts`), on the twelve steps of `src/lib/launch.ts`
(loaded on demand: it brings the sdk and viem).

1. **The launch relay first** (`GET /demo-runner/launch/health`): not configured, or no fleet host → "Browser launches
   are closed right now", with the OpenCode / Claude Code way (`/sealy-agents`, then `fleet_plan` and `fleet_launch`).
   Never a fake launch.
2. **The chat's wallet**: no wallet extension → the browser has none (MetaMask on Hedera testnet, or the terminal's
   way); not connected → "Connect wallet", nothing else; on another network → "Switch to Hedera testnet". Then, for a
   new launch, before the card (6/12, reviews of PR #130 and #132): the fleet host's room for this owner
   (`/demo-runner/launch/health?owner=`: full, or its own agent already live) and a live agent of the same name on our
   indexer (`/api/fleet?owner=`).
3. **The plan card** (`planLaunch`; the AI model is the host's, its decision priced as `AI_DECISION_PRICES` of the
   CLI): the template, what it does, the budget the vault may spend (per operation, per day, the days, the allowances
   in SaucerSwap test USDC and Circle test USDC, the agent's HBAR, the AI decisions per day and their daily cap), the
   wallet windows (vault, association, allowances, HBAR, registration) and the 3 signatures (topic, rules, birth),
   "Hedera testnet only; the agent executes your rule, it recommends nothing", and the owner's balances read on the
   mirror node: what is missing is said with its faucet (the Hedera portal for HBAR, Circle's faucet, SaucerSwap's
   testnet app), and does not block. A token the account is not associated with cannot be allowed (an approval reverts
   with `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`): the card says so, and the launch first opens a wallet window for HIP-719
   `associate()` on that token (step `tokens`, before the vault).
4. **The confirmation (I15, as `fleet_launch`)**: the visitor types the total budget the vault may spend (the
   SaucerSwap test USDC allowance) before "Launch, sign in your wallet" is enabled; "Cancel" stops everything.
5. **The run**: `runLaunch` on the chat's wallet, our origin and the public mirror node only; `EnclaveRegistry` and
   `AgentVaultFactory` from `deployments/hedera-testnet.json`; one row per step with its HashScan links. The state is
   kept in `localStorage` after each step (`sealcell-launch-<0.0.x>-<name>`, and the last name per account): a refused
   wallet window stops with "nothing more is sent; type /launch resume to continue", and `/launch resume` (or the tool
   with `resume`) goes on from the first step not done. Each wallet transaction's hash is kept as soon as the wallet
   gives it: a resume looks at its receipt instead of sending it again (no second vault, no second 25 HBAR). Before
   the vault, a resume checks the host and the rules again (today's floors, an end counted from now); after it, an end
   within 10 minutes refuses. The agent's HBAR are sent only to an agent the host still holds as born (else it is born
   again). One tab at a time per launch (a lock in `localStorage`). At the end: the agent's page
   `/agents/<name>?owner=<0.0.x>`, its journal topic, its birth certificate checked in the browser.

Tests: `test/chatlaunch.test.tsx` and `test/launch-pr132.test.tsx` (the review of PR #132), on the fake wallet, relay
and fleet host of `test/fakeLaunch.ts` (shared with `test/launch.test.ts`).
