# `sealcell` command line (spec S3)

The workstation side: `init`, the local bridge (`up`), the MCP server (`mcp`), the coding
assistant launcher (`claude`), sealed skills (`skill`), the wallets (`wallet`) and the leak
counter (`leaks`). Hedera testnet only (chain 296). Not investment advice.

```
sealcell init [--dry-run] [--no-demo-credit] [--skip-opencode] [--skip-plugin]
sealcell up [--port <n>]
sealcell mcp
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
| I15 | `src/mcp/confirm.ts` | The fleet's spends go through an MCP form elicitation with one mandatory field (type the value, or tick "I confirm", unticked). Declined, cancelled, empty, wrong or no dialog: not confirmed. `skill_run` and the bridge never open it (I11 caps instead); a `flagged` skill asks before installing and before running. |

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
| `config.json` | 0600 | settings: `bridgePort`, `caps`, `gatewayUrl`, `gatewayKey`, `apiBaseUrl`, `faucetUrl`, `jsonRpcUrls`, `skillMachines`… |
| `spend.json`, `leaks.json`, `credits.json`, `receipts.jsonl` | 0600 | the day's spending, the leak counter, credit packs, signed receipts |
| `skills/<id>/` | 0700 | the exact manifest bytes and the install record |

Environment overrides: `SEALCELL_CONFIG_DIR`, `SEALCELL_GATEWAY_URL`, `SEALCELL_GATEWAY_KEY`,
`SEALCELL_API_URL`, `SEALCELL_FAUCET_URL`, `SEALCELL_RPC_URLS` (comma separated),
`SEALCELL_MIRROR_URL`, `SEALCELL_BRIDGE_PORT`, `SEALCELL_MODEL`, `SEALCELL_CAP_PER_CALL`,
`SEALCELL_CAP_DAILY`, `SEALCELL_DEPLOYMENTS`, `SEALCELL_SKILLS_DIR`. The prefix follows `BRAND`.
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
