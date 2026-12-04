# Journal: the fleet hardened (December 4, 2026, branch `fix/harden-fleet`)

**Asked:** close the open items of the red team's goal 6 ([`docs/security-review.md`](../../security-review.md),
goal 6, "What remains"; journal [`2026-12-04-redteam.md`](2026-12-04-redteam.md), requests 1 to 3):
a price floor on chain, a pool quote at every turn, authenticated launches; then the docs. Specs:
S6 (§ 1, § 2, § 4, § 7), ARCHITECTURE invariants I5 to I9, I15.

## What was done

1. **The price floor on chain (H1).** The vault already enforced `amountOutMin ≥ amountIn × minRate / 1e18`;
   the routes had `minRate` 0. Now:
   - `fleet_plan` quotes each allowed route (QuoterV2 `quoteExactInput`, V1 `getAmountsOut`, on the
     exact path the vault takes) for the per-operation maximum and drafts `minRate` = half that rate
     (`ROUTE_FLOOR_BPS` 5000, `routeFloor`, `plan.ts`); the summary ends with " · floor ≥ 0.1973
     HBAR/USDC" (or " · price floor set at launch" when the pools cannot be quoted);
   - `fleet_launch` measures it again before the dialog (the draft may be 24 h old), says it in the
     I15 dialog, gives it to `createVault`; a route that does not quote is left out, none: no launch;
   - the host reads each route's floor from the rules (`routeFloors`, kept in step with `set-rules`):
     Smart DCA+ skips a turn whose chosen pool pays under it (no swap sent, one `skip` line, next
     turn a cadence later), the threshold order holds as `under-floor` and watches again; the
     minimum output is raised to the floor when the 1 % slippage would pass under it.
2. **A quote at every turn (H2).** Smart DCA+ quotes both routes for the per-operation maximum at
   every registered, unpaused turn (in parallel with the oracles), writes `poolV2` / `poolV1` (HBAR
   per USDC) on lines that have no quotes of their own (the sdk caps `data` at 16 fields: a buy line
   already has 16), and keeps at most 192 quotes per venue of the last 24 h.
3. **Authenticated launches (H3).**
   - MCP: `launchAuth.ts` signs `{ domain: "fleet-launch/v1", host, expiresAt, launch }` (canonical
     JSON, sdk) with the owner key of `owner.json` (`ownerSigner`, `ownerChain.ts`; Hiero
     `PrivateKey.sign`, ECDSA over keccak256 or ED25519), valid 5 minutes, signed again at each
     `busy` try. Before the dialog, `fleet_launch` reads the key the mirror node shows for the owner
     account (`reads.ownerKey`) and refuses when `owner.json` does not hold it (or the account has a
     key list): a refused signature never wastes a vault.
   - Host: `src/host/launchAuth.ts` and `launch()` in `fleetHost.ts`. Order: schema; the checks that
     need no read (template, model, allowlist, slots, per-owner cap, name, params); `auth` present,
     for this host, not expired, at most 10 minutes; the owner key (one-minute cache, positive and
     negative, read again once when a signature fails against a key older than 30 s; at most 30 mirror reads a minute for accounts not cached, then `busy`); the signature;
     then, with no await in between, the in-flight and per-minute limits and the one-use mark; then
     the chain reads, where the vault's `owner()` (each watched vault for the Sentinel) must be the
     signing account (its mirror `evm_address` or its long-zero address).
   - `MAX_AGENTS_PER_OWNER` (default 3) and `OWNER_ALLOWLIST` (comma-separated `0.0.x`, optional) in
     the host's environment; `bootFleetHost` always requires the signature (no setting turns it off).
     `createFleetHost` takes `launchAuth: { required: false }` for unit tests only.
   - New host error codes: `unauthorized` (401; 403 for the allowlist), `owner-limit` (409).

## Files written

- `contracts/test/AgentVaultFloor.t.sol` (new; no contract change was needed).
- `packages/cli/src/mcp/fleet/`: `launchAuth.ts` (new), `plan.ts` (floors, `withRouteFloors`,
  `floorSummary`, `rulesAtLaunch(…, floors)`), `tools.ts` (`measureFloors`, the owner-key check,
  the dialog's floor line, the signed launch, the owner-wallet message), `reads.ts` (`quote`,
  `ownerKey`), `ownerChain.ts` (`ownerSigner`), `abi.ts` (`SAUCERSWAP_QUOTE_ABI`), `index.ts`
  (quoter addresses, exports); tests `test/hardenFleet.test.ts` (new), `fakes.ts`, `tools.test.ts`,
  `thresholdPlan.test.ts`.
- `enclave/fleet-host/`: `src/host/launchAuth.ts` (new), `src/host/fleetHost.ts`, `src/api.ts`
  (`auth`, codes), `src/kit.ts` (`HostReads.ownerKey`), `src/adapters/hedera.ts`, `src/env.ts`,
  `src/boot.ts`, `src/service.ts`, `recipes/smartDcaPlus.ts`, `recipes/thresholdOrder.ts`; tests
  `test/hardenFleet.test.ts` (new), `fakeHedera.ts` (the owner's key, `signedLaunch`, key reads),
  `boot.test.ts` (signed, and an unsigned launch refused 401), `e2e.test.ts` (the real MCP signs, the
  real host checks), `smartDcaPlus.test.ts`, `thresholdOrder.test.ts`, and one option line in
  `fleetHost.test.ts`, `thresholdHost.test.ts`, `redteamFleet.test.ts`, `server.test.ts`.
- Docs: `docs/contracts/fleet-host-api.md` (`auth`, the check order, the codes, the floor, the
  quote at every turn), `docs/contracts/fleet-tools.md` (the floor in the draft and the dialog, the
  signed step 5, the owner-key check), `docs/security-review.md` (summary, both tables, goal 6:
  H1 to H3 under "Found and fixed", "What remains" rewritten).

## Tests run

- Before the fixes (checked by reverting each piece): the floor tests fail (the host sent swaps the
  vault refused, journaled as host refusals each turn; a raised floor not followed), the per-turn
  quote test fails (the fresh agent bought on pools moved 18 %), the launch tests fail (unsigned
  launches were born; `auth` was an unknown field).
- After, offline: `enclave/fleet-host` 179 passed (17 files; was 161 before the new ones),
  `packages/cli` 321 passed (31 files, after merging `main`), recipes included; forge 1.5.1
  (`/Users/beorlor/.foundry/bin/forge`) `forge test` 260 passed (21 suites, `AgentVaultFloorTest` 4),
  `forge fmt --check` clean (the soldeer dependencies restored with `forge soldeer install`, checksums
  of `soldeer.lock`, not committed); root `pnpm typecheck` and `pnpm test` green after merging `main`
  (`250e597`): sdk 417 (+6 skipped), plugin 65, api 165, kit 91, gateway 55, deploy 169, skill-base
  106, web 83, ops 172, data-seller 65, and the rest. The panel was not changed, so its engine tests
  were not run.

**Libraries:** none added. Used: `@hiero-ledger/sdk` 2.91.0 (`PrivateKey.sign`, `PublicKey.verify`,
already a dependency of both packages), `viem` 2.58.8.

## Decisions to check

1. **The floor is half of the pool's rate** for the per-operation maximum, measured at launch. A
   tighter floor would stop an honest agent after an ordinary move of the thin test pools, and the
   owner cannot lower a floor while the agent runs; half bounds a hacked host's loss to a sandwich
   at half of each swap. Never derived from an oracle (the pools are about 47 times off).
2. **Measured again at launch**, not taken from the draft (a draft lives 24 h); the dialog shows the
   launch's numbers. A route that does not quote at launch is left out of the rules (the agent can
   only use the other one), none: no launch (`network-error`).
3. **A pool moved at the moment of the launch** sets the floor from the moved rate (too low or too
   high: in the second case the agent skips until the pool comes back, or the owner relaunches).
   Taking the lower of the plan's and the launch's quotes would bound one side; not done.
4. **The summary's floor** is the lower of the two routes' floors, 4 decimals rounded down; the AI's
   count "(24/day × 0.015)" is dropped first if the line would pass 160 characters.
5. **The quote at every turn** is of the per-operation maximum (the floor's size), so on a buy turn
   the pools are quoted twice (that size, then the planned one); 2 more `eth_call` per turn.
6. **The signature covers the raw body as sent** (canonical JSON, minus `auth`), not the parsed one:
   a field the client omits and the schema defaults (`params`) is not signed as `{}`.
7. **A signed launch is marked used once it is counted** (after the `busy` check), so a `busy` answer
   does not burn it; the MCP signs again at each try anyway.
8. **Per-owner cap 3 of 5 slots**, keyed by the signing account; a launch under way holds its place
   (see Review). Key cache one minute, read again once on a failed signature against a key older
   than 30 s (see Review); 30 key reads a minute for uncached accounts.
9. **The vault owner check accepts** the account's mirror `evm_address` or its long-zero address
   (which of the two Hedera gives as `msg.sender` of the owner's `createVault` depends on the
   account's alias; both are the same account).
10. **The activation stays unsigned** (it only completes a birth the owner signed and funded); noted
    in "What remains".
11. **No change to the panel**: the floor is in the summary (shown as is) and in the MCP's dialog.

## Requests to the lead

1. **The skill's summary form** (`packages/claude-plugin/skills/launch-online-agent/SKILL.md`, step 2,
   not this lane's folder): the summary now ends with " · floor ≥ <x> HBAR/USDC" (or " · price floor
   set at launch"); the skill should say what it means ("the vault refuses any swap that gets less
   HBAR per USDC than this"), and that the long AI part may be dropped for it.
2. **The compose of the fleet host** (`enclave/deploy`, `fleetHostCompose`): to use the allowlist for
   the demo, add `OWNER_ALLOWLIST=<our owner accounts>` (and `MAX_AGENTS_PER_OWNER` if 3 is not
   right) to the measured environment, and to the verifier's allowlist of keys if it checks them.
3. **The rehearsal** (`ops/rehearsal/src/fleet.ts`): it uses the real `createFleetDeps` and the real
   host, so the launch now quotes the local pools from the MCP and is signed with the owner's ECDSA
   key; the local mirror node must show that key (it does for a created account). Worth one run
   before Sunday; nothing to change in its code as far as I can see.
4. **Drafts made before this change** keep working (no action): the launch measures the floor itself.
5. **The load lane** (`ops/load`): any launch it sends to a host built with `bootFleetHost` must now
   carry `auth`; `signedLaunch` in `enclave/fleet-host/test/fakeHedera.ts` (or `signLaunch` of
   `@am/cli/mcp/fleet`) shows how.

## To wire with the other lanes

- `invariants.md` (not this lane's): the launch signature is a new check under the fleet's
  invariants (I6 is the vault's certificate check; this is the host's own gate before it). Suggest a
  line with the tests above.
- The site's agent page could show the floor from the rules (`swapRoutes[].minRate`) and the
  turn's `poolV2` / `poolV1`.

**Blockers:** none.

## Review (after the reviewer's pass)

Applied (one commit, tests fail on the code before):
1. **Major: the per-owner cap (and the slots, and the names) could be beaten by concurrent launches**
   (the reviewer's `race.mts`: 4 signed Sentinel launches at once, all born). Now a launch, once
   counted (no await between the checks and the count), holds its slot, its name and its place in the
   owner's cap in `pendingLaunches` until it is born or refused (`finally`); `checkBeforeReads` counts
   the live agents and the other launches under way (never its own place), before and after the
   reads. Tests (`hardenFleet.test.ts`): 4 launches at once from one owner give 3 born and 1
   `owner-limit`; the same name twice at once gives 1 born and 1 `name-taken`; 3 launches for 1 slot
   at once give 1 born and 2 `slots-full`; a refused launch gives its place back. A launch that is
   born may be counted twice for a microtask (stored and not yet released): a conservative refusal
   at worst, never a pass.
2. **Minor: key rotation.** The owner key's cache is now one minute (was 5), and a signature that
   fails against a key read more than 30 s ago reads the key again once (within the per-minute
   budget) and checks again. So an honest owner who rotated the key launches at once (no half
   launch: the MCP's fresh check and the host now agree), and a key rotated away is refused within
   one minute at most (at once if a new-key launch came first). Tests: a key rotated between two
   launches (the new key launches with one more read; the old one is then refused with no read), and
   the old key refused after one minute.
3. **Minor: the order of the launch checks in `docs/contracts/fleet-host-api.md`** now follows the
   code: no-read checks, `auth`, the signature (with its key read), then `busy` and the count.
4. **Minor: H3's severity** is low in both places of `docs/security-review.md` (it closed the low
   "junk launches" item; the table said low). H3's text also gives the new cache and the concurrent
   cap with their tests.
5. **Minor: `test_floor_demoNumbers` could not fail** (a pure copy of the formula). Replaced by
   `test_floor_demoNumbersHeldByTheVault`: the mock pool at the demo's rate (0.50 USDC gives
   21.190403), the owner raises the route's floor to the MCP's formula (21190403e12), the vault
   refuses `least − 1` (10595200) before the router and fills `least` (10595201) at the pool's price.

Rejected: none.

Still open: the items of `docs/security-review.md` "What remains" (goal 6), unchanged; an owner with
several accounts still holds more slots (the allowlist closes it for the demo).

Tests after the review: root `pnpm typecheck` exit 0; root `pnpm test` exit 0 (`enclave/fleet-host`
184 passed in 17 files, `packages/cli` 321 passed in 32 files, every other package green); forge
1.5.1 `forge test` 260 passed (21 suites, `AgentVaultFloorTest` 4).

## After merging `main` (the load lane)

- `enclave/fleet-host/test/manyAgents.test.ts` and `ops/load/load/fleet.load.ts` (lane "load")
  launched without a signature: after the merge the 4 tests of `manyAgents.test.ts` failed with
  `unauthorized`. Both now launch with `signedLaunch` (the owner key the fakes serve), as
  `hardenFleet.test.ts` does, and raise `maxAgentsPerOwner` in their own test host only (one owner
  holds every agent: they measure many agents in one host, not the per-owner cap). `launchAuth.required`
  stays at its default (true); no production default changed; every assertion kept.
- Tests: `@am/fleet-host` 188 passed (18 files); `LOAD_TESTS=1 vitest run --config
  vitest.load.config.ts load/fleet.load.ts` 2 passed (48 h fake clock: 48 turns per agent, none
  bad, heap +3.5 MB; real time: guardian pause 5.3 s, stop 6.1 s, all 48 turns 48.5 s); root
  `pnpm typecheck` and `pnpm test` green (fleet-host 188, cli 323, api 166, sdk 417 + 6 skipped, ops 172,
  ops/load 3, and the rest).
