# Common rules for every coding agent (read first, follow exactly)

## Where you work
- Main repo: `<repo>` (do not touch its working tree or its `main` branch).
- **Your worktree** and **branch** are given in your brief. Work only there. Start every Bash command with `cd <your worktree> &&` and use absolute paths. Run `pnpm install` once at the start in your worktree.
- Only write inside the folders listed in your brief (plus your journal file). Never edit another lane's folder. If you need a change elsewhere (root config, another package), write it under "Requests to the lead" in your journal.

## Toolchain (already set up on `main`)
- pnpm 10 workspace (`packages/*`, `services/*`, `enclave/*`, `skills/*`, `web`). Package names are private, in the `@am/` scope. Copy the pattern of `packages/sdk` (package.json `"type": "module"`, `"exports": {".": "./src/index.ts"}`, scripts `typecheck: tsc -p tsconfig.json`, `test: vitest run`; tsconfig extends `../../tsconfig.base.json`).
- TypeScript 7 is used **for type checking only**. Node 22.18+ runs the `.ts` sources directly (type stripping). So:
  - relative imports use the `.ts` extension (`import { x } from "./x.ts"`);
  - **erasable syntax only**: no `enum`, no `namespace`, no constructor parameter properties, no decorators; use `as const` objects and union types;
  - `import type` for type-only imports (`verbatimModuleSyntax`).
- Tests: Vitest 5 (`vitest run`). Tests must pass **offline** and without any key. A test that needs the network is optional, skipped unless an env var is set, and read-only.
- Add a dependency only to your own package, with an exact version: `pnpm --filter @am/<pkg> add <dep>@<x.y.z>`. The root `pnpm-lock.yaml` changes: that is fine, commit it with that step.
- Foundry: always use `~/.foundry/bin/forge` (1.5.1). The `forge` first in PATH is a different build; do not use it.
- Product name: the specs write `<nom>`. In TypeScript use `BRAND` from `@am/sdk` (working name `sealcell`). Never hard-code another name.

## Git (strict)
- **Few, grouped commits** (the team asked for about ten times fewer): one commit per coherent piece (a package or a feature with its tests and docs), so a whole build is 1 to 3 commits and a review fix pass is 1 commit. Put the journal in the same commit as the last change. English, short imperative message that names the whole piece ("Add the data seller machine with its x402 snapshot route and tests"), with a body listing what it contains.
- The repo identity is already configured: **do not change any git config**.
- **Never** write a trailer (no `Co-Authored-By`, no `Generated with`, no signature). **Never** write the words "claude" or "anthropic" in a commit message (a hook rejects it: say "panel plugin", "coding assistant", etc.). Never use `--no-verify`.
- **Do not push, do not open a pull request, do not merge, do not rebase or reset `main`.** The lead reviews and merges your branch.
- Leave the worktree clean (everything committed) when you finish.

## Safety
- No secret ever: never read, print, write or create `.env`, keys or tokens. You have no keys; do not send any transaction. Read-only public endpoints only (Hedera mirror node, Hashio), and only when useful.
- Never read or write anything under `~/.claude` or `~/.config`, and never install a plugin or mod.
- Public libraries are allowed (cite them with their version in your journal). No code copied from any earlier project of the team.

## Specs
- In French, in the repo: `docs/specs/S1-…S7-….md`, the French index `docs/specs/00-index-fr.md` (rules valid for every spec), and `docs/specs/plans/ARCHITECTURE.md` (§ 3 flows F1–F10, § 4 invariants I1–I18 each with its test, § 5 data formats, § 6 layout and folder owners).
- Follow the spec. When it leaves a choice open, pick the simplest option that keeps the invariants, and write the choice in your journal under "Decisions to check".
- Field names in data formats are part of the contract between lanes: use the names given in your brief or in the spec, exactly.

## Shared data formats fixed by the lead (do not change; propose changes in your journal)

`deployments/hedera-testnet.json` (written by deploy scripts, read by everyone):
```json
{
  "network": "hedera-testnet",
  "chainId": 296,
  "updatedAt": "2026-12-04T10:00:00Z",
  "contracts": {
    "EnclaveRegistry": { "address": "0x…", "contractId": "0.0.x", "deployTx": "0x…" },
    "SkillRegistry":   { "address": "0x…", "contractId": "0.0.x", "deployTx": "0x…" },
    "ReceiptVotes":    { "address": "0x…", "contractId": "0.0.x", "deployTx": "0x…" },
    "AgentVaultFactory": { "address": "0x…", "contractId": "0.0.x", "deployTx": "0x…" }
  },
  "external": {
    "usdc":       { "tokenId": "0.0.429274", "address": "0x0000000000000000000000000000000000068cda", "decimals": 6 },
    "saucerUsdc": { "tokenId": "0.0.5449",   "address": "0x0000000000000000000000000000000000001549", "decimals": 6 },
    "erc8004": {
      "identity":   "0x8004A818BFB912233c491871b3d84c89A494BD9e",
      "reputation": "0x8004B663056A597Dffe9eCcC1965A193B7388713",
      "validation": "0x8004Cb1BF31DAf7788923b405b754f57acEB4272"
    },
    "saucerswap": {
      "swapRouterV2": { "contractId": "0.0.1414040", "address": "0x0000000000000000000000000000000000159398" },
      "quoterV2":     { "contractId": "0.0.1390002", "address": "0x00000000000000000000000000000000001535b2" },
      "routerV1":     { "contractId": "0.0.19264",   "address": "0x0000000000000000000000000000000000004b40" }
    },
    "oracles": {
      "chainlinkHbarUsd": "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a",
      "supraPush":        "0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917"
    },
    "daimoP256Verifier": "0xc2b78104907F722DABAc4C69f826a522B2754De4"
  },
  "topics": { "machines": "0.0.x", "skills": "0.0.x", "verify": "0.0.x" }
}
```
One vault per owner: `deployments/vault-<owner 0.0.x>.json` = `{ "owner": "0.0.x", "vault": { "address": "0x…", "contractId": "0.0.x", "deployTx": "0x…" }, "rulesHash": "0x…", "updatedAt": "…" }`.

Hedera long-zero EVM address of an entity `0.0.n` = `0x` + `n` in hex, left-padded to 40 hex digits.

## Shared wire formats fixed by the lead (both ends must follow them exactly)

### Sealed HTTP: the bridge or the MCP server ↔ any machine (gateway, skill gate, fleet host)
- `POST <machine>/sealed/v1`, `Content-Type: application/octet-stream`, body = the `message` of `sealRequest(...)` from `@am/sdk` (`enc ‖ ciphertext`, RFC 9458 style), HPKE `info` = the sdk default (`DEFAULT_HPKE_INFO`), `aad` = the UTF-8 bytes of `POST /sealed/v1`.
- The client takes the machine's HPKE public key **from `EnclaveRegistry`** (the admitted key), never from the machine.
- Inner request (plaintext, UTF-8 JSON): `{ "v": 1, "method": "POST", "path": "/v1/chat/completions" | "/v1/messages" | "/run" | …, "headers": { "x-credit-token": "…" (optional) }, "body": <the JSON body of the plain API> }`.
- Outer response `200`, body = `sealResponse(...)` bytes. Inner response (UTF-8 JSON): `{ "v": 1, "status": <HTTP status>, "headers": {…}, "body": <JSON>, "receipt": <signed receipt, sdk signedReceiptToJson format> }`.
- Outer errors only for the envelope: `400` (cannot open, malformed), `402` (payment required; the x402 requirements are in the clear as in the x402 spec; the client pays with the `X-PAYMENT` header on the same outer request and retries), `503` (the machine refuses to serve, e.g. its model provider is not verified: I2).
- No streaming through the seal in v1: the bridge asks for a complete response and re-emits SSE to its local client when that client asked for `stream: true`.

### `GET /attestation` (every machine, in the clear)
`{ "v": 1, "role": "inference" | "skill:<id>" | "fleet-host", "address": "0x…", "hpkePublicKey": "0x…" (32 bytes), "reportData": "0x…" (as in contracts/README.md), "quote": "0x…", "eventLog": <as returned by dstack>, "composeHash": "0x…", "dstack": "0.6.6", "erc8004": { "agentId": "…" | null }, "ledgerTopic": "0.0.x" | null, "version": "<image version>" }`

### `GET /model-attestation` (gateway only)
`{ "v": 1, "provider": "redpill", "model": "…", "verifiedAt": ISO-8601, "expiresAt": ISO-8601, "reportHash": "0x…", "verifier": "@phala/aci-verifier@0.11.1", "ok": true, "signature": "0x…" }`, signed by the admitted key over the canonical JSON (sdk) of the other fields.

### Credit token (gateway)
`POST /v1/credits` (plain x402) → `{ "token": "<base64url of canonical JSON>.<signature>", "requests": 10, "model": "…", "payer": "0x…", "expiresAt": ISO-8601 }`. The token rides in the inner request header `x-credit-token`.

### Skill manifests (API ↔ MCP)
- `GET <apiBaseUrl>/api/skills` lists the skills (id, name, version, status incl. `flagged`, price, split, creator, machine role `skill:<id>`).
- `GET <apiBaseUrl>/api/skills/<id>/manifest` returns **the exact manifest bytes** registered on-chain: the MCP checks their keccak256 against the manifest hash stored in `SkillRegistry` (I5), refuses on any difference, and **generates `SKILL.md` locally** from the manifest (I4: no free text of the creator reaches the local agent, only the filtered summary).
- Sealed skills are called with the sealed HTTP format above, inner path `/run`.

### Notes from the merged sdk (follow them)
- Amounts in the APIs, tool outputs and bridge status are decimal strings in token units (`"0.50"`); `template` and `aiModel` are display names.
- The agent detail route is `GET /api/agents/<name>?owner=<0.0.x>`.
- `journal-<agent>` and `orders-<agent>` messages are flat JSON typed by `type`; `set-rules` carries `rulesJson`, the exact canonical text whose keccak256 the vault returns in `policyOf`.
- The ERC-8004 identity registry has `getAgentWallet` (live); the sdk falls back to `getMetadata(id, "agentWallet")`.

## What is already on `main` (use it, do not redefine it)
- **Contracts** (`contracts/`, merged): ABIs in `contracts/abi/*.json` (EnclaveRegistry, AgentVault, AgentVaultFactory, SkillRegistry, ReceiptVotes). **Read `contracts/README.md`** for the formats other lanes must follow: the enclave REPORTDATA (`sha256(address ‖ hpkeKey ‖ role)`), the EIP-712 receipt type, the birth certificate type, `rulesHash` (keccak256 of the exact bytes of the `set-rules` rules JSON = what `policyOf` returns), the launch order (`createVault`, `associateTokens`, the two allowances, `registerAgent`), and how to read an ERC-8004 `agentWallet` (`getMetadata(id, "agentWallet")`, then `isAdmitted(payTo, role)`).
- **The panel module** (`packages/claude-plugin/`, merged): it calls the MCP tools `fleet_list`, `fleet_plan`, `fleet_launch {draftId}`, `fleet_pause`, `fleet_resume`, `fleet_stop {agent, zeroAllowances}`, `fleet_topup {agent}`, `fleet_test_vault {agent}`, `fleet_approve {agent, id}` and reads `GET /api/fleet?owner=0.0.x`; its expected fields are in `packages/claude-plugin/README.md` and its local types.
- **The CLI skeleton** (`packages/cli/`, merged): bin `sealcell`, dependencies pinned (MCP SDK, viem, hiero SDK, x402, zod, hono). `packages/cli/src/mcp/fleet/` belongs to lane C only; the MCP index (lane D) calls `registerFleetTools(server, ctx)` with the `FleetToolContext` defined there (its `confirm()` is invariant I15).
- **The sdk** (`packages/sdk/`, merged): read `packages/sdk/src/index.ts` and `docs/contracts/*.md` first; import from `@am/sdk`, never redefine its types.
- **Spikes**: `docs/spikes/S1.md`, `S7.md`, `S9.md` (measured oracle prices, venue quotes, thresholds).

## Journal (required)
Write `docs/ai/journal/2026-12-03-<your agent name>.md` with: what you were asked (one line, link to the spec), files written, tests run and their result, libraries and versions, **Decisions to check** (by the team), **Requests to the lead**, blockers. Commit it last.

## Final answer to the lead
Short report: branch, `git log --oneline main..HEAD`, what works, what is stubbed and why, test results (numbers), decisions to check, requests to the lead.
