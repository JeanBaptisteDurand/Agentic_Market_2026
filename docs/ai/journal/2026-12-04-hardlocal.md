# Journal: hardening of the local side and the site (December 4, 2026, branch `fix/harden-local`)

**Asked:** close the open items of the red team's goals 1 and 2 ([`docs/security-review.md`](../../security-review.md),
"What remains"): the bridge requires its local token (and `init` gives it to OpenCode 1.x and 2.x), with the
real clients run again; a Content-Security-Policy for the site, checked in a real browser; an unknown token's
id next to its symbol; a warning on look-alike skill ids. Specs: S3 (the CLI and the bridge), S4 (the site).

## Files written

**Goal 1, the bridge's local token (T1)**
- `packages/cli/src/bridge/auth.ts` (new): the presented values (`authorization: Bearer`, `x-api-key`), a
  checker bound to the token (SHA-256 digests, `timingSafeEqual`, every value compared, no early exit).
- `packages/cli/src/bridge/client.ts` (new, exported as `@am/cli/bridge-client`): `contactBridge` (the proof
  first, without the token, then the auth headers), `localBridgeToken(env)`.
- `packages/cli/src/bridge/app.ts`: `localToken` is a required dependency; 401 on every path without it
  (after the Host, Origin, Sec-Fetch-Site and media checks, before the body), `www-authenticate`, never the
  presented value; the proof header also on the 401 of `GET /local/status` with a nonce.
- `packages/cli/src/bridge/up.ts`: `startBridge` creates the token if `init` has not (`ensureBridgeToken`),
  reads it once, refuses to start on an invalid token file; one log line says the token is required (not its
  value). `createBridgeRuntime(config, { localToken, … })`.
- `packages/cli/src/commands/claude.ts`, `leaksCmd.ts` (outside my folders, the bridge's two callers in the
  CLI): the launcher uses `contactBridge`; `leaks` writes the leak page to `leaks.html` (0600) from the
  running bridge, after the proof (a browser cannot send the token).
- `packages/cli/src/init/opencode.ts`, `init/index.ts`: `{file:<config folder>/bridge-token}` in 1.x
  `options.apiKey` and 2.x `settings.apiKey`; `tokenFileReference` refuses a path OpenCode would misread
  (`}`, quote, backslash, control characters, relative) and the plan becomes "manual" with a placeholder.
- `packages/cli/package.json`: export `./bridge-client`.
- Tests: `test/redteamLocal.test.ts` (T1, T2, T3; H1 and L1 updated), `test/init.test.ts` (2 tests),
  `test/helpers.ts` (`TEST_LOCAL_TOKEN` derived at run time, `TEST_AUTH`, `writeTestToken`), the bridge
  tests given the token (`bridge.test.ts`, `bridgeGateway.test.ts`, `invariants.test.ts`,
  `bridge.property.test.ts`; the credentials test also checks the token is not in the sealed plaintext).
- Callers outside my folders, so they keep working: `demo/measurement/src/run.ts` (+ its test: the after run
  reads the token, checks the proof, sends it on the status reads and as the agent's key; a new test: no token,
  and a squatter that never sees it), `ops/load/src/bridgeWorld.ts` and `ops/load/load/bridge.load.ts` (the auth
  header), `ops/rehearsal/src/gateway.ts` (the bridge flow sends the token).
- `ops/rehearsal/src/clients.ts`: three new checks (18 calls without or with a wrong token: 401; the key `init`
  wrote is the file reference; the token in no client output, opencode.json or bridge line).
- Docs: `packages/cli/README.md`, `docs/measurement.md`, `docs/rehearsal.md` § 6.5 (the re-run),
  `ops/rehearsal/README.md`.

**Goal 2**
- `web/csp.ts` (new): the policy, one list; `SITE_CSP` (header) and `SITE_CSP_META` (without
  `frame-ancestors`). `web/tsconfig.json` includes it.
- `ops/vps/Caddyfile.sealcell`: the header on the site's `handle` block only.
- `web/vite.config.ts`: `preview.headers` sends the same header; a build-only plugin adds the meta tag; the
  proxies read `API_PORT`, `ATTACKER_PORT`, `DEMO_RUNNER_PORT` (another program held 8788 here).
- `web/src/zodConfig.ts` (new) imported first by `web/src/main.tsx`: `z.config({ jitless: true })`.
- `web/scripts/check-site.ts`: strict mode (`STRICT=1`: the header required on every page; the Proofs
  page's "Ask EnclaveRegistry" pressed; its relay request then expected), `securitypolicyviolation`
  events recorded, axe evaluated through the protocol instead of an inline `<script>` (the policy refuses
  inline scripts).
- `web/src/lib/tokens.ts` (new, `tokenUnit`), used in `web/src/pages/Agent.tsx` (meters, approvals in
  and out) and `web/src/pages/Agents.tsx` (the list's budget line).
- `packages/cli/src/mcp/lookAlike.ts` (new) and its copy `web/src/lib/lookAlike.ts`;
  `packages/cli/src/mcp/skills.ts`: `skill_add` reads the store's list, a confirmation naming both ids and
  creators when the id is close to another verified one; the answer has `lookAlike`.
  `web/src/pages/Skill.tsx`: the page reads the store's list and shows a caution notice.
- Tests: `web/test/csp.test.ts`, `web/test/redteamTokenId.test.tsx`, `web/test/redteamLookAlike.test.tsx`
  (also checks the two copies of the rule agree on every pair of 18 ids), `web/test/followup.test.tsx`
  (an old approval row without a token id now reads "(token id not given)"),
  `packages/cli/test/lookAlike.test.ts`, two tests in `packages/cli/test/skills.test.ts`.
- `docs/security-review.md`: T1 in goal 1's "Found and fixed", S3 to S5 in goal 2's; the tables, the
  intro and both "What remains" updated; `web/README.md` (strict mode, ports, the policy).

## How OpenCode reads the token (VERIFIED)

- OpenCode **1.19.6** (`opencode-darwin-arm64@1.19.6` from npm, its compiled JS read as strings): the config
  loader replaces each `{file:<path>}` (not on a `//` comment line) with the file's contents, `.trim()`ed and
  JSON-escaped; `~/` is the home, a relative path is relative to the config file.
- OpenCode **2.4.4** (the pinned release zip, SHA-256 `c625fe4a…` as in `clients.ts`): the same loader
  (`W.slice(6,-1)`, `~/` → home, `readFileString`, `.trim()`, JSON-escaped); the 2.x provider's `settings`
  carries `apiKey` (its own v1 → v2 migration maps `options.apiKey` there; the `of` set of setting keys lists
  `apiKey`).
- Then **measured**: in the re-run below both versions sent the token from the reference (every chat call 200;
  without it the bridge answers 401).

## Tests run

- After merging `main` (with `fix/harden-fleet` and `fix/harden-payments`): root `pnpm typecheck` green, root
  `pnpm test` green: `packages/cli` 34 files, 339 tests; `web` 21 files, 95 tests; `demo/measurement` 38; `ops`
  172; every other package unchanged and green. The 6 new goal 1 tests failed on the code before the fix (run
  with the old sources checked out, then restored); the goal 2 tests check behaviour that did not exist before
  (no id in "1.00 of 5.00 UCSD", no warning, no header).
- `demo/measurement`: 38 passed. `ops`: the VPS tests (13) including `caddy validate` with the pinned image.
- `ops/load` (opt-in): `LOAD_TESTS=1 LOAD_BURST_SECONDS=5 vitest run --config vitest.load.config.ts
  load/bridge.load.ts`: 3 passed with the token.
- **Real clients** (`node ops/rehearsal/src/run.ts flows clients`, after `local-node.sh start` and `setup`;
  `docs/rehearsal.md` § 6.5): 61 steps, none failed (26 the clients'). Claude Code 2.1.336, OpenCode 1.19.6 and
  2.4.4: one shot, second turn, tool round trip each; 16 receipts verified, 0 B in clear; 18 calls without or
  with a wrong token all 401, nothing reached the gateway; the token in none of 31 texts. Network stopped,
  29 other containers before and after, no `hedera-*` network left; `run.ts clean`.
- **The real Caddy** (pinned `caddy:2-alpine@sha256:78bd…`, my own container `hardlocal-csp-check`, removed)
  serving `web/dist` with the Caddyfile: the CSP header on `/`, `/proofs`, `/skills/video-cut`; none on
  `/attacker/` or `/api/health`.
- **Browser check, strict** (`STRICT=1 node web/scripts/check-site.ts`, Chromium headless shell of Playwright
  1.63.0, axe-core 4.11.0, tools in a temporary folder; the built site under `vite preview` with the CSP header
  and the meta tag; `services/api`, `attacker`, `demo-runner` on ports 2878x): **112 of 112 views clean**, the
  header on every page, no CSP violation, the Proofs page's button sent its `POST https://testnet.hashio.io/api`
  under the policy (4/12, about 14:20 to 14:32 Paris). Negative control: with `style-src 'none'` and `connect-src
  'self'` the browser logged the blocked style sheet and both relays as console errors, which the check
  reports.

## Libraries

No new dependency in any package. For the checks only (temporary folders, not in the repository):
`playwright-core` 1.63.0, `axe-core` 4.11.0, `opencode-ai` 1.19.6 / `opencode-darwin-arm64` 1.19.6, the
OpenCode 2.4.4 release zip, `@hashgraph/hedera-local` 2.40.2 (installed by `local-node.sh`).

## Decisions to check

1. **Every path of the bridge requires the token, `/local/*` included** (as asked). Consequences: the leak page
   cannot be opened in a browser any more: `sealcell leaks` writes it to `leaks.html` (0600) in the config folder
   and prints its path. The proof stays reachable without the token: `GET /local/status` with a nonce answers 401
   with `x-bridge-proof` only (no status). An HMAC of a caller's nonce gives nothing usable (the token is
   compared directly).
2. **`up` creates the token** when `init` has not run (so the bridge never runs open), reads it once at start;
   deleting the file and running `init` again needs a restart of `up` (the launcher then says "not your bridge").
3. **The token goes to OpenCode by reference** in both versions (no fallback to the value was needed). A config
   folder whose path holds `}`, a quote or a backslash gets the printed snippet with a placeholder instead.
4. **The callers outside my folders were changed** (CLI `commands/claude.ts` and `leaksCmd.ts`,
   `demo/measurement`, `ops/load`, `ops/rehearsal/src/gateway.ts`), minimal edits, because the brief asks that the
   measurement relay and every other caller keep working.
5. **The CSP is stricter than the report's**: no `unsafe-inline` styles, no `data:` images, no `https:` media.
   A recording of the trapped page hosted elsewhere (`VITE_TRAPPED_VIDEO_URL` with https) is refused until its
   origin is added to `csp.ts` and the Caddyfile; `safeMediaUrl` was left as it is.
6. **A meta tag fallback was added** (build only, same list without `frame-ancestors`): the header and the meta
   are the same policy, so they never conflict; the dev server has neither (its live reload needs inline code).
7. **zod's compiled parsers are off on the site** (`jitless`): same answers, slower on very large lists only.
8. **Unknown tokens**: known = the three ids the product uses (Circle USDC, SaucerSwap test USDC, WHBAR); a row
   without a token id (older indexer) reads "(token id not given)".
9. **Look-alike ids**: only **verified** skills count as the originals; close = same without separators, or
   edit distance 1 or 2 with neighbour swaps, counted on the ids as typed or once squashed (so `video-cat` and
   `videocut-x` warn too). The dialog is always required, even for
   the same creator (simplest; the dialog names both creators). No dialog on the host → refused. Store down →
   installs and says the check did not run.

## Requests to the lead

1. **Move `lookAlike.ts` into the sdk** (`packages/sdk`): the site and the CLI hold two copies today, kept
   equal by `web/test/redteamLookAlike.test.tsx`.
2. **The panel and the MCP fleet tools still print an unknown token's symbol alone** (S4 covers the site);
   `tokenUnit` (or an sdk version of it) should be used there too (lane C / the panel's owner).
3. **OpenCode still cannot check the bridge's proof**, and now hands the token to whatever holds the port
   (goal 1, "What remains" 2): same conditions as L2. A fix needs OpenCode to support a launcher (as
   `sealcell claude` does for the coding assistant), or a per-session token rotated by `up`.
4. **The load lane** owns `ops/load`: the two edits there only add the auth header.
5. **`local-node.sh`'s retry** relies on the tool's exit code, but the tool printed "TERMINATED due to docker's
   misconfiguration" and exited 0 on the first start of the day (B18): it should also check that the relay
   answers on 7546 (the rehearsal lane's file).
6. **The bridge status contract is out of date** (review, minor): `docs/contracts/fleet-tools.md` § "The bridge's
   local status JSON" says "No key", and the doc comment of `packages/sdk/src/contracts/bridgeStatus.ts` (and
   spec S7 § 8) has the panel's band read it every 15 s. Since this lane, `GET /local/status` answers 401 without
   `authorization: Bearer <bridge-token>` (or `x-api-key`). Proposed text: "Needs the bridge's local token
   (`authorization: Bearer <token>`, read from the 0600 `bridge-token` file in the config folder); no request
   content." Both files are outside this lane. No panel code reads the route on `main` today; whoever builds the
   band must read the token file (or the lead decides on a separate, content-free route without the token).
7. **`enclave/kit` is timing-flaky under the parallel root `pnpm test`** (3 tests in `hardpay.test.ts` and
   `paymentWindow.test.ts`, from PR 70; they pass alone): the owner of the kit, or the flaky-tests lane.

## Review

The reviewer's three findings, checked against the code (all three were real):

- **Applied, major: the site's manual setups had no token.** `web/src/pages/Inference.tsx`: the OpenCode 2.x
  snippet now has `"apiKey": "{file:<the absolute path of your bridge-token file>}"` (the same placeholder as
  init's `TOKEN_REFERENCE_PLACEHOLDER`), with a line that says where the 0600 file is by default
  (`~/.config/<name>/bridge-token`), to write its full path and never the token. The Claude Code variable now
  reads "<the contents of your bridge-token file>" (init never prints it), and the text says the launcher reads
  the file itself. Test: `web/test/inferenceToken.test.ts` (fails on the old snippet: no `apiKey`).
- **Applied, minor: a moved separator plus one edit got through the look-alike rule.** Both copies
  (`packages/cli/src/mcp/lookAlike.ts`, `web/src/lib/lookAlike.ts`) now take the smaller of the edit distances of
  the ids as typed and of their squashed forms, with the same limit of 2 (so the rule stays "1 or 2 edits", with
  separators ignored; squashed equality is distance 0). `videocut-x` and `v-ideocut-s` now warn; `audio-cut`,
  `cut-video`, `video-cut-pro` and `video-cut-official` still do not. Cases added to `LOOK_ALIKE_CASES` and to the
  site's `IDS` (the two copies are still checked equal on every pair).
- **Not applied here, minor: the bridge status contract says "No key".** The files (`docs/contracts/`,
  `packages/sdk/`, spec S7) are outside this lane: request 6 to the lead, with the proposed text.

Tests after the fixes (`main` with PR 71 merged in first): root `pnpm typecheck` exits 0. `pnpm -r
--workspace-concurrency=1 test` exits 0 on every package (web 97, cli 339, sdk 417 + 6 skipped, api 179,
enclave/kit 108, …). The plain root `pnpm test` (packages in parallel) failed twice on timing in
`enclave/kit` (`hardpay.test.ts` "copies of a paid call's bytes…", "a retry of the same bytes…",
`paymentWindow.test.ts` "stops the work before the window ends"): this lane changes nothing in `enclave/`
(no diff with `main`), and the package passes 108/108 alone. Request 7.

Still open: requests 1 to 7 above.

## What must be wired with the other lanes

- Anything new that calls the bridge must send `authorization: Bearer <token>` (or `x-api-key`), and should use
  `contactBridge` from `@am/cli/bridge-client` to check the proof first.
- The site: any new resource from another origin must be added to `web/csp.ts` and the Caddyfile (the test fails
  if they differ).

## Blockers

None.
