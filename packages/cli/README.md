# `sealcell` command line (spec S3)

The workstation side: `init`, the local bridge (`up`), the MCP server (`mcp`), the coding
assistant launchers (`opencode`, `claude`), sealed skills (`skill`), the wallets (`wallet`) and the
leak counter (`leaks`). Hedera testnet only (chain 296). Not investment advice.

## One line, from a fresh clone

The CLI runs from a clone of the repository, which the one-line installer makes. You need git and
Node 22.18 or later, 23.6 or later in the 23 line (`npx` comes with Node; it fetches pnpm 10.26.2, the repository's
pinned version).

OpenCode, recommended for privacy: open source; its model calls go only to the sealed bridge, and `sealy opencode` starts it with its self-update, its model list download and its language server downloads turned off (unless you set those switches yourself). If it is missing, the installer installs it for you: `opencode-ai` 1.18.35 in `~/.sealy/opencode`, no sudo. In a terminal, this line asks which assistant to use, OpenCode by default (with no terminal, as in CI or a coding agent's shell, it installs only and says so):

```
curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh
```

Claude Code: its model calls go through the sealed bridge too, but the app is not open source and may contact Anthropic for other things (it must be installed; `init` also installs the panel module when the `claude` command is there):

```
curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh -s -- claude
```

The installer ([`front/public/install.sh`](../../front/public/install.sh), served at `/install.sh`; read it first) clones the repository into `~/.sealy/app` (or updates it), adds a `sealy` command in `~/.local/bin` (and `sealcell`, the same launcher under the name this CLI prints in its hints; both run the Node.js checked at install), then runs the steps below. If `~/.local/bin` is not on your `PATH`, it prints the full path and the line to add. A step that fails ends with what to do; running the same line again is safe. By hand, from a clone, the same:

```
git clone --depth 1 https://github.com/JeanBaptisteDurand/Agentic_Market_2026 sealcell && cd sealcell && npx -y pnpm@10.26.2 install --frozen-lockfile --filter @am/cli... && node packages/cli/src/cli.ts init && node packages/cli/src/cli.ts opencode
```

What each step does:

1. `git clone --depth 1 …`: the repository, without its history (a few seconds).
2. `npx -y pnpm@10.26.2 install --frozen-lockfile --filter @am/cli...`: only the CLI and what it imports
   (`@am/sdk` and the pinned libraries of `package.json`), exactly as the lockfile says; about 280 packages,
   about 25 s on a cold cache (measured 5/12, see `docs/ai/journal/2026-12-05-oneshot.md`).
3. `init`: two wallets (0600, never printed), the **demo credit** from our faucet (about 1 HBAR and
   0.50 USDC of **test money**, counted as funded by us), the account completed on Hedera by its first
   transaction, the machines' addresses **discovered** from our indexer (`/api/machines`, see below),
   OpenCode's config in the format of its version (with a backup), the panel module when Claude Code is
   there, and the two proofs: the gateway verified on Hedera, its GPU link verified.
4. `opencode` (or `claude`): starts the bridge in the same process when none runs, waits for its proof,
   starts the assistant on the sealed model, checks the proof every second while it runs, and stops the
   bridge when the assistant exits (the exit code is the assistant's).

What it costs you: nothing. The demo credit pays the first calls (a pack of 10 requests to DeepSeek
V4.1 Flash is 0.15 USDC); it is test money on Hedera testnet. More USDC: the Circle faucet steps `init`
prints (20 USDC every 2 hours).

When the demo credit is refused: our faucet gives it once per address, per device and per IP address in
24 h, and to at most 3 clients of one network (an IPv4 /24, an IPv6 /48) in 24 h (`services/faucet`).
`init` then says why and prints the faucet steps instead: the Hedera portal's
(`https://portal.hedera.com/faucet`, HBAR for the wallet's `0x` address, with a captcha) and, once the
account exists, Circle's (`https://faucet.circle.com`, "Hedera Testnet", USDC for its `0.0.x` id). Then
run `sealy init` again, and `sealy opencode` (or `sealy claude`): nothing is lost.

The manual path, for those who prefer it: `node packages/cli/src/cli.ts init`, then
`node packages/cli/src/cli.ts up` in one terminal (the bridge stays up), then `opencode -m
sealcell/deepseek/deepseek-v4.1-flash-1017` (its config is already written) or
`node packages/cli/src/cli.ts claude` in another.

## Commands

```
sealcell init [--dry-run] [--no-demo-credit] [--skip-opencode] [--skip-plugin]
sealcell up [--port <n>]
sealcell mcp
sealcell opencode [-- <its own arguments>]
sealcell claude [--disable-betas] [-- <its own arguments>]
sealcell skill search [text] | add <id> | run <id> --file <path>… [--instruction <text>] [--out <dir>] | rate <id> <1-5>
sealcell wallet [import-owner [--account 0.0.x] [--key-type ecdsa|ed25519] < key-file] [caps --per-call <usdc> --daily <usdc>]
sealcell leaks
```

## What each piece promises

| Rule | Where | What happens |
|---|---|---|
| I1 | `src/machine.ts`, the bridge, `skill_run` | A machine gets no content until `EnclaveRegistry.isAdmitted(key, role)` says yes now. The HPKE key comes from the chain (`admissionOf`). Without a configured key, only a `GET /attestation` (no content) reaches the machine first. The bridge re-checks every 10 minutes and when the admission expires. |
| I2 link | `verifyModelAttestation` | The gateway's `/model-attestation` must be signed by the admitted key (EIP-191 over the canonical JSON of the other fields), say `ok`, and not be expired; otherwise the bridge refuses (GPU link ✗). |
| I11 | `src/payments.ts`, `src/spend.ts` | The init wallet pays at most 0.20 USDC per call (a call's price by size, or a credit pack) and 1 USDC per UTC day, counted under a lock shared by the bridge and the MCP server. Above a cap: nothing is signed. `sealcell wallet caps` raises them, explicitly. |
| I16 | `src/payments.ts` | Before signing, the 402's `payTo` must be a key admitted now for the expected role and the `agentWallet` of the machine's ERC-8004 identity. A skill's price must equal the one in `SkillRegistry`. |
| I5 | `skill_add` | The manifest's keccak256 must equal `SkillRegistry`'s `manifestHash`; one byte off and nothing installs. |
| I4 | `src/mcp/skillMd.ts` | `SKILL.md` is our fixed template; the only creator text is the filtered `summary`. A manifest with any extra field (a free `description`) is refused. A skill's outputs are written to files, never returned to the model as text. |
| I1, I16 after discovery | `src/discovery.ts` | `init` reads `<apiBaseUrl>/api/machines` and writes each **verified** machine's `publicUrl` by role (`inference` → `gatewayUrl`, `fleet-host` → `fleetHostUrl`, `skill:<id>` → `skillMachines.<id>`) to `config.json`; only public https URLs (sdk `publicMachineUrl`), never over a value you set (the environment, or a setting not listed in `discovered`). `up`, `opencode` and `claude` discover again before starting a bridge when a URL is missing or the discovered gateway is no longer admitted. A URL is only an address: the checks above still run before any byte or payment. |
| I15 | `src/mcp/confirm.ts` | The fleet's spends go through an MCP form elicitation with one mandatory field (type the value, or tick "I confirm", unticked). Declined, cancelled, empty, wrong or no dialog: not confirmed. `skill_run` and the bridge never open it (I11 caps instead); a `flagged` skill asks before installing and before running. |

## MCP tools (`sealcell mcp`)

| Tool | Reads or does | Spends |
|---|---|---|
| `skill_search` | the store's skills (`/api/skills`): id, version, status, price, rating, votes, `creator` (`0.0.x`), filtered summary | no |
| `skill_list` | the skills installed here (install records in `<config>/skills/<id>/`): id, version, status at install, price, `installedAt`, `skillMdPath`, `skillMd` (`ok`, `changed`, `missing`) | no |
| `skill_add` | installs a skill whose manifest matches `SkillRegistry` (I5), generates its `SKILL.md` (I4) | no |
| `skill_run` | runs an installed skill on files, sealed, pays its fixed price under the caps (I11, I16) | yes (caps) |
| `skill_rate` | votes 1-5 with an unused receipt (`ReceiptVotes`) | HBAR gas |
| `wallet_status`, `proofs` | wallets, caps, spending; the machines used and their admission on Hedera | no |
| `store_publish` | the reviewed pull-request flow (`ops/scripts/publish-skill.ts`); the in-chat shortcut answers `not-supported` | no |
| `fleet_templates` | the agent templates that ran end to end, live from the indexer (`/api/templates`, the site's Agent templates page): name, `whatItDoes`, `paysFor`, `pricePerAction`, `protections`, example `sentence`, `aiModel`, `liveAgentUrl`, `howToLaunch`; `indexer-unreachable` / `indexer-error` when it cannot be read | no |
| `fleet_*` (lane C) | `fleet_list`, `fleet_plan`, `fleet_status`, `fleet_logs` read; `fleet_launch`, `fleet_topup`, `fleet_test_vault`, `fleet_approve`, `fleet_resume` open the I15 dialog; `fleet_pause`, `fleet_stop`, `fleet_test_sentinel` | dialog |

## The launchers (`opencode`, `claude`)

`src/commands/launch.ts`. The proof first, without the token. Your bridge answers: it is used and left
running. Nothing answers: the bridge starts **in this process** (as `up` serves it, with discovery
first, its log on stderr until the assistant starts and silent after, no status line), and the
assistant starts only once the bridge has proved itself on its port. Something else answers: nothing
starts ("it is not your bridge"). The assistant is looked up on `PATH` before any bridge starts (for
OpenCode: `opencode --version`, which also picks its config format); missing, one line says how to
install it. `opencode` writes our entries to OpenCode's config the same way `init` does (idempotent,
backed up when changed) and chooses the model unless your arguments do: `-m sealcell/<model>` for
OpenCode 1.x, `OPENCODE_CONFIG_CONTENT` for 2.x, whose interactive root has no `-m` (PR #124). It
also sets `OPENCODE_DISABLE_AUTOUPDATE`, `OPENCODE_DISABLE_MODELS_FETCH` and
`OPENCODE_DISABLE_LSP_DOWNLOAD` to `1` (a value you set wins), so OpenCode fetches nothing on its
own; running `opencode` yourself, without `sealy`, does not set them. An interrupt typed in the
terminal is the assistant's; when it exits, the bridge stops.

## In OpenCode: `/sealy` and its commands

`init` (and `sealcell opencode`) also write the person's entry points into OpenCode's config
(`src/opencode/commands.ts`), in the format of its version: 1.x `command.<name> = { description,
template }` and `agent.sealy = { description, mode, model, prompt }`; 2.x `commands.<name>` and
`agents.sealy` with `system` for `prompt` (both versions read the other's keys too: checked with
1.18.35 and 2.4.4).

| Command | What it does (MCP tools it drives) |
|---|---|
| `/sealy` | one screen of help: the private AI, then the sealed skills, then the online agents, and the commands below |
| `/sealy-skills [words]` | installed skills (`skill_list`) and the store's (`skill_search`): status, price, rating, creator, what each does; installs nothing |
| `/sealy-agents` | your agents on chain (`fleet_list`, `fleet_status`: state, caps, spent today, last action) and the templates you can launch, live from the indexer (`fleet_templates`); launches only on your own rule (`fleet_plan`, then `fleet_launch` and its dialog) |
| `/sealy-run <skill> <files…> [instruction]` | finds the installed skill (`skill_list`), shows the price, files and outputs, asks, then `skill_run` |
| `/sealy-proofs` | the machines this session uses (`proofs`): admission, expiry, GPU link, HashScan links |

The agent `sealy` uses the sealed model (`sealcell/<model>`) with the same instructions as the help.
A command or agent of one of these names that you changed is kept: an entry is ours only when it is
what we write now or what a former run wrote (its sha256 is in `opencode-entries.json`, 0600, in the
config folder); delete it and the next `init` writes ours again.

## The bridge (`up`)

`127.0.0.1:8402` only. `Host` must be `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding);
a web page's `Origin`, a `Sec-Fetch-Site` other than `none` or `same-origin`, and a POST whose media
type is not `application/json` (a `text/plain;charset=application/json` too) are refused; a body is read as a stream under 12 MB on the
AI routes (`AI_REQUEST_MAX_BYTES`: a coding agent resends its whole history every turn) and 1 MB on
every other route, `413` above it before anything is verified, paid or sealed
(docs/contracts/enclave-api.md, "Request size"). A call is priced by size: one unit per started
1 MB + 16 KiB of sealed body (docs/contracts/enclave-api.md, "Price by size"), computed before
sealing; the per-call cap applies to that price before anything is signed.

- `GET /v1/models` (OpenAI form, or Anthropic form with `anthropic-version`);
- `POST /v1/chat/completions` and `POST /v1/messages`: sealed to the gateway (COMMON.md wire
  format) with a credit token (`x-credit-token`) and its proof of possession (`x-credit-proof`,
  the init wallet's EIP-191 signature); the answer is opened, its receipt checked against the
  admitted key and appended to `receipts.jsonl`; `stream: true` is re-emitted as SSE locally;
- `POST /v1/messages/count_tokens`: an **estimate** computed by the bridge itself
  (`src/bridge/countTokens.ts`, on the high side), never sent to any machine, in the Anthropic shape
  `{ "input_tokens": n }`;
- `GET /local/status`: the sdk's `BridgeStatus` (leak counter, today's spending, the gateway); with
  an `x-bridge-nonce` (32 bytes, hex), the answer carries `x-bridge-proof` = HMAC-SHA256(local token,
  `bridge-proof:127.0.0.1:<port>:<nonce>`: the proof names the port it answers on, so a squatter cannot relay it from another port), **also on the 401 of a request without the token**: `sealcell claude`,
  `sealcell leaks` and the measurement runner check this proof first and only then send the token
  (`src/bridge/client.ts`, exported as `@am/cli/bridge-client`), so a process that took the port while
  the bridge was down never gets the prompts nor the token (`src/bridge/proof.ts`); `sealcell claude` checks the proof again every second and stops the assistant when it fails;
- `GET /local/leaks`: the leak page (`sealcell leaks` writes it to `leaks.html` in the config folder:
  a browser cannot send the token).

**Every route requires the local token** (`src/bridge/auth.ts`): `authorization: Bearer <token>` or
`x-api-key: <token>`, compared in constant time (SHA-256 digests, `timingSafeEqual`) with the token
`up` reads once at start (it creates it, 0600, when `init` has not). Otherwise 401, after the
`Host`, `Origin`, `Sec-Fetch-Site` and media type checks and before any body is read; the value
presented is never echoed. `sealcell claude` gives it to Claude Code (`ANTHROPIC_AUTH_TOKEN`); `init`
gives it to OpenCode **by reference to the file**, `{file:<config folder>/bridge-token}`, in
`provider.sealcell.options.apiKey` (1.x) and `providers.sealcell.settings.apiKey` (2.x), which both
versions resolve when they load their config: opencode.json never holds the token.

No silent fallback: a refusal or a failure of the gateway is a clear error to the client.

## Files (`~/.config/sealcell/`, or `$SEALCELL_CONFIG_DIR`)

| File | Mode | What |
|---|---|---|
| `wallet.json` | 0600 | the init wallet: `{ version, kind, keyType, address, accountId, privateKey, createdAt }` |
| `owner.json` | 0600 | the owner wallet (same format; the fleet tools read `version, accountId, keyType, privateKey`) |
| `bridge-token` | 0600 | the local token every route of the bridge requires: `sealcell claude` gives it to the coding assistant, OpenCode reads it through `{file:…}`; also the key of the bridge's proof |
| `leaks.html` | 0600 | the leak page, written by `sealcell leaks` from the running bridge |
| `config.json` | 0600 | settings: `bridgePort`, `caps`, `gatewayUrl`, `gatewayKey`, `apiBaseUrl`, `faucetUrl`, `jsonRpcUrls`, `skillMachines`…; `discovered` lists the ones discovery wrote (the others are yours and never overwritten) |
| `spend.json`, `leaks.json`, `credits.json`, `receipts.jsonl` | 0600 | the day's spending, the leak counter, credit packs, signed receipts |
| `skills/<id>/` | 0700 | the exact manifest bytes and the install record |
| `opencode-entries.json` | 0600 | the sha256 of the `/sealy…` commands and `sealy` agent we wrote into OpenCode (a changed one is kept) |

Environment overrides: `SEALCELL_CONFIG_DIR`, `SEALCELL_GATEWAY_URL`, `SEALCELL_GATEWAY_KEY`,
`SEALCELL_API_URL`, `SEALCELL_FAUCET_URL`, `SEALCELL_RPC_URLS` (comma separated),
`SEALCELL_MIRROR_URL`, `SEALCELL_BRIDGE_PORT`, `SEALCELL_MODEL`, `SEALCELL_CAP_PER_CALL`,
`SEALCELL_CAP_DAILY`, `SEALCELL_DEPLOYMENTS`, `SEALCELL_SKILLS_DIR`. The prefix follows `BRAND`.
The default `apiBaseUrl` is our live site, `https://sealy-ia-harness.xyz` (the indexer and
`/api/demo-credit`); no machine URL is hard-coded (discovery fills them).
The default relays are Hashio, then `https://296.rpc.thirdweb.com`: the package never carries a
keyed URL.

## Package exports (for other packages of the workspace)

- `@am/cli/mcp/fleet`: the `fleet_*` MCP tools (lane C);
- `@am/cli/gateway-client`: the gateway client's checks and sealed format, reused by the fleet host;
- `@am/cli/claude-env`: `claudeEnv`, the coding assistant's environment the launcher sets (every
  model slot on the sealed model), and `CLAUDE_ENV_CONNECTION_VARIABLES`; the measurement
  (`demo/measurement`) sets its "after" run with it.

## Develop

```
pnpm --filter @am/cli typecheck
pnpm --filter @am/cli test        # offline: fake chain, gateway, skill gate, facilitator, binaries; test/bridgeGateway.test.ts runs the real gateway in-process
node packages/cli/src/cli.ts help # Node 22.18+ runs the TypeScript sources directly
```
