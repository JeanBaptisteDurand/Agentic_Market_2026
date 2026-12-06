# Lane "launchfix" (6/12, night): the browser launch after the checks

**Asked:** fix the browser launch after the checks of 6/12: the review of PR #130 (PR130-1 to PR130-7), the
launch check (LAUNCH-1 to LAUNCH-5), one item from the Chat lane via the lead (the "no wallet" sentence
of `/launch` when the browser has no wallet extension), and the review of PR #132 (PR132-1 to PR132-7, the
Chat's side of the launch, with the reviewer's failing tests), in the launch relay
(`services/demo-runner/src/launch.ts`), the fleet host (`enclave/fleet-host/**`), the Chat's launch
(`front/src/lib/launch.ts`, `front/src/ai/launchChat.ts`) and `docs/contracts/fleet-host-api.md`. Specs:
S6 § 1 (the slots), `docs/contracts/fleet-host-api.md`. Branch `fix/launch-after-checks`, rebased on
`main` at d910164 (PR #140), no overlap with it.

## Each finding, and what changed

| Finding | Verdict here | Change |
|---|---|---|
| **PR130-1** (blocker) `/launch/sealed` counts after an await | Confirmed in the code: `add()` came after `await c.req.arrayBuffer()`. | Both counts are claimed right after their checks, before any await, and given back for a body under 32 bytes, an unreadable body, an unreachable host or a timeout, and the host's outer `400`/`413` (junk it cannot open). Global cap 200 → **5000 an hour** (`DEFAULT_LAUNCH_CAPS` and the `config.ts` default); 30 per client unchanged. Test: 60 concurrent envelopes from one client → 30 forwarded, 30 refused; another client still goes through; 5 junk and 5 short bodies do not count. |
| **PR130-2** (blocker) host #430's slots, found out after 4-5 wallet transactions | Confirmed. | The policy is below. The host's `/health` now gives `free` and `open`, and `?owner=0.0.x` gives that owner's room (`room()`, the same checks as a launch). The relay passes the slots and the room through `/launch/health?owner=`. The Chat refuses **before the plan card**, and `runLaunch`'s first step refuses **before any wallet window**. |
| **PR130-3** (major) `/topic` and `/order` caps raced | Confirmed. | The caps are checked before the reads (a cheap refusal), then **again after the last await, and claimed in the same synchronous block** (also the used request, the nonce and the budget). Per-client caps: 12 topic requests and 120 orders an hour, counted before any read. **A daily HCS budget**: 2 USD a UTC day of the demo account's spending through the relay (a topic 0.01 USD, a message 0.0001 USD per 1 KB chunk, ESTIMATED from Hedera's fee schedule), claimed before the transaction and refunded if it fails. Global topic cap 20 → 60 an hour. Tests: 25 concurrent topic requests create 3 topics (the owner's cap); 40 concurrent orders post 30; the budget refuses a third topic and comes back the next day. |
| **PR130-4** (major) a resume could fund an agent the host had discarded, or fund twice | Confirmed. | `funded()` first checks a kept transfer hash: success → done; no receipt yet → it refuses to send again ("check it on HashScan, then resume"); reverted → it sends again. The hash is now saved (through `onProgress`, so in local storage) **before** the receipt wait. Before sending, the step checks the birth. If `activateBefore` is less than 3 minutes away, the launch waits for the birth to lapse; the host then forgets it, with its slot and its name, and the agent is born again (one more signature). Otherwise the step asks the host for the agent's phase (sealed `GET /agents/<address>`): `born` → send; `active` → done; unknown or stopped → born again. There is at most one new birth per run. In `active()`, when the host answers `unknown-agent` or `wrong-phase`, the user sees "This launch expired… the 25 HBAR sent to it stay on its account. Resume to launch a new agent: one more signature, and 25 HBAR again", and the state forgets `born` and `funded`. |
| **PR130-5** (minor) unbounded mirror-node reads | Confirmed. | Per-client caps before any read (above). An account's key is kept 60 s, including "no such account". A topic this relay did not create is remembered as such for 60 s. Test: 4 bad requests → `401, 401, 429, 429` with 1 key read; 4 orders on an unknown topic → `404 ×3, 429` with 1 topic read. |
| **PR130-6** (minor) long-zero vault owner with relayed orders | Confirmed (`checkSigner` accepts the long-zero owner, `checkRelayedOrder` never can). | Right after the vault read, an `ordersSigned` launch whose vault owner is not the EVM address of the account's ECDSA key is refused at once: `400 bad-request`, "relayed orders need a vault owned by your wallet's EVM address…". Test: 0 waits. |
| **PR130-7** (minor) the visitor's clock | Confirmed. | `/launch/health` returns `now` (the relay's clock). The browser dates the topic request, `set-rules`, the launch and `sendOrder` by it (an offset read once per run). The relay's expiry refusals give its time and say to check the computer's clock. Test: a relay 10 minutes ahead → the launch's `expiresAt` is the relay's time + 300 s. |
| **LAUNCH-1** (major) "Only 150.6 h of price history (need 72.0 h)" | Confirmed, and so is the second checker's deeper cause. | Each condition now has its own reason: "Only N price samples in 7 days (need 12)" or "Only X h of price history (need 72.0 h)". The cause: the Chainlink history estimated its stride from **one** gap (the last two testnet rounds, 90 s apart) → stride 80 → about 10 samples in 7 days, under 12, on every first turn after a host (re)start. The stride is now averaged over the last 64 rounds (one more read, once per host process). Test with testnet's shape (rounds about 850 s apart, the last gap 90 s): the first refresh has ≥ 12 samples, ≥ 72 h and ≤ 48 reads. |
| **LAUNCH-2** (minor) fees "about 10" | Confirmed (measured 15.15 HBAR). | `OWNER_FEES_TINYBARS` 10 → **18 HBAR** (also PR132-6; an owner association included): the card now says "enough" only from 43 HBAR. |
| **LAUNCH-3** (minor) the agent page says "from Claude Code" | Not my file (`front/src/pages/proofs/tabs/Agents.tsx:248`, and `:231` for the approval). | Request to the lead, below. |
| **LAUNCH-4** (minor) the Chat's stop posts no HCS stop order | Not my file (`front/src/ai/agents.ts:372`, the stop and its note). | `sendOrder` in `lib/launch.ts` is ready (now dated by the relay's clock). Request to the lead, below. |
| **LAUNCH-5** (minor) the refusal repeats its first sentence | Confirmed (the thread prints `shown. message`). | `shown` is now "name already used" (and "name in use by a stopped launch"); the message is unchanged. |
| Lead's item: "Connect wallet" promised without a wallet extension | Confirmed (`launchChat.ts` NO_WALLET when `provider()` is null). | New `NO_BROWSER_WALLET`, in the Chat lane's `/agents` wording: no wallet extension, so no button and agents read only; to launch, MetaMask on Hedera testnet (network 296, RPC Hashio) and a testnet account from portal.hedera.com, or OpenCode or Claude Code. Result flag `noBrowserWallet: true`. |
| **PR132-1** (major) an account not associated with a token cannot approve it | Confirmed (the account read lists only associated tokens; "absent" was read as 0, and the card said the allowance works). | A new step `tokens`, before the vault: for each token of the plan, the relationship is read on the mirror node (`/api/v1/accounts/<id>/tokens?token.id=`); if it is missing, a wallet window calls HIP-719 `associate()` (selector `0x0a754de6`) on the token's EVM address. Tokens associated this way are kept in the state, so a resume never associates twice. The card says "not associated … the launch first opens one more wallet window", counts that window, and no longer says "the allowance works without it". `front/README.md` says the same. |
| **PR132-2** (major) a resume re-sends a signed transaction whose receipt never came | Confirmed. | `sendOnce`: every wallet transaction (owner association, vault, vault association, each allowance, the HBAR, the registration) keeps its hash in `state.pending` as soon as the wallet gives it, and saves it (local storage) before the receipt wait. A resume looks at that receipt first: seen → used, unseen → refused ("sent already… check it on HashScan, then resume"), reverted → sent again. **One tab at a time per launch**: a lock in local storage, renewed at each step (3 minutes), released at the end. Not done: a second relay topic when the relay's answer is lost (the relay does it, rare). |
| **PR132-3** (major) the typed name binds no amount | Confirmed (`fleet_launch` makes the person type the total budget). | The card's typed text (`card.name`, which `Market.tsx` already passes as `typeName`) is now **the total budget**, the SaucerSwap test USDC allowance (`6` for 2 a day for 3 days); the last line says "To confirm, type the total budget your vault may spend, 6 (SaucerSwap test USDC)". `Market.tsx` and `ChatParts.tsx` needed no change (the field shows "Type <value> to confirm"). |
| **PR132-4** (major) the host's and the relay's refusals come after the paid steps | Confirmed. | Before the card: the host's room for this owner (PR130-2 above: full, its cap, through `/launch/health?owner=`), and **a live agent of the same name on our indexer** (`/api/fleet?owner=`; any state but `stopped`) → "You already have an agent named dca-1 (active)…". Moving the topic and `set-rules` before the vault was not done: a resume that recomputes the rules (PR132-5) would then need a new topic, since the host takes the first signed `set-rules`. |
| **PR132-5** (major) a resume never re-checks the host or the rules | Confirmed. | On resume, while the vault is not created (and no `createVault` is pending), the `host` and `rules` steps run again (a redeployed host, today's floors, an end counted from now). Once the vault exists, an end within 10 minutes refuses the resume. The card shows the vault's end, and the born agent's HBAR deadline when it waits for them. |
| **PR132-6** (minor) the fee estimate | Same as LAUNCH-2. | 18 HBAR. |
| **PR132-7** (minor) the network checked only before the card | Confirmed (the price floors were quoted through the wallet before any switch). | `runLaunch` makes sure the wallet is on Hedera testnet first (switching it if needed); a refusal is a resumable step error. |

### The policy for the open host (PR130-2)

- **Slots:** `MAX_AGENTS=30` on #430 (deploy config, below; the image allows up to 50; docs/load.md measured 49 agents on one host).
- **One live agent per owner outside the team.** On a host without `OWNER_ALLOWLIST`, the new `MAX_AGENTS_PER_OPEN_OWNER` (default 1) caps the live agents **and the launches under way** of an owner not in `TEAM_OWNERS`. That also gives each such owner at most one of the in-flight places, and its launches per minute drop to its cap + 2 = 3.
- **The team:** `TEAM_OWNERS` (the team's accounts) keep `MAX_AGENTS_PER_OWNER` (3) and may take the `RESERVED_TEAM_SLOTS`, which no other owner can take. The demo and the video can always launch.
- **Shorter holds:** an unfunded born agent holds its slot 10 minutes (`ACTIVATE_WITHIN_SECONDS`, was 30). An active agent its owner never registered stops after 30 minutes (`UNREGISTERED_GIVE_UP_SECONDS`, was 2 h; the Sentinel's guardian wait too). The MCP and the browser both register right after the activation.
- **In-flight places:** `LAUNCH_IN_FLIGHT` (default 4, unchanged) can now be raised by the host's environment; 8 is proposed for #430.
- **Said before any wallet step:** the host's `/health?owner=`, through the relay, to the Chat (above).
- **Hosts with an allowlist (#311 and the others):** the open policy does not apply to them.

## Files

- `services/demo-runner/src/launch.ts`: the synchronous claims, give-backs, per-client caps, daily HCS budget, caches, `/health` with `now`, slots and room, clock hints.
- `services/demo-runner/src/config.ts`: **two defaults only** (topics per hour 20 → 60, sealed per hour 200 → 5000). This file is outside my listed files: see "Decisions to check".
- `services/demo-runner/test/launch.test.ts` (5 new tests, fake host with slots, room and junk), `services/demo-runner/README.md`.
- `enclave/fleet-host/src/host/fleetHost.ts` (`capRefusal`, `room`, the open policy, `slots()`, the long-zero refusal, 30-minute give-up), `src/api.ts` (10-minute activation), `src/server.ts` (`/health` fields and `?owner=`), `src/env.ts` (`TEAM_OWNERS`, `MAX_AGENTS_PER_OPEN_OWNER`, `RESERVED_TEAM_SLOTS`, `LAUNCH_IN_FLIGHT`), `src/boot.ts`, `src/service.ts` (`launchLimits`), `src/chain/priceHistory.ts` (the stride), `recipes/smartDcaPlus.ts` (the reasons).
- `enclave/fleet-host/test/`: `browserLaunch.test.ts` (3 new tests; the relayed-orders test now registers its agent, as the real flow does, since an unregistered agent stops after 30 minutes), `chain.test.ts` (1 new), `smartDcaPlus.test.ts` (1 new), `boot.test.ts` and `server.test.ts` (the `/health` shape: `free`, `open`, `owner`).
- `front/src/lib/launch.ts` (`HostRefusal`, `agentPhase`, the receipt check, the hash kept before the wait, the relay's clock, the host's room in the first step, the rebirth), `front/src/ai/launchChat.ts` (the room before the card, the fees, LAUNCH-5, `NO_BROWSER_WALLET`).
- `front/test/launch.test.ts` (6 new tests), `front/test/chatlaunch.test.tsx` (1 new test, 2 extended; the typed text is now the budget, and the new `tokens` step appears in the kept states), `front/test/launch-pr132.test.tsx` (the PR #132 reviewer's 6 tests, as written, and 2 more: the owner's association and the network first), `front/test/fakeLaunch.ts` (the room, the clock, the phase, the expired activation, a pending receipt, unassociated tokens with HIP-719 `associate()`, an admission valid 30 days).
- `front/README.md` (the launch section: twelve steps, the checks before the card, the association, the typed budget, the kept hashes, the resume checks, the lock).
- `docs/contracts/fleet-host-api.md`.

## Tests (run at the end, offline)

- Every new test was run against the old sources first and failed there, then passed on the new sources: the relay's 5, the front's 9 (the extended ones included), and the 8 of `launch-pr132.test.tsx`. The host's were checked by their assertions, on refusals and values that did not exist before.
- `@am/demo-runner`: 72 tests, 4 files, all pass (`launch.test.ts` 21, 5 new).
- `@am/fleet-host`: 233 tests, 24 files, all pass (5 new, 3 updated).
- `@am/front`: 341 tests, 27 files, all pass (launch, Chat launch and the PR #132 file: 37).
- `pnpm typecheck` at the root: passes (every package, `ops/` included).

No new library.

## Deploy (for the lead) and live checks

1. **Demo runner (VPS):** deploy the new `services/demo-runner` (`launch.ts`, `config.ts`) and restart it. No new variable is needed. If the VPS sets `DEMO_RUNNER_LAUNCH_SEALED_PER_HOUR` or `DEMO_RUNNER_LAUNCH_TOPICS_PER_HOUR` itself, raise them to 5000 and 60 (or remove them).
2. **Site:** rebuild and deploy the front (`front/src/lib/launch.ts`, `front/src/ai/launchChat.ts`).
3. **Fleet host #430: a new image** (`enclave/fleet-host`), then a new measured compose, `AllowImage` and admission.
   - Keep the same settings as now: no `OWNER_ALLOWLIST`, same `GATEWAY_URL`, `AI_*`, `AGENT_PAGE_BASE_URL`.
   - Add through `extraEnv` (measured, in the clear):
     - `MAX_AGENTS=30`;
     - `TEAM_OWNERS=<the team's accounts, comma-separated>`: at least `0.0.11735548` (the demo owner used for the browser launch) and the accounts JB films with;
     - `RESERVED_TEAM_SLOTS=5`;
     - `LAUNCH_IN_FLIGHT=8`.
   - `MAX_AGENTS_PER_OPEN_OWNER` defaults to 1: leave it out, or write it to make it visible.
   - A redeploy drops the host's in-memory agents. On #430 that was `launch-check`, already stopped (its vault killed). The agents dca-1 to dca-5 are on the older hosts and are not touched.
   - If the host's URL changes, update `DEMO_RUNNER_FLEET_HOST_URL`.
4. **Live checks:**
   - `curl -s https://sealy-ia-harness.xyz/demo-runner/launch/health | jq '{now, slots: .host.slots, caps}'` should show:
     - `now` (unix seconds);
     - `slots` = `{ used, max: 30, free, open: { slots: 25, free, perOwner: 1 } }`;
     - `caps.sealedPerHour` = 5000 and `caps.topicsPerHour` = 60.
   - `curl -s 'https://sealy-ia-harness.xyz/demo-runner/launch/health?owner=0.0.11735548' | jq .host.owner` → `canLaunch: true` (a team account).
   - Any other account → `canLaunch: true`. After that account has one agent live: `false`, "owner-limit".
   - `/chat`, `/launch dca <new-name> 0.5` with a wallet: plan card, 11 steps. The agent's first journal line should be either a decision with `avg7d`, or a reason that names the right condition. It must not be "Only 150.6 h of price history (need 72.0 h)".
   - `/chat` with no wallet extension (a fresh private window without MetaMask), `/launch dca x 0.5`: "This browser has no wallet extension…". No "Connect wallet button in the chat's header".
   - The plan card asks to type the total budget (for `/launch dca x 0.5` with the defaults: `14`), not the name.
   - With an account never associated with SaucerSwap test USDC, the card counts one more window ("associate your account with SaucerSwap test USDC"), and the launch opens it first.

## Decisions to check

1. **Re-check after the await instead of claim-before-reads** for `/topic` and `/order`: concurrent requests cannot pass together, and unverified requests never hold a victim owner's slots. `/sealed` claims before its await: the relay cannot verify a sealed envelope.
2. **The holds:** 10 minutes for an unfunded birth (the finding suggested 5: a person at the HBAR window needs time), 30 minutes for an unregistered agent (suggested 15). The browser waits for a birth within 3 minutes of its end and launches again.
3. **The open-owner cap defaults to 1 on any host without an allowlist** (boot default). The MCP's own launches by an owner outside `TEAM_OWNERS` are limited to 1 there too.
4. **No separate activation budget on the relay:** it cannot tell an activation from a launch inside the seal. With the synchronous claims, using up the 5000 an hour takes about 170 distinct clients.
5. **The daily HCS budget** (2 USD) and its fee estimates (a topic 0.01 USD, a message chunk 0.0001 USD) are fixed in code (`DEFAULT_LAUNCH_CAPS.hcsUsdPerDay`), not in `config.ts`.
6. **`config.ts` of the runner** (two default numbers) is outside my listed files: the live defaults come from it, and the Chat lane's caps there are untouched.
7. **`front/README.md`** (its launch section) is outside my listed files: PR132-1 asked for it, and it described the old card and the typed name.
8. **The typed confirmation is the total budget alone** (as `fleet_launch`), not the name plus the budget; the title still names the agent.
9. **A long-zero vault owner on a non-relayed launch** (the MCP's own topic) is still accepted, as before: only relayed orders need the EVM owner.

## Requests to the lead

- **LAUNCH-3** (`front/src/pages/proofs/tabs/Agents.tsx:248`, also `:231`): "Only the owner can pause, stop or top up this agent, from the Chat with the owner's wallet or from OpenCode or Claude Code", or link to `/chat`.
- **LAUNCH-4** (`front/src/ai/agents.ts`, the stop, about line 372): for an agent launched from the browser (its orders topic is the relay's), call `sendOrder({ wallet, fetch }, from, ordersTopic, { v: 1, type: "stop", zeroAllowances: true })` from `@/lib/launch` after `kill()` (one more signature). Then remove "The browser cannot post the HCS stop order"; the host stops the agent at once.
- **A follow-up, not done:** check the agent's phase before `registered` as well. An agent stopped after 30 minutes unregistered would otherwise be registered dead. The resume of a stopped launch reaches that step only if the visitor left the registration window open more than 30 minutes.
- **The local rehearsal** (`ops/rehearsal/src/fleet.ts:73`, not my folder): it boots a host without an allowlist and launches three agents for one owner, so the new default (one per owner outside the team) would refuse the second. Add `MAX_AGENTS_PER_OPEN_OWNER: "3"` (or `TEAM_OWNERS: <the rehearsal's owner>`) to its `readFleetHostEnv({...})`. The unit tests and `ops/load` build the host with `createFleetHost`, where the policy is off unless asked, so they are not affected.
- **Finding (c) of PR130-2, not done:** a launch with a nonexistent `ordersTopic` still waits 30 s for `set-rules` while it holds an in-flight place. With the open cap of 1, one account holds at most one place. Raise `LAUNCH_IN_FLIGHT` to 8 for #430.

## Blockers

None.
