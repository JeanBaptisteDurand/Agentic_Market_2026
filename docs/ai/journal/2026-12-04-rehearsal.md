# 2026-12-04 — lane `rehearsal` (branch `test/local-hedera-rehearsal`)

**Asked:** run the product's real code against a local Hedera network before testnet, find the bugs only
a real network shows, fix them with tests, write the report (harness: [`ops/rehearsal/`](../../../ops/rehearsal/README.md);
the report is [`docs/rehearsal.md`](../../rehearsal.md)), the lead's brief of lane `rehearsal`.

## Files

- New: `ops/rehearsal/` (`local-node.sh`, `README.md`, `.gitignore`, `src/*.ts` harness, `test/harness.test.ts`),
  `ops/src/localRehearsal.ts`, `ops/src/localLive.ts`, `ops/test/localRehearsal.test.ts`,
  `ops/test/recordDeploymentLocal.test.ts`, `ops/test/deployShGuard.test.ts`,
  `enclave/kit/test/gasWiring.test.ts`, `enclave/deploy/test/gasWiring.test.ts`,
  `contracts/script/rehearsal/RehearsalMocks.sol`, `contracts/test/RehearsalScripts.t.sol`,
  `enclave/kit/src/gas.ts`, `enclave/kit/test/gas.test.ts`, `enclave/fleet-host/test/registerGas.test.ts`,
  `docs/rehearsal.md`, this journal.
- Changed: `ops/src/env.ts`, `ops/src/hiero.ts`, `ops/src/deploymentsFile.ts`, `ops/src/cli/createTopics.ts`,
  `ops/src/cli/publishSkill.ts` (+ test), `ops/tsconfig.json` (includes `rehearsal/`),
  `contracts/script/HederaTestnet.sol`, `DeployPlatform.s.sol`, `deploy.sh`, `record-deployment.mjs`,
  `enclave/kit/src/{index,admission,erc8004,testing}.ts`, `enclave/deploy/src/adapters.ts`,
  `enclave/fleet-host/src/adapters/hedera.ts` (+ test), `enclave/fleet-host/src/host/erc8004.ts`.

## Tests

- `pnpm typecheck` and `pnpm test` at the root: green before merging `main` (1 756 tests passed) and after
  it, up to PR 47 (1 996 passed; the harness followed `main`'s new `payee` field of the x402 payer).
- `forge test`: 215 passed (with `RehearsalScripts.t.sol`); `forge build --sizes`: unchanged sizes.
- The rehearsal itself: 57 steps, all ok on the last full run on a fresh local network, after merging
  `main` up to PR 47 (`docs/rehearsal.md` § 4); ten runs in all, each finding fed § 2. The local network was stopped
  (`local-node.sh stop`) and the 29 other containers of the machine were running before and after.

## Libraries

`@hashgraph/hedera-local` 2.40.2 (run from `ops/rehearsal/.local`, never installed in the workspace), its
images (consensus node 0.72.0, mirror node 0.151.0, relay 0.75.0); `@x402/hedera` 2.33.0's facilitator code
(already a dependency of the kit), `@hiero-ledger/sdk` 2.91.0, `viem` 2.58.8 (already in `@am/ops`). No new
dependency in any `package.json`.

## Decisions to check

1. **Chain 298, as briefed.** Our code signs EIP-712 and EIP-155 for 296 everywhere; the rehearsal points
   the mutable constants at 298 in its own process (`ops/rehearsal/src/profile.ts`) rather than changing
   the sdk. The alternative (reconfigure hedera-local to chain 296) would need no profile but would make
   the chain id useless as a guard.
2. **`WHBAR_TOKEN_ID` kept at 0.0.15058**: the router stand-ins accept testnet's WHBAR address in the path
   and pay a local WHBAR; the Smart DCA+ routes and the vault's checks run on testnet's exact bytes.
3. **Stand-in routers created with `ContractCreate`** (not the relay), because that is how SaucerSwap's are
   (B3).
4. **Gas margin = twice the relay's estimate** (min 100 000, max 14 M) for the machines' writes; fixed
   limits stay where they were (fleet host) except `REGISTER_GAS` (3 M).
5. **The tool's two relocations** (Postgres on 5434, bridge network 10.227.0.0/16) are done by
   `local-node.sh` on its own installed copy, because other projects of this machine hold 5433 and
   172.27.0.0/16.
6. `ops/tsconfig.json` now type-checks `ops/rehearsal/` (it imports other packages' sources by relative
   path; no dependency added).

## Requests to the lead

1. **One network seam instead of the profile** (`packages/sdk`, all adapters): a `HederaNetwork` value
   (chain id, `Client` factory, relays, mirror node, external addresses) passed to the adapters
   (`createHederaOps`, `createHederaUsdcTransfers`, `createHieroOwnerChain` in `packages/cli`,
   `createHieroAgentHcs`, `hederaChainWriter`, `createAdmissionWrites`), so a local or second network
   needs no monkey patching. Not needed for testnet.
2. **`packages/sdk` `buildVaultRules` (called by the fleet tools' `smartDcaRules`)** turns router contract
   ids into long-zero addresses. Fine for SaucerSwap (B3), but add a comment, and if a router or pay
   recipient is ever a contract created through the relay, take its `evm_address` from the mirror node.
3. **`packages/cli` `createX402Payer` / `createInitWalletSigner`:** they freeze the payment with
   `@x402/hedera`'s own copy of the Hedera SDK (2.90.1, `Client.forTestnet`): fine on testnet; noted
   because a network seam (request 1) must reach that copy too.
4. **Git-ignore `contracts/broadcast/298/`** (root `.gitignore`, not my folder): the rehearsal writes forge
   broadcasts there (I delete them after each run).
5. `docs/runbook-testnet.md`: say "run `publish-skill --update` a few seconds after `setStatus`" (B5).
6. DeploymentsSchema has the literals `hedera-testnet`/296: the indexer and the fleet host read a local
   file only through a copy with those literals (`readerCopy`). Optional: accept `hedera-local`/298 behind
   the same guard.

## To wire with the other lanes

- Lane C (fleet host): `createRelayEvm({ chainId })` is new and optional (default 296); `REGISTER_GAS` is
  3 M; nothing else changes.
- Lane A (kit): `estimateGasLimit`/`gasWithMargin` are exported by `@am/enclave-kit`; the gateway
  (`enclave/gateway`, another agent) can use them for any viem write it sends.
- The rehearsal can be run again after any change: `ops/rehearsal/local-node.sh start`, then
  `node ops/rehearsal/src/run.ts all`, then `stop`.

## Review (4/12, after the reviewer's pass)

`main` moved during the fixes (PR 48, loose ends): merged after the fix commit, no conflict, no lockfile
change; root typecheck and tests green again (2 032 passed), and the rehearsal run again on a fresh network
after the merge (57 steps ok, 07:53 to 07:58), network stopped, 29 other containers untouched.

### Applied (one commit)

1. **major, `ops/src/env.ts`: the local mode let testnet-only scripts through.** Split the guard:
   `assertTestnet` now refuses `HEDERA_LOCAL_REHEARSAL=1` outright ("this script has no local mode"), and the
   new `assertNetwork` (testnet, or the local file in local mode) is used only by `create-topics` and
   `publish-skill`. `associate-usdc` (which signs with `testnetClient`) is refused before any read or send;
   test in `ops/test/localRehearsal.test.ts`.
2. **major, `ops/src/cli/createTopics.ts`: no chain id check in local mode.** New
   `assertLocalNetworkLive` (`ops/src/localLive.ts`): the relay must answer `eth_chainId` 298 and the mirror
   node must list the local node `0.0.3`, before any key signs. Wired in `create-topics` and in
   `publish-skill` (local mode, unless `--offline`, which never sends). Tests: 296, 295, no answer and a
   mirror node without `0.0.3` each refuse before any topic is created; `publish-skill` refuses a 296 relay
   before any write. The header of `localRehearsal.ts` and `docs/rehearsal.md` § 3 now say what the code does.
   - A first version also compared the payer's balance on the consensus node (gRPC, free query) with the
     mirror node, to catch a port forward of 50211 alone. The real local network refused it at once: the
     `cryptoGetBalance` endpoint was removed from the consensus node and the SDK 2.91 rejects
     `AccountBalanceQuery` (B10 in the report). Dropped; the remaining gap is written in the report (§ 3).
3. **minor, `contracts/script/HederaTestnet.sol`: the forge guard trusted the setting alone on 298.**
   `isLocalRehearsal()` now also requires `HEDERA_JSON_RPC_URL` and `MIRROR_NODE_URL` of the environment to
   be local (`isLocalUrl`: no `@`, `127.0.0.1` / `localhost` / `[::1]` followed by `:` or `/`), so a forge
   script run without `deploy.sh` is held to the same rule. Tests in `RehearsalScripts.t.sol`
   (`test_local_isLocalUrl`, remote / userinfo / look-alike URLs refused on 298). The real run proved it:
   the harness ran `AllowImage.s.sol` with the setting but without the URLs and was refused; the harness
   now passes them. **`deploy.sh` guard test**: `ops/test/deployShGuard.test.ts` runs it as a real bash
   process with a fake `cast` and `forge` (allowed and refused cases, with and without the setting).
4. **minor, gas margin not tested where wired.** `startFakeRelay` (`@am/enclave-kit/testing`: a JSON-RPC
   relay on 127.0.0.1 answering `eth_estimateGas` 38 287 and recording raw transactions). Tests
   `enclave/kit/test/gasWiring.test.ts` (`setOperator`, `register`, `validationRequest`, `answerValidation`)
   and `enclave/deploy/test/gasWiring.test.ts` (`admitAttested`, `answerValidation`, `withdrawValidation`)
   decode each sent transaction and assert its gas is 100 000 (and 2x a high estimate). Checked by mutation:
   removing `gas:` from `setOperator` fails them (38 287 sent).
5. **minor, `ops/rehearsal/src/skill.ts` and `flows.ts`: steps that could not fail.** The split step now
   finds on the mirror node the ONE successful transaction that credits creator, operator and platform their
   exact parts (`splitAmounts` of the skill base on the manifest's split) and debits the machine the total
   (`findSplitTransaction`, unit test in `ops/rehearsal/test/harness.test.ts`: separate transfers, a wrong
   amount, a failed transaction, another token or another payer all fail). The guard step is
   `ok: refusedUrls.length === 0`.
6. **minor, `ops/rehearsal/local-node.sh`: user containers with generic names escaped the check.** The
   "before" list is now every running container whose compose project label is not `hedera-local`
   (`running_others`); no name list any more.
7. Found while re-running: `runSetup` kept the last run's `out/hedera-local.json`, so on a fresh network
   `create-topics` kept topic ids of the old network (its check then failed, as it should). Setup now starts
   from no local file and no spend record. `report.ts` prints the last run only (`results.json` keeps all).

**Re-run on a fresh local network** (started and stopped by `local-node.sh`, 29 other containers running
before and after, no `hedera-*` network left): 57 steps, none failed, with the strict split check
(`0.0.1106-1796366832-555895108`: creator +8500, operator +1000, platform +500, machine -10000) and
`create-topics` printing "local network checked". Again after merging PR 48, on another fresh network:
57 ok (split `0.0.1052-1796367379-516659120`). `docs/rehearsal.md` § 4 has that last table.

**Tests after the fixes:** root `pnpm typecheck` green; root `pnpm test` green, 2 010 passed in one full run
before the merge of PR 48 and 2 032 after it (no flake either time): `@am/ops` 85 (12 files), `@am/enclave-kit` 63, `@am/enclave-deploy` 144,
`@am/fleet-host` 151. `forge test` (1.5.1): 222 passed. No local development key in any tracked or new file
(scanned against the 31 keys of the tool's copy and of `out/accounts.local.json`).

### Rejected

None.

### Still open

- The consensus node's gRPC port is checked to be on 127.0.0.1 but not proven to be the local node (a
  deliberate port forward of 50211 alone): no free query can show it any more (B10). Options for the team if
  wanted: TLS with the local address book's certificate hash, or a receipt query of a fresh relay
  transaction.
- The two root test flakes the reviewer saw (skill-base supervisor, cli stdio MCP) are in packages this
  branch does not touch.

## Blockers

None. The local network was stopped at the end.
