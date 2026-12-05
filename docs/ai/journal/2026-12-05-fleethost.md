# Journal: lane "fleethost" (5/12, 23:10 → 23:40): an online agent launched from a browser wallet

**Asked (JB, 5/12, 23:10, "as fast as possible, and right"):** let the Chat page's visitor launch an
online agent with a browser wallet (EIP-1193, MetaMask on Hedera testnet, chain `0x128`). Two parts of
today's launch cannot be done by a wallet: the launch's raw owner signature, and the orders topic
(HCS). Plus the first top-up's gas. Spec S6 § 1 and § 4, flow F7; contract
`docs/contracts/fleet-host-api.md`.

## What was built

1. **The host takes an EIP-191 launch** (`enclave/fleet-host/src/host/launchAuth.ts`, `fleetHost.ts`):
   `auth.scheme: "eip191"`, a 65-byte `personal_sign` of the same canonical bytes
   (`{ domain: "fleet-launch/v1", host, expiresAt, launch }`). Recovered with viem; taken only when it
   is the EVM address of the **current** ECDSA key the mirror node shows for `ownerAccount` (Hiero
   `PublicKey.toEvmAddress()`). Same host binding, 10-minute window, one-use rule, vault-owner check.
   The raw scheme (absent or `"hedera"`, 64 bytes) is unchanged.
2. **Relayed orders signed by the owner** (`enclave/fleet-host/src/host/orderAuth.ts`): on a topic
   the launch declares as relayed (`ordersSigned: true` in the signed body; always for an `eip191`
   launch), an order counts only with `ownerSig { v, nonce, expiresAt, signature }`, EIP-191 over
   `{ domain: "fleet-order/v1", ordersTopic, nonce, expiresAt, order }`, recovering to the vault's
   owner, consensus time ≤ `expiresAt` ≤ consensus + 1 h, nonce new for the agent. At launch, the
   first owner-signed order must be the `set-rules` with the vault's hash. Anything else is ignored and
   logged (`order-ignored`). Today's path (an owner-created topic) is byte for byte as before.
3. **The launch relay** in the demo runner (`services/demo-runner/src/launch.ts`, wiring
   `launchWire.ts`, mounted at `/launch/*`, i.e. `/demo-runner/launch/*` on the site):
   `GET /health` (host address from its attestation, its AI model from `/health`, caps),
   `POST /topic` (owner-signed request, 10 min, once; 3 per owner and 20 in all per hour; memo
   `sealcell orders <0.0.x>`, the demo account as submit key), `POST /order` (owner-signed orders on
   a topic it created; known in memory or, after a restart, by memo + submit key on the mirror node;
   30 per topic per hour), `POST /sealed` (sealed bytes passed as they are to `<host>/sealed/v1`,
   64 KB, 30 per client and 200 in all per hour, 150 s timeout). It can forge neither a launch nor an
   order and reads no strategy.
4. **`GAS.topUp` 1,000,000 → 1,500,000** (`executor.ts`): 944,478 used on `dca-5`'s first top-up left
   5.5 % of margin; 1.5 M leaves ≈ 59 %. Nothing in the code gives a tighter bound (the association's
   price follows the HBAR rate); Hedera charges the gas used, at least 80 % of the limit. Test pinned.
5. **`front/src/lib/launch.ts`**: the browser's launch as ordered, resumable steps (`STEPS`: host,
   rules, vault, associate, allowances, topic, set-rules, born, funded, active, registered), a pure
   JSON `LaunchState` given to `onProgress` after each step, `LaunchError { step, rejected }`.
   `planLaunch` (Smart DCA+ and the threshold order: the pure rules of `fleet_plan`, AI cap = day's
   decisions + 10 % rounded up to the cent, budgets = caps × days, 20 USDC AI limit),
   `rulesAtLaunch` (end from now, route floors = 50 % of the pools' quotes read by the wallet's
   `eth_call`), the vault's address from the `VaultCreated` log, ERC-20 `approve(vault EVM address,
   budget)` on each token's EVM address (HIP-218, B3), the agent's HBAR as a value transfer (weibars),
   the launch sealed in the browser to the HPKE key read on `EnclaveRegistry` (injected
   `readAdmission`, the AI chat's), the birth certificate checked with the sdk exactly as
   `fleet_launch` does (host, vault, rules hash, agent, owner), then `registerAgent`. `sendOrder` for a
   later pause/resume/stop.
6. **Docs:** `docs/contracts/fleet-host-api.md` (the `eip191` scheme, `ordersSigned`, "Relayed orders",
   "The launch relay"), `services/demo-runner/README.md` (section and settings).

## Files

- `enclave/fleet-host/src/host/launchAuth.ts`, `orderAuth.ts` (new), `fleetHost.ts`, `executor.ts`, `src/api.ts`
- `enclave/fleet-host/test/browserLaunch.test.ts` (new), `test/registerGas.test.ts`
- `services/demo-runner/src/launch.ts` (new), `launchWire.ts` (new), `app.ts`, `config.ts`, `main.ts`, `index.ts`, `package.json`, `README.md`
- `services/demo-runner/test/launch.test.ts` (new)
- `front/src/lib/launch.ts` (new), `front/test/launch.test.ts` (new)
- `docs/contracts/fleet-host-api.md`, `pnpm-lock.yaml`

## Tests (offline, all green)

- `enclave/fleet-host`: 24 files, **228 tests** (16 new in `browserLaunch.test.ts`: both schemes, wrong
  wallet, expired, too long, other host, replay, body changed after signing, ED25519, rotated key,
  foreign vault, the raw scheme still; relayed orders: unsigned set-rules refused at launch, junk
  skipped, signed pause/resume/stop applied, unsigned, foreign-signed, other-topic, expired,
  too-long and replayed ignored, raw launch with `ordersSigned`, the old path unchanged, the pinned
  bytes; 1 new gas test).
- `services/demo-runner`: 4 files, **59 tests** (16 new: routes, refusals, caps, restart lookup,
  mirror-node topic check, settings, mounting, pinned bytes).
- `front`: 21 files, **231 tests** (10 new: plan, rules, the whole launch against a fake wallet, a
  fake relay and a fake host that really opens the HPKE envelope and signs a real certificate;
  resume after a wallet refusal; host not admitted / other AI model → nothing signed; revert; a
  certificate for another vault; a later order; pinned bytes).
- Typecheck: the three packages and the root `pnpm typecheck` (exit 0).

## Libraries

Nothing new except `@hiero-ledger/sdk@2.91.0` added to `@am/demo-runner` (same version as the rest of
the workspace), for the relay's topics and `PublicKey.toEvmAddress()`. viem 2.58.8
(`recoverMessageAddress`), zod 4.6.7, hono 4.13.23, as already pinned.

## Decisions to check (team)

- **`ordersSigned` lives in the signed launch body** (not read from the topic's memo or submit key on
  the mirror node): the relay cannot drop it, and an `eip191` launch forces it. Simpler than a topic
  read in the host, same safety.
- **EIP-191 must match the account's current ECDSA key**, not only its alias: an alias stays forever,
  a key can rotate. An ECDSA account without an alias whose key is in MetaMask passes the signature,
  then the vault-owner check decides.
- **Order expiry is judged at consensus time**, not when the host reads it: a host that restarts or
  lags does not drop the owner's orders.
- **Sealed passthrough in the relay** (the browser seals to the admitted key), instead of the relay
  sealing: the relay never sees the strategy.
- **The browser plan covers Smart DCA+ and the threshold order**; the Sentinel (needs the owner's
  watched vaults) stays MCP-only for now. Default 7 days, 25 HBAR, 1 h turns, the host's model.
- **Gas:** explicit limits for `createVault` (6 M), `associateTokens` (2.5 M), `registerAgent` (0.6 M),
  as `fleet_launch`; the approvals and the HBAR transfer let the wallet estimate (a hollow-account
  creation is estimated by the relay; a fixed limit would be charged at 80 %).
- **Relay caps:** 3 topics per owner per hour, 20 in all; 30 orders per topic per hour; 30 sealed calls
  per client, 200 in all, per hour. Each topic costs the demo account ≈ 0.01 USD.

## What the lead must deploy and check live (I deployed nothing, signed nothing, sent nothing)

1. **Merge** `feat/browser-launch`.
2. **The fleet host's new image** (the host must know `scheme: "eip191"` and `ordersSigned`, or it
   refuses the browser's launch as an unknown field; and `GAS.topUp` 1.5 M):
   - **Decide the allowlist first:** with `ownerAllowlist` set (runbook § 7), every visitor's account
     is refused (`403`). For the browser launch, remove it from `fleet-host.json` (or add the accounts
     that will launch on camera). It is in the compose hash either way.
   - `docker buildx build --platform linux/amd64 -f enclave/fleet-host/deploy/fleet-host.Dockerfile -t <registry>/sealcell-fleet-host:<version> --push .`
   - then runbook § 7 as written: `compose.ts --role fleet-host`, `phala_ deploy --cvm-id <cvm id> … --wait`,
     `AllowImage` with `ROLE=fleet-host` and the printed values, `admit.ts … --dry-run`, then
     `admit.ts --machine <fleet host URL> --role fleet-host --vm-size tdx.small --route C --wait-identity`.
   - The agents live on the old host stop with it (in-memory keys): relaunch after.
3. **The demo runner** (where it runs today), with one more setting in its env:
   `DEMO_RUNNER_FLEET_HOST_URL=<fleet host https URL>` (optional caps:
   `DEMO_RUNNER_LAUNCH_TOPICS_PER_OWNER`, `_TOPICS_PER_HOUR`, `_ORDERS_PER_TOPIC`, `_SEALED_PER_CLIENT`,
   `_SEALED_PER_HOUR`), `pnpm install`, restart. Its start-up line names what is missing.
4. **Check live, in order (read only first):**
   - `curl -s https://<site>/demo-runner/launch/health` → `configured: {topics: true, host: true}`,
     `host.address` = the admitted fleet host, `host.aiModel` = the gateway's model.
   - `curl -s <fleet host URL>/health` → `ok: true`; `isAdmitted(<host>, "fleet-host")` true.
   - Then one launch from MetaMask on a testnet ECDSA account with SaucerSwap test USDC, Circle USDC
     and ≥ 40 HBAR, once the Chat's tool is wired to `runLaunch`: 6 wallet transactions, 3 signatures;
     on HashScan the topic `sealcell orders <0.0.x>` with a `set-rules` carrying `ownerSig`; the agent's
     journal `born`; `registerAgent` success. Then a `pause` via `sendOrder` → the journal's `order-ack`.
   - The first top-up: its gas used under 1,500,000 on HashScan.

## Requests to the lead

- **Wire the Chat's launch tool** (`front/src/ai/**`, another lane): `planLaunch` → show the plan →
  `ownerOf` → `newLaunch` → `runLaunch(state, { wallet, fetch, readAdmission: readAdmission from
  "@/ai/sealed", registry: REGISTRY_ADDRESS, factory: deployments.contracts.AgentVaultFactory.address },
  onProgress)`, keeping the state in `localStorage` per owner to resume. `STEP_LABELS` has the
  visitor's words for each step.
- The site's proxy already sends `/demo-runner/*` to the runner; `/demo-runner/launch/sealed` needs a
  read timeout of at least 150 s (the host may wait for the vault, `set-rules` and the funding).
- The site's CSP needs nothing new (mirror node and Hashio/thirdweb are already allowed for the chat).
- The panel and `/api/fleet` list agents from `agents.json` or the indexer: an agent launched from
  the browser is known to the indexer only (no `agents.json`); check the panel's Market page shows it.

## Blockers

None in code. Live: the host's allowlist (above), and a new admission of the fleet host image.
