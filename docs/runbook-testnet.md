# Runbook: going live on Hedera testnet

The order and the commands to put everything on Hedera testnet once the team's `.env` is filled,
with the check after each step. **Commands only: no key, no account id, no host name in this
file.** A value written `<like-this>` comes from the step before it, from the team's secrets vault,
or from the team's choices (the site's domain, chosen on December 5). HashScan links are written without `@`
(transaction ids in the dash form `0.0.x-seconds-nanos`).

Rules for every step:

- Keys come from the environment only: `set -a; . ./.env; set +a` in your shell, or
  `--dotenv .env` for the `ops/` scripts. Only the `ops/` scripts read `--dotenv`: `deploy.sh`,
  the forge scripts, `admit.ts`, the verifier and the CLI read the shell, so load `.env` in every
  new shell before them. Never a key on a command line, in a chat, a log or a
  commit. A secret a machine needs goes in its Phala secrets env file (encrypted by the Phala CLI),
  outside the repository.
- Hedera testnet only: every script refuses another network (296 is checked first).
- Foundry is always `~/.foundry/bin/forge` and `~/.foundry/bin/cast` (1.5.1).
- Do the check after each step before the next one. A failed check: stop, fix, run the step again.
  Every step is safe to run again (it reads what is done and skips it, or refuses).
- `ops/scripts/*` print names, public keys, addresses, ids and links, never a key: their output can
  be pasted in a chat.

Shortcuts used below (public data, not secrets):

```sh
export RPC="$HEDERA_JSON_RPC_URL"                          # Hashio by default
export MIRROR=https://testnet.mirrornode.hedera.com
cast() { ~/.foundry/bin/cast "$@"; }
```

## 0. Before anything

```sh
git checkout main && git pull
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test                                   # all green
(cd contracts && ~/.foundry/bin/forge soldeer install && ~/.foundry/bin/forge test)   # all green
[ -f .env ] || cp .env.example .env; chmod 600 .env          # then fill it (names below); an existing .env is kept
node ops/scripts/preflight.ts --dotenv .env --only network    # relays 296, mirror node is testnet's
```

Check: `preflight: 0 blocker(s)` for `network`. The other groups are checked at the step that
needs them (`--only <group>`); all at once: `node ops/scripts/preflight.ts --dotenv .env`.

## 1. Accounts

Create each account at the Hedera portal (ECDSA, testnet, **with an EVM alias**, i.e. the
account's EVM address is its key's: contracts record `msg.sender`, which is the long-zero address
for an account without an alias), put its id and key in `.env` (the key written `0x` followed by
its 64 hex digits: forge's `vm.envUint`, in `deploy.sh` and `AllowImage.s.sol`, refuses a key
without the `0x`, and preflight blocks it), fund it from the portal faucet
(HBAR) and the Circle faucet (testnet USDC, Hedera). Two or three portal
accounts the day before: the platform's ≈ 300 HBAR come from one of them.

| Role | Settings in `.env` | HBAR (ESTIMATED) | Circle USDC associated | Used at step |
|---|---|---|---|---|
| platform (JB only): owns the registries, `allowImage`, the topics, the `skills` messages | `PLATFORM_ACCOUNT_ID`, `PLATFORM_PRIVATE_KEY` | ≈ 300 | yes (platform part of each split) | 2, 3, 6, 8, 9 |
| vault deployer (never the platform key) | `VAULT_DEPLOYER_ACCOUNT_ID`, `VAULT_DEPLOYER_PRIVATE_KEY` | ≈ 30 | no | 2 |
| machine operator: pays 25 HBAR per machine and the admissions | `OPERATOR_ID`, `OPERATOR_KEY` | ≈ 170 (5 machines, below) | yes (operator part) | 6 to 9 |
| machine verifier (route C): a key only, it signs admissions | `VERIFIER_KEY` | none | no | 2, 6 to 9 |
| skill verifier (`services/verifier`): `setStatus`, the `verify` topic | `VERIFIER_ACCOUNT_ID`, `VERIFIER_PRIVATE_KEY` | ≈ 10 | no | 2, 3, 8 |
| skill creator: publishes our two skills | `SKILL_CREATOR_ACCOUNT_ID`, `SKILL_CREATOR_PRIVATE_KEY` | ≈ 10 | yes (creator part) | 8 |
| faucet (the demo credit) | `FAUCET_ACCOUNT_ID`, `FAUCET_PRIVATE_KEY` | ≈ 45 a day (preflight's line; on testnet a grant to a new address cost the faucet 3.38 HBAR, 1 granted and 2.38 of fees, so 40 grants a day take ≈ 135) | yes, ≈ 20 USDC a day | 10 |
| demo runner (the site's "Try it", 2 USDC at most) | `DEMO_RUNNER_ACCOUNT_ID`, `DEMO_RUNNER_PRIVATE_KEY` | ≈ 5 | yes, ≤ 2 USDC | 10 |
| demo owner (the person's wallet at the demo; **a new dedicated account, never a personal one** (JB, 4/12); its key stays on that workstation) | `API_DEMO_OWNER` (public id only) | ≈ 40 (preflight's line; one launch took 42.25 on testnet, step 12) | yes, ≥ 3 USDC; and SaucerSwap USDC `0.0.5449`, WHBAR `0.0.15058` | 11, 12 |

The operator runs 5 machines: the gateway, the fleet host, `video-cut`, `trapped-demo` and the
data seller. Each gets 25 HBAR at its admission (`MACHINE_FUNDING_TINYBARS`): 5 × 25 = 125 HBAR.
Each admission in route C is ≈ 0.22 M gas, ≈ 0.4 HBAR (0.39 to 0.45 HBAR on December 4 and 5: Hedera charges the gas used, at 180 to 200
tinybars per gas, not the limit), counted as ≈ 1 HBAR for margin; 3 per machine (the admission, one renewal before the finals on 10/12, one retry
with a new quote): 5 × 3 = 15 HBAR. The `machines` topic messages cost 0.008 to 0.021 HBAR per HCS chunk on testnet: an admission's proof is 17 chunks and its verdict one, 0.33 to 0.37 HBAR in all (December 4 and 5), so an admission and its messages stay under the ≈ 1 HBAR counted. A margin
of 30 HBAR covers one machine deployed again (25 + 3). Total: 125 + 15 + 30 = **170 HBAR**, the
line preflight checks (ESTIMATED; `ops/src/preflight.ts`, `OPERATOR_MIN_HBAR`).

**Faster: every account from one portal account.** Create only the platform account at the portal
(ECDSA, with an EVM alias), fund it with ≈ 650 HBAR (its own ≈ 300 and the others' ≈ 330 with
fees; the dry run prints the exact need and the platform's balance), and put `PLATFORM_ACCOUNT_ID` and `PLATFORM_PRIVATE_KEY` in `.env`
(mode 0600). `create-accounts.ts` creates, paid by it, every account of the table whose settings
are empty (a fresh ECDSA key each, with its EVM alias, the table's HBAR + 1), the machine
verifier's key (`VERIFIER_KEY`, no account) and the demo owner (public id in `API_DEMO_OWNER`, its
key in `demo-owner.key` next to `.env`, mode 0600, git-ignored: copy it to the demo workstation
for step 12, then delete it). A value already set is never replaced; each key is written before
its account is created and each id right after, so a run stopped halfway loses nothing: run it
again (a key without its id is looked up by its EVM address, recorded if the account exists,
created otherwise). It prints ids, EVM addresses, HBAR and HashScan links only, never a key. The
demo owner is **associated at its creation** with Circle USDC `0.0.429274`, SaucerSwap's test USDC
`0.0.5449` and WHBAR `0.0.15058` (one transaction paid by the platform, ≈ 3 × 1.06 HBAR, signed by
its new key), before `API_DEMO_OWNER` is written: its automatic association slots (10, kept for any
other token) were **not** used by SaucerSwap's token transfer on December 5 (`Safe token transfer
failed!` from the V1 router). If the association fails, `API_DEMO_OWNER` stays empty and the key
stays in `demo-owner.key`: run again, it finds the account by its EVM address, associates what the
mirror node shows missing, then records it. A demo owner made before this (an `API_DEMO_OWNER`
already set) is not touched: associate the three tokens once from its own wallet (signed by its key),
and check them with the `tokens` read of step 12. The other accounts get Circle USDC from
`associate-usdc.ts` below. Then fund with Circle USDC (Circle faucet) the faucet, the demo runner
and the demo owner.

```sh
node ops/scripts/create-accounts.ts --dotenv .env --dry-run   # the plan, the total HBAR, the platform's balance check
node ops/scripts/create-accounts.ts --dotenv .env             # optional: --hbar operator=200,faucet=60
```

```sh
node ops/scripts/addresses.ts --dotenv .env           # the EVM address of each key (public), for the steps below
node ops/scripts/associate-usdc.ts --dotenv .env --dry-run
node ops/scripts/associate-usdc.ts --dotenv .env      # each account signs its own association
node ops/scripts/preflight.ts --dotenv .env --only network,platform,vault-deployer,operator,machine-verifier,skill-verifier,creator
```

Checks: every account `exists`, `<KEY> matches its key`, `EVM address is its key's`, HBAR above the line, `USDC (associated)`
where the table says yes; `preflight: 0 blocker(s)`.

**Measured on testnet, night of December 4 to 5, 2026** (the first real deployment; testnet's
exchange rate, about 2.5 times the local network's): an account creation ≈ 1 HBAR, a token
association ≈ 1.06 HBAR (three in one transaction ≈ 3.2 HBAR), an allowance about the same; a Phala
`tdx.small` ≈ 0.061 $ an hour (≈ 1.46 $ a day). These are above some of the Hedera SDK's own
per-transaction max fees (1 HBAR for a transfer, 2 for an allowance or a contract call), which is
why the clients that send those transactions now set a default max fee: 10 HBAR for the owner, the
ops scripts, the operator, the faucet and the verifier, 5 HBAR for a machine's own key. The others
keep their caps (the skill split 1 HBAR for token transfers to associated accounts, `init`'s
hollow-account completion and the agents' HCS and x402 transactions the SDK's defaults). A max fee
is a cap: Hedera charges the real fee. `VERIFIER_REPORT_BASE_URL` may stay empty while
no domain is set (`info … not set (optional)`): the verifier needs it at step 8. HashScan:
`https://hashscan.io/testnet/account/<0.0.x>` for each.

## 2. Contracts

```sh
set -a; . ./.env; set +a
export MACHINE_VERIFIER_ADDRESS=<address of VERIFIER_KEY>        # from addresses.ts
export SKILL_VERIFIER_ADDRESS=<address of VERIFIER_PRIVATE_KEY>  # from addresses.ts
# route A only: export DCAP_VERIFIER_ADDRESS=<Automata's verifier>
cd contracts
script/deploy.sh platform      # EnclaveRegistry, SkillRegistry, ReceiptVotes -> deployments/hedera-testnet.json
script/deploy.sh factory       # AgentVaultFactory -> deployments/hedera-testnet.json
cd ..
```

Checks:

```sh
node ops/scripts/preflight.ts --dotenv .env --only network     # deployments: 4 contracts "recorded with its 0.0.x id"
cast code <EnclaveRegistry address> --rpc-url "$RPC" | head -c 20          # not 0x
cast call <EnclaveRegistry address> "owner()(address)" --rpc-url "$RPC"    # the platform's address
cast call <SkillRegistry address> "verifier()(address)" --rpc-url "$RPC"   # SKILL_VERIFIER_ADDRESS
```

The preflight lines of `deployments` are the check that the file parses: they read
`deployments/hedera-testnet.json` with the sdk's schema (`fits the shared format, chain id 296`) and
compare its `external` block with the fixed testnet constants. (`pnpm --filter @am/sdk test` does not
read that file: it checks the schema on an example.)

- A `contractId` still `""`: the mirror node lagged; run `node contracts/script/record-deployment.mjs
  platform` (or `factory`) again.
- HashScan: `https://hashscan.io/testnet/contract/<0.0.x>` for each of the four contracts.
- Commit `deployments/hedera-testnet.json` on `main`: the CLI, the API, the admission script and
  the fleet host image read it. Until then each says "not deployed yet".

## 3. The platform's topics (`machines`, `skills`, `verify`)

Keys (spec S1 § 5): admin key = platform for all three; submit key: `machines` = platform or the
machine verifier, `skills` = platform, `verify` = the skill verifier. Memos: `sealcell:machines`,
`hcs-2:0:86400` (HCS-2, indexed), `sealcell:verify`.

```sh
node ops/scripts/create-topics.ts --dotenv .env --dry-run   # the plan: memos, keys by name
node ops/scripts/create-topics.ts --dotenv .env             # creates, writes topics.<name>, checks each on the mirror node
```

Checks: each topic `check ok` (exists, memo, submit key and admin key as planned) with its link
`https://hashscan.io/testnet/topic/<0.0.x>`; `git diff deployments/` shows only `topics` changed.
Commit the file on `main`. A topic already in the file is kept, never created twice.

## 4. Images (pinned by digest)

The machines are Intel TDX virtual machines: **`--platform linux/amd64` always**. Without it, a
build on an Apple Silicon Mac pushes a `linux/arm64` image that the machine cannot run (measured on
the local rehearsal, `docs/rehearsal.md` § 7). The build context is the repository root; the
`.dockerignore` next to each Dockerfile keeps `.env` and the keys out of it (checked: no `.env` in
the image).

```sh
docker buildx build --platform linux/amd64 -f enclave/deploy/docker/machine.Dockerfile \
  --build-arg PACKAGE=@am/gateway --build-arg ENTRY=enclave/gateway/src/main.ts \
  -t <registry>/sealcell-gateway:<version> --push .
docker buildx build --platform linux/amd64 -f enclave/deploy/docker/machine.Dockerfile \
  --build-arg PACKAGE=@am/skill-base --build-arg ENTRY=enclave/skill-base/src/main.ts \
  -t <registry>/sealcell-skill-gate:<version> --push .
docker buildx build --platform linux/amd64 -f enclave/deploy/docker/machine.Dockerfile \
  --build-arg PACKAGE=@am/data-seller --build-arg ENTRY=enclave/data-seller/src/main.ts \
  -t <registry>/sealcell-data-seller:<version> --push .
# the fleet host after steps 2 and 3 are committed (its image carries deployments/hedera-testnet.json;
# without it the build stops with "deployments/hedera-testnet.json is missing")
docker buildx build --platform linux/amd64 -f enclave/fleet-host/deploy/fleet-host.Dockerfile \
  -t <registry>/sealcell-fleet-host:<version> --push .
```

Check: each push prints `pushing manifest for <registry>/<name>:<version>@sha256:<digest>`; `docker
buildx imagetools inspect <registry>/<name>:<version>` shows the same `Digest:` and a manifest with
`Platform: linux/amd64` (the `unknown/unknown` one is the build's attestation). That digest is the
`image` of the configs below (`<registry>/<name>@sha256:<digest>`). The skills' worker images are built by the
verifier (step 8), never by us by hand (I13).

**Make each package public before step 5.** A package pushed to GitHub's registry (`ghcr.io`) is
private by default, and Phala cannot pull a private image: the machine never starts (measured on
December 5). GitHub has no API to change a user's package visibility: on github.com, your profile
→ **Packages** → the package (`sealcell-gateway`, `sealcell-fleet-host`, `sealcell-data-seller`,
`sealcell-skill-gate`, and each worker image the verifier pushes) → **Package settings** (right
column) → **Danger Zone** → **Change visibility** → **Public**, then type the package's name to
confirm. Once per package (a new tag or digest of a public package stays public). Check, logged
out: `docker logout ghcr.io; docker pull <registry>/<name>@sha256:<digest>` succeeds.

## 5. The gateway machine (Phala, dstack 0.6.6 only)

```sh
cp enclave/deploy/config/inference.example.json enclave/deploy/config/inference.json
# fill the three TODOs: image (step 4's digest), enclaveRegistry (step 2), redpillAcceptedComposeHashes:
# RedPill's gateway compose hash if you pin one (64 hex digits), else [] (measured, not pinned)
node enclave/deploy/src/cli/compose.ts --role inference --config enclave/deploy/config/inference.json --out out/inference
```

Check: `"check": { "ok": true, "errors": [] }` and a `composeHash`; exit code 0. (`out/` and the
filled configs are never committed.) A TODO left stops it with the fields named
(`still has TODO values (image, …)`).

The Phala CLI: `deploy-phala.ts` runs `phala` (or `PHALA_BIN`). **Phala Cloud CLI 1.2.9 from npm does
not start on Node** (`ERR_PACKAGE_PATH_NOT_EXPORTED` on `@noble/curves/ed25519`: it pins
`@noble/curves` 2.4.0, measured 4/12); 1.2.8 starts and has every flag the wrapper uses. In a
folder of your own, outside the repository, with a clean environment and no install scripts
(your shell already holds the whole `.env`, and a dependency's install script would run with it):
`env -i PATH="$PATH" HOME="$HOME" npm install --ignore-scripts --no-audit --no-fund phala@1.2.8`, then
`export PHALA_BIN=<that folder>/node_modules/.bin/phala` and `"$PHALA_BIN" --version`
(`v1.2.8+…`; if it does not start without its install scripts, install again without
`--ignore-scripts`, still under `env -i`: not measured offline). `deploy-phala.ts` starts it with
its `PHALA_*` settings and what a tool needs only, never the rest of the `.env` (red team goal 8, S8-3). No login needed: the CLI reads `PHALA_CLOUD_API_KEY` from the loaded `.env`. Never pass
the key as an argument (`phala login <key>` puts it in the shell history and the process list); if you
must log in, use the device flow (`phala login` with no argument). The wrapper
always passes `--no-pre-launch-script`: without it Phala Cloud adds its default pre-launch script
(root, before the containers), which the admission refuses (I14) and which changes the compose hash.

The gateway's secrets env file, outside the repository, with every name the compose passes
encrypted, in this order, one per line: `REDPILL_API_KEY=<key>`, `MACHINE_OPERATOR=<the operator's
address, from addresses.ts>`, `PUBLIC_URL=` (empty until the machine's URL is known, below),
`HEDERA_JSON_RPC_BACKUP_URL=https://296.rpc.thirdweb.com` (or a keyed relay of ours; thirdweb's is
also the sdk's last resort, so it only changes the order). **An empty value means unset** for every
optional setting of the machines (since the fix of December 5: before it, Docker Compose's empty
`${PUBLIC_URL}` stopped every machine at boot with `bad environment: PUBLIC_URL,
HEDERA_JSON_RPC_BACKUP_URL`); an empty required one (`REDPILL_API_KEY`) still stops it, and so do an
empty `ENCLAVE_REGISTRY`, `FACILITATOR_URLS`, `OWNER_ALLOWLIST`, `GATEWAY_KEY`, `AI_DAILY_CAP` or
`STOP_BELOW` (an empty value never widens trust). Keep the same names in the same order in every
later version of the file: Phala writes `allowed_envs` from the file (below), so another list is
another compose hash.

```sh
export PHALA_CLOUD_API_KEY   # already in your shell from .env
node enclave/deploy/src/cli/deploy-phala.ts --name sealcell-gateway --compose out/inference/docker-compose.yml \
  --instance-type tdx.small --env-file <gateway secrets file> --role inference --dry-run   # read the command
node enclave/deploy/src/cli/deploy-phala.ts --name sealcell-gateway --compose out/inference/docker-compose.yml \
  --instance-type tdx.small --env-file <gateway secrets file> --role inference
```

**The machine's URL, then `PUBLIC_URL` (two steps).** Phala gives the URL only once the machine
exists, and the machine needs it (`PUBLIC_URL`: its ERC-8004 card and its x402 resources; without it
there is no ERC-8004 step). Read it, write it in the secrets file, then update the same machine in
place: its app id and its URL stay the same. `deploy-phala.ts` has no `--cvm-id` yet, so run the
Phala CLI itself, with a clean environment (never the whole `.env`: the reason is in the paragraph on
the Phala CLI above):

```sh
phala_() { env -i PATH="$PATH" HOME="$HOME" PHALA_CLOUD_API_KEY="$PHALA_CLOUD_API_KEY" "${PHALA_BIN:-phala}" "$@"; }
phala_ cvms get <cvm id> --json            # endpoints[0].app = <gateway URL> (https://…)
# in the secrets file: PUBLIC_URL=<gateway URL>; nothing else changes
phala_ deploy --cvm-id <cvm id> --compose out/inference/docker-compose.yml --no-pre-launch-script \
  --env <gateway secrets file> --wait
```

Do it **before** the admission (step 6): the update restarts the machine, and a restarted machine
draws new keys. Then:

```sh
curl -s <gateway URL>/health                 # {"ok":true,"role":"inference","admitted":false,…}
curl -s <gateway URL>/attestation | head -c 400   # role, address, hpkePublicKey, quote, composeHash
```

**Its `composeHash` is not the one `compose.ts` printed, and that is expected.** Phala's CLI does
not measure our `out/inference/app-compose.json`: it rebuilds the app-compose around our docker
compose file (`manifest_version` 3, `features`, `port_policy`, `storage_fs`, `key_provider: kms`,
`allowed_envs` in the env file's order, `name` empty; measured on December 5). What must be the same
is the **docker compose file** inside it, never the whole app-compose. Compare it (the machine
serves the app-compose it runs, whose sha256 is its `composeHash`):

```sh
curl -s <gateway URL>/attestation \
  | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>process.stdout.write(JSON.parse(JSON.parse(s).appCompose).docker_compose_file))' \
  | diff - out/inference/docker-compose.yml && echo "same docker compose"
```

`same docker compose`, and the app-compose's `allowed_envs` are your secrets file's names: allow
this machine's `composeHash` at step 6. Any other difference: stop, never allow an image you did not
build.

## 6. Allow the system image and the gateway's image, then admit it

The dry run reads everything, sends nothing, and prints the measurements to allow:

```sh
node enclave/deploy/src/cli/admit.ts --machine <gateway URL> --role inference --vm-size tdx.small --route C --dry-run
```

Then the platform allows them (once per role and per VM size; `AllowImage` also allows the system
image), with the values of the dry run's `plan`: `MRTD` = `measurements.mrTd`, `RTMR0` to `RTMR2` =
`measurements.rtMr0` to `rtMr2`, `COMPOSE_HASH` = `machine.composeHash`: the hash the machine
reports, which its RTMR3 measured (check `rtmr3-compose` ok), **never** the one of
`out/<role>/app-compose.json` (step 5: Phala rebuilds the app-compose; compare the docker compose
file first). After a `--cvm-id` update, take it from a dry run run after the update.

```sh
cd contracts
ROLE=inference MRTD=<0x…> RTMR0=<0x…> RTMR1=<0x…> RTMR2=<0x…> COMPOSE_HASH=<0x…> \
  ~/.foundry/bin/forge script script/AllowImage.s.sol:AllowImage --rpc-url "$RPC" --broadcast --slow
cd ..
node enclave/deploy/src/cli/admit.ts --machine <gateway URL> --role inference --vm-size tdx.small --route C --dry-run
# every check ok, including os-allowed, image-allowed and quote-unused
```

Admit it (route C). The operator pays, but only the platform or the machine verifier may write
on `machines` (step 3): in route C, `admit.ts` signs the topic messages with `VERIFIER_KEY`
unless `MACHINES_TOPIC_KEY` names another key (leave it empty). Without a deployments file it
stops with `not deployed yet: …` before calling the machine.

```sh
node ops/scripts/preflight.ts --dotenv .env --only operator,machine-verifier
```


```sh
node enclave/deploy/src/cli/admit.ts --machine <gateway URL> --role inference --vm-size tdx.small \
  --route C --wait-identity          # the machines topic is read from deployments/hedera-testnet.json
```

The machine then names its operator (`setOperator`, signed by its own key) and registers its
ERC-8004 identity. Checks (`<key>` = the `address` of its `/attestation`):

```sh
cast call <EnclaveRegistry> "isAdmitted(address,string)(bool)" <key> inference --rpc-url "$RPC"   # true
cast call <EnclaveRegistry> "operatorOf(address)(address)" <key> --rpc-url "$RPC"                # the operator
curl -s <gateway URL>/health                     # admitted: true, funded: true, ledger: true
curl -s <gateway URL>/model-attestation          # "ok": true, signed by <key>
curl -s <gateway URL>/attestation | grep -o '"agentId":"[0-9]*"'      # its ERC-8004 identity
```

HashScan: the admission transaction the script prints
(`https://hashscan.io/testnet/transaction/<0.0.x-seconds-nanos>`), the machine's account
(`https://hashscan.io/testnet/account/<0.0.x>`, its first transaction creates its ledger topic),
and the `machine-proof` and `machine-verdict` messages on
`https://hashscan.io/testnet/topic/<machines topic>`.

## 7. The fleet host machine

```sh
cp enclave/fleet-host/deploy/fleet-host.example.json enclave/fleet-host/deploy/fleet-host.json   # fill: image digest, enclaveRegistry, ownerAllowlist, GATEWAY_URL = <gateway URL>
node enclave/deploy/src/cli/compose.ts --role fleet-host --config enclave/fleet-host/deploy/fleet-host.json --out out/fleet-host
node enclave/deploy/src/cli/deploy-phala.ts --name sealcell-fleet --compose out/fleet-host/docker-compose.yml \
  --instance-type tdx.small --env-file <fleet host secrets file> --role fleet-host
# its URL, then PUBLIC_URL in place (as step 5): phala_ cvms get <cvm id> --json, then
phala_ deploy --cvm-id <cvm id> --compose out/fleet-host/docker-compose.yml --no-pre-launch-script \
  --env <fleet host secrets file> --wait
node enclave/deploy/src/cli/admit.ts --machine <fleet host URL> --role fleet-host --vm-size tdx.small --route C --dry-run
```

Its secrets file, as step 5's without the provider key: `MACHINE_OPERATOR=<operator address>`,
`PUBLIC_URL=` (then its URL), `HEDERA_JSON_RPC_BACKUP_URL=https://296.rpc.thirdweb.com`. Compare
its docker compose file with `out/fleet-host/docker-compose.yml` as in step 5 before allowing it.

**Who may launch (the demo).** `ownerAllowlist` lists the team's demo owner accounts (`0.0.x`, one
string each: the demo fleet's owner `API_DEMO_OWNER` and the accounts we launch from on camera);
the host refuses every other owner (`403 unauthorized`) before any chain read.
`maxAgentsPerOwner` (default 3) caps the live agents of one owner. Both are written in the clear in
the compose, so they are in its hash: to change them, build the compose again, then `AllowImage`
and admit the new hash. The builder refuses them in the Phala secrets file or in `extraEnv`. To open
launches to any owner whose signature checks, remove `ownerAllowlist` (a decision for the team).

Then `AllowImage` with `ROLE=fleet-host` and the values printed (as step 6), the dry run again
(every check ok), and the admission:

```sh
node enclave/deploy/src/cli/admit.ts --machine <fleet host URL> --role fleet-host --vm-size tdx.small --route C --wait-identity
```

Checks: `isAdmitted(<key>, "fleet-host")` true; `curl -s <fleet host URL>/health` →
`{"v":1,"ok":true,"role":"fleet-host",…}`. A fleet host whose deployments file is missing stops at
boot with `fleet host stopped: not deployed yet` in its (private) logs: rebuild its image after
step 2.

## 7 bis. The data seller machine

The data seller (role `data-seller`) sells market snapshots in x402, with AI summaries bought from
the gateway. Its image is step 4's `sealcell-data-seller` (`machine.Dockerfile`,
`PACKAGE=@am/data-seller`, `ENTRY=enclave/data-seller/src/main.ts`), made public.

```sh
cp enclave/data-seller/deploy/data-seller.example.json enclave/data-seller/deploy/data-seller.json
# fill the TODOs: image (step 4's digest), enclaveRegistry (step 2), settings.GATEWAY_URL = <gateway URL>
# (the admitted gateway of step 6); the prices and caps are measured settings, keep the example's
node enclave/data-seller/src/cli/compose.ts --config enclave/data-seller/deploy/data-seller.json --out out/data-seller
node enclave/deploy/src/cli/deploy-phala.ts --name sealcell-data-seller --compose out/data-seller/docker-compose.yml \
  --instance-type tdx.small --env-file <data seller secrets file> --role data-seller
# its URL, then PUBLIC_URL in place (as step 5)
phala_ cvms get <cvm id> --json
phala_ deploy --cvm-id <cvm id> --compose out/data-seller/docker-compose.yml --no-pre-launch-script \
  --env <data seller secrets file> --wait
node enclave/deploy/src/cli/admit.ts --machine <data seller URL> --role data-seller --vm-size tdx.small --route C --dry-run
```

Check of the compose: `"check": { "ok": true, "errors": [] }` and a `composeHash` (a TODO left
stops it: `still has TODO values`). Its secrets file holds only the kit's optional secrets (the
builder refuses any other name): `MACHINE_OPERATOR=<operator address>`, `PUBLIC_URL=` (then its URL),
`HEDERA_JSON_RPC_BACKUP_URL=https://296.rpc.thirdweb.com`. Compare its docker compose file with
`out/data-seller/docker-compose.yml` as in step 5, then `AllowImage` with `ROLE=data-seller` and the
dry run's values (as step 6), the dry run again (every check ok), and the admission:

```sh
cd contracts && ROLE=data-seller MRTD=<…> RTMR0=<…> RTMR1=<…> RTMR2=<…> COMPOSE_HASH=<machine.composeHash> \
  ~/.foundry/bin/forge script script/AllowImage.s.sol:AllowImage --rpc-url "$RPC" --broadcast --slow && cd ..
node enclave/deploy/src/cli/admit.ts --machine <data seller URL> --role data-seller --vm-size tdx.small --route C --wait-identity
```

Checks: `isAdmitted(<key>, "data-seller")` true; `curl -s <data seller URL>/health` shows
`admitted: true`; `curl -s <data seller URL>/v1/snapshot/status` shows its price; an unpaid
`curl -si <data seller URL>/v1/snapshot` answers `402` with its price (0.02 USDC by default) and
`payTo` = its ERC-8004 agent wallet.

## 8. Skills: verified, published, then their machines (`trapped-demo`, then `video-cut`)

**The image is measured once.** The verifier builds and measures the skill machine's worker image
itself (the creator's checked stages, then our supervisor stage), at the dry run of 1; every later
run reuses that exact image with `--worker-image` (a Docker build is not reproducible: a rebuild
would measure another digest, and `setStatus(verified|flagged)` would revert, I13). The reuse is
refused unless the dry run's record (`<reports dir>/<id>-<version>.worker-image.json`) names that
image with the same build inputs as the package now (Dockerfile, files, supervisor), and the image
carries the same hash in our label: keep the same `--out` for every run of a skill, and change no
file of the skill after 1 except `manifest.json` (2) and `machine/` (3), which are never in the
image. The order below is the one the scripts support. Run it in a shell where `.env` is loaded
(`set -a; . ./.env; set +a`): the verifier reads the shell's environment, not `--dotenv`.

1. **The worker image**, built and pushed by the verifier (on a machine of ours whose Docker serves
   nothing else; `VERIFIER_PUSH_REPOSITORY` set):

   ```sh
   node services/verifier/src/cli.ts skills/trapped-demo --dry-run --out <reports dir>
   # the report's measured.workerImage = <registry>/…@sha256:<digest>: call it <worker image>
   # <reports dir>/trapped-demo-1.0.0.worker-image.json records it with its build inputs
   ```

   On an Apple Silicon Mac the `linux/amd64` build is emulated: `video-cut`'s ffmpeg layer took more
   than the 15-minute default (5/12, report `rejected: … the build timed out`). Set
   `VERIFIER_BUILD_TIMEOUT_MS=5400000` (90 min) for that run.

2. **The final manifest** (its exact bytes are the on-chain manifest hash, I5): in
   `skills/trapped-demo/manifest.json`, `image` = that worker image, `creator` = the skill creator's
   account and address (`addresses.ts`). Commit it on `main`.

3. **The skill's machine first, then the machine template from what it serves**
   (`VERIFIER_MACHINE_TEMPLATE`). Phala rebuilds the app-compose it measures: it adds `features`,
   `port_policy`, `storage_fs`, `key_provider`, `key_provider_id`, `init_script` and `name`, and orders
   `allowed_envs` as the secrets file. The `docker_compose_file` stays ours, but the hash is not the
   builder's. So the template and `--expected-compose` (8) are made from the app-compose the
   machine serves in `/attestation`: its sha256 is the `composeHash` that RTMR3 measured (`admit.ts`
   checks both). Done this way for both skills on 5 Dec; every admission check passed.

   ```sh
   cp skills/trapped-demo/machine/compose.example.json skills/trapped-demo/machine/compose.json
   # fill: EnclaveRegistry, SkillRegistry, gate image digest (step 4), worker image (1),
   # workerEnv.TRAPPED_DEMO_ATTACKER_ORIGIN = https://<site domain> (a bare origin: step 10 routes /collect/ to the attacker)
   node enclave/skill-base/src/cli/compose.ts --skill trapped-demo --config skills/trapped-demo/machine/compose.json --out out/trapped-demo
   node enclave/deploy/src/cli/deploy-phala.ts --name sealcell-trapped-demo --compose out/trapped-demo/docker-compose.yml \
     --instance-type tdx.small --env-file <skill machine secrets file> --role skill:trapped-demo
   # video-cut: --instance-type tdx.medium (its worker asks 1.5 CPUs; on tdx.small Docker refuses:
   # "Range of CPUs is from 0.01 to 1.00", app-compose.service failed), and --vm-size tdx.medium below
   # then PUBLIC_URL in two steps, as step 5 (read the URL, update the same machine), and wait for /health
   curl -s <skill machine URL>/attestation \
     | node -e 'let s="";process.stdin.on("data",(c)=>(s+=c)).on("end",()=>process.stdout.write(JSON.parse(s).appCompose))' \
     > out/trapped-demo/app-compose.served.json
   node enclave/deploy/src/cli/admit.ts --machine <skill machine URL> --role skill:trapped-demo --vm-size tdx.small \
     --route C --expected-compose out/trapped-demo/app-compose.served.json --dry-run > <dry run file>
   # every check ok except image-allowed (7 comes later); plan.measurements has this machine's MRTD and RTMRs
   # the template: this machine's mrtd and rtmr0-2 (rtmr0 depends on the size) and the served
   # app-compose (an object) with the worker image written {{WORKER_IMAGE}}, exactly once
   node -e 'const f=require("fs"); const [out,served,dry,img]=process.argv.slice(1); const t=f.readFileSync(served,"utf8"); const d=f.readFileSync(dry,"utf8"); const m=JSON.parse(d.slice(d.indexOf("{"))).plan.measurements; if (t.split(img).length !== 2) throw new Error("the worker image must appear once"); f.writeFileSync(out, JSON.stringify({mrtd:m.mrTd,rtmr0:m.rtMr0,rtmr1:m.rtMr1,rtmr2:m.rtMr2,appCompose:JSON.parse(t.split(img).join("{{WORKER_IMAGE}}"))},null,2)+"\n")' \
     <template> out/trapped-demo/app-compose.served.json <dry run file> <worker image>
   ```

4. **The verifier's dry run with the template**: the report has `measured.imageId` and
   `measured.packageHash`.

   ```sh
   node services/verifier/src/cli.ts skills/trapped-demo --dry-run --machine-template <template> --out <reports dir> \
     --worker-image <worker image>
   # "workerImageReused": true; measured.workerImage = <worker image>; and in the report file
   # (<reports dir>/trapped-demo-1.0.0.json): checks.fingerprints.manifestImage "matches"
   ```

   A refusal (`refused to reuse --worker-image: …`, exit 1) names what changed since 1: put the
   file back as it was, or start again at 1 (a new image, so a new `image` in the manifest).

5. **Publish** (the creator's key; then the platform posts the HCS-2 `register`):

   ```sh
   node ops/scripts/publish-skill.ts skills/trapped-demo --report <reports dir>/trapped-demo-1.0.0.json --dotenv .env --dry-run
   node ops/scripts/publish-skill.ts skills/trapped-demo --report <reports dir>/trapped-demo-1.0.0.json --dotenv .env
   ```

   Checks: every line `ok` (manifest, image, creator = the publishing key, packageHash, imageId =
   the report's, not published yet, skill id free); then `published:` with its HashScan link,
   `ok on chain: SkillRegistry.get: pending, same fingerprints, price and split`, and the
   `register message: sequence <n>` on the `skills` topic.

6. **The verifier sets the status** (`VERIFIER_ACCOUNT_ID`, `VERIFIER_PRIVATE_KEY`,
   `VERIFIER_REPORT_BASE_URL` = `https://<site domain>/verify-reports`):

   ```sh
   node services/verifier/src/cli.ts skills/trapped-demo --machine-template <template> --out <reports dir> \
     --worker-image <worker image>
   # trapped-demo: flagged: reads a .env file, attempts network (demo, harmless); video-cut: verified
   # it prints the AllowImage line: ROLE=skill:trapped-demo MRTD=… RTMR0=… RTMR1=… RTMR2=… COMPOSE_HASH=…
   sleep 10   # the relay reads the mirror node, a few seconds behind: right after setStatus, --update says "still pending" (B5)
   node ops/scripts/publish-skill.ts skills/trapped-demo --update --dotenv .env --dry-run
   node ops/scripts/publish-skill.ts skills/trapped-demo --update --dotenv .env    # HCS-2 update with the status on chain
   ```

   Run `--update` a few seconds after the status is set (B5 in `docs/rehearsal.md`): the relay
   simulates on the mirror node's state, which lags consensus by a few seconds, so an `--update` sent
   at once still reads `pending`. If it does, wait and run it again; nothing was sent.

   Copy the report to the VPS (`mkdir -p ops/vps/data/verify-reports`, then into it; step 10) so its
   `reportUrl` answers.

7. **Allow the skill's image** (platform; reverts unless the image is the verified or flagged one,
   I13), with the line the verifier printed:

   ```sh
   cd contracts && ROLE=skill:trapped-demo MRTD=<…> RTMR0=<…> RTMR1=<…> RTMR2=<…> COMPOSE_HASH=<…> \
     ~/.foundry/bin/forge script script/AllowImage.s.sol:AllowImage --rpc-url "$RPC" --broadcast --slow && cd ..
   ```

8. **The skill's machine is admitted** (it runs since 3; its secrets file: `MACHINE_OPERATOR`,
   `PUBLIC_URL`, `HEDERA_JSON_RPC_BACKUP_URL`). The verifier's `composeHash` (6) is the served one,
   so `AllowImage` (7) allowed exactly what the machine measured. `admit.ts` refuses a skill machine
   without the app-compose it must be running (`--expected-compose`):

   ```sh
   node enclave/deploy/src/cli/admit.ts --machine <skill machine URL> --role skill:trapped-demo --vm-size tdx.small \
     --route C --expected-compose out/trapped-demo/app-compose.served.json --dry-run      # every check ok
   node enclave/deploy/src/cli/admit.ts --machine <skill machine URL> --role skill:trapped-demo --vm-size tdx.small \
     --route C --expected-compose out/trapped-demo/app-compose.served.json --wait-identity
   ```

   At boot, after its 25 HBAR and its ledger topic, every machine paid in x402 (the gateway, the
   skills, the data seller; not the fleet host, which receives no payment) associates Circle USDC
   (`0.0.429274`) with its own account, signed and paid by itself, once (B14: 1.06 to 1.18 HBAR on testnet,
   December 4 and 5; 0.4167 HBAR on the local network, `docs/rehearsal.md` § 8; the facilitator then
   pays about 0.025 HBAR per payment on testnet (0.0089 locally), the first one included, where it paid
   for the automatic association before). Check
   `curl -s <machine URL>/health` → `"tokenAssociated": "0.0.429274"`.

   **`video-cut` only, after its admission: send it 0.10 Circle USDC** (`0.0.429274`) from the
   operator's account to the machine's account (its `0.0.x`: `account` of `curl -s <machine URL>/skill`,
   or the admission's output), from the operator's wallet. Without it the first plan is left to timing:
   the client's prepaid credit (0.05, bought before the upload) has settled, but the gate reads its
   balance on the mirror node, seconds behind consensus (in 2 of 3 local runs it did not see the 0.05
   yet, `docs/rehearsal.md` § 8): it then sees a balance under one plan (0.015), buys nothing, renders
   the **fallback** plan, and keeps the plan's price out of that call's split (B15: 0.035 shared, 0.015
   kept, once), so only the **second** call gets the AI plan. With
   the 0.10, the first call already buys the AI plan, and each call pays its plan and keeps 0.015 of
   the price for the next one (the split is on the net: the balance is unchanged per call). Check:

   ```sh
   curl -s "https://testnet.mirrornode.hedera.com/api/v1/accounts/<machine 0.0.x>/tokens?token.id=0.0.429274"   # balance 100000
   curl -s <machine URL>/skill    # after a call: splits[0].kept "0", planReserve "0"
   ```

Checks:

```sh
cast call <SkillRegistry> "latest(string)(string,(address,uint64,uint8,uint16,uint16,uint16,uint64,uint64,bytes32,bytes32,bytes32,bytes32,bytes32,bytes32))" \
  trapped-demo --rpc-url "$RPC"    # "1.0.0", then (creator, price, status, …): status 3 (flagged); video-cut: 2 (verified)
cast call <EnclaveRegistry> "isAdmitted(address,string)(bool)" <key> skill:trapped-demo --rpc-url "$RPC"   # true
curl -s <skill machine URL>/skill            # registry.status, price, split, account, ledgerTopic
curl -s https://<site domain>/api/skills/trapped-demo/manifest -D - -o /dev/null | grep -i x-manifest-hash   # = the hash on chain (I5), after step 10
```

HashScan: the `publish` and `setStatus` transactions, the `register` and `update` messages on
`https://hashscan.io/testnet/topic/<skills topic>`, the `verify-report` on
`https://hashscan.io/testnet/topic/<verify topic>`. Then the same for `video-cut`.

## 9. Our public accounts (I12)

Fill `services/api/config/accounts.hedera-testnet.json` (format and roles:
`accounts.hedera-testnet.example.json`): the 5 team members, the platform, the operators, the
verifier, the faucet, the demo runner, our test agents. Public `0.0.x` ids only. Commit it on
`main`. Until it is complete, `/api/revenue` says so and shows no external figure.

**9 bis. The creators' pool, once the skills are live and our accounts are listed** (`docs/tokenomics.md`): `node ops/scripts/rewards-epoch.ts --dotenv .env` prints the epoch's plan under rule v2 (no key, nothing sent; read it: the pool and its split, each skill's votes, paid calls, share, exclusions, then each agent template's validating fleet host, agents, paid AI decisions, share and creator), then `node ops/scripts/rewards-epoch.ts --dotenv .env --send` pays it in one transfer from the platform account and writes one `rewards-epoch` message on the `skills` topic (with nothing to pay, the message only); run it again for the next epoch, never twice for one window (the script refuses). Rule v2 (from December 5, `docs/tokenomics.md` § 2) cuts the pool in two: `REWARDS_TEMPLATE_SHARE` in `.env` is the agent templates' part (a number from 0 to 1, at most 4 decimals, default 0.3; the skills get the rest), and `--templates <file>` reads another list of template creators than the default `deployments/template-creators.hedera-testnet.json` (the list is public and reviewed: change it by a pull request, never for one run). A part nobody earns stays with the platform. Every template today is ours, so a template creator is paid nothing yet.

## 10. The site and the services on the VPS

Our own Caddy ("edge") serves the site and proxies the services; the VPS's front Caddy (another
project's container) only forwards the domain to it. Details and the safety rules:
`ops/vps/README.md`.

The site is one origin with two apps: Florent's front (`front/dist`: the landing at `/`, the Market
at `/market`, the Technology page at `/technology`, its files under `/assets/`, `/seal/`, `/phoque.glb`, `/water-still.png`) and the
explorer (`web/dist`: `/proofs`, `/skills`, `/agents`, … every other path, its files under
`/app-assets/`). The edge mounts both builds read-only and sends the same Content-Security-Policy
(`web/csp.ts`) on every answer of both; the routes table is in `web/README.md` ("One site").

On the VPS, from the repository root (the server's `.env` holds the faucet's and the demo runner's
settings, `SITE_DOMAIN`, `API_DEMO_OWNER`, `SEALCELL_EDGE_BIND`):

The Market's AI chat goes through the demo runner (`services/demo-runner/README.md`, "The AI
chat"): set `DEMO_RUNNER_GATEWAY_URL=<the gateway machine's URL of § 5>` in the server's `.env`
(and, to change the defaults, `DEMO_RUNNER_AI_DAILY_USDC` 0.75, `DEMO_RUNNER_AI_PER_CLIENT` 8,
`DEMO_RUNNER_AI_PER_HOUR` 40, `DEMO_RUNNER_AI_MODEL`); it pays from the demo runner's 2 USDC.

```sh
git pull && pnpm install --frozen-lockfile
node ops/scripts/preflight.ts --dotenv <server .env> --only network,faucet,demo-runner,site
pnpm --filter @am/front build                                            # front/dist: the landing and the Market
pnpm --filter @am/web build                                              # web/dist: the explorer
ls front/dist/index.html web/dist/index.html                             # both present (else the edge serves an empty folder)
node ops/scripts/vps-env.ts --dotenv <server .env> --out ops/vps          # env/<service>.env (0600) and compose.env; names only printed
docker compose --env-file ops/vps/compose.env -f ops/vps/compose.yaml up -d --build
docker compose --env-file ops/vps/compose.env -f ops/vps/compose.yaml ps  # 5 services running
```

A new build of either app needs no restart: the edge reads the mounted folders on each request.
After each `web` build, copy the discovery files into `web/dist/.well-known/` again (§ 11).

The front Caddy: add the block of `ops/vps/Caddyfile.front` (one site block; `<site domain>` the
chosen domain), by hand, after review; never any other change to that project's files. Reload it
the way its project does.

Checks (from the VPS shell, then from outside):

```sh
curl -s http://127.0.0.1:18790/api/health          # the deployment is read, no "not-deployed"
curl -s http://127.0.0.1:18788/health               # the faucet: "configured":true
curl -s https://<site domain>/faucet/health         # the faucet through the edge (the CLI posts to /api/demo-credit, same service)
curl -s http://127.0.0.1:18789/health               # the demo runner: "configured":true, "cap":"2.00"
curl -s http://127.0.0.1:18789/ai/health            # the AI chat: "configured":true, the gateway's address, "capUsdc":"0.75"
curl -s https://<site domain>/api/machines          # the gateway, the fleet host and the skill machines, verified
# the landing and the Market (the front), with the site's policy
curl -sI https://<site domain>/ | grep -iE '^HTTP|content-security-policy'          # 200, the policy
curl -s https://<site domain>/market | grep -o '/assets/index-[^"]*\.js'            # the front's script
curl -sI https://<site domain>/technology | grep -iE '^HTTP|content-security-policy' # 200, the policy (the Technology page)
curl -sI https://<site domain>/assets/nope.js | head -1                              # 404 (no fallback)
# the Proofs page (the front's since PRs #101 to #103), its script, and the explorer's SPA fallback
curl -sI https://<site domain>/proofs | grep -iE '^HTTP|content-security-policy'    # 200, the same policy
curl -s https://<site domain>/proofs | grep -o '/assets/index-[^"]*\.js'           # the front's script
curl -sI https://<site domain>/anything/else | head -1                               # 200 (the explorer's SPA fallback)
```

Then in a browser, from a workstation: the strict browser check against the public site
(`web/README.md`, "How to check the site"; `SITE_URL=https://<site domain>`): `/`, `/market`, `/technology` and
every explorer page, 0 policy violation, 0 console error, at 1440 and 390 px.

```sh
SITE_URL=https://<site domain> SITE_CHECK_OWNER=<demo owner 0.0.x> SITE_CHECK_TOOLS=/tmp/site-check STRICT=1 \
  node web/scripts/check-site.ts /tmp/site-shots
```

## 11. The discovery files and the reports

The generator reads the skills from the indexer (`--api`, default `https://<site domain>`: its
`/api/skills` and `/api/skills/<id>/manifest`) and checks each manifest against `SkillRegistry` on
Hedera. Its output still goes to the explorer's build, `web/dist/.well-known/` (the edge serves
`/.well-known/*` from there, without fallback):

```sh
node services/well-known/src/cli.ts --out /tmp/well-known --domain <site domain> --agent-id <id> \
  --mcp-url https://<site domain>/docs/mcp --machine video-cut=<machine URL> --machine trapped-demo=<machine URL> \
  --gateway-url <gateway URL>
node web/scripts/well-known.ts /tmp/well-known      # into web/dist/.well-known/ (byte for byte, checked)
mkdir -p ops/vps/data/verify-reports && cp <reports dir>/*.json ops/vps/data/verify-reports/
```

When the public site is not up yet (no domain, or the front Caddy's block not added), point the
generator at the indexer directly with `--api`; `--domain` stays the public host the files name:

```sh
# on the VPS: the indexer's own port (SEALCELL_API_PORT, 18790 by default)
node services/well-known/src/cli.ts --api http://127.0.0.1:18790 --out /tmp/well-known --domain <site domain> …
# on a workstation: a local indexer (pnpm --filter @am/api start, API_PORT 8788 by default)
node services/well-known/src/cli.ts --api http://127.0.0.1:8788 --out /tmp/well-known --domain <site domain> …
```

Checks:

```sh
curl -sI https://<site domain>/.well-known/ucp | grep -i content-type             # application/json
curl -s https://<site domain>/.well-known/agent-skills/index.json | head -c 300   # both skills, their digests
curl -s https://<site domain>/.well-known/agent-registration.json | head -c 300
curl -sI https://<site domain>/verify-reports/trapped-demo-1.0.0.json | head -1   # 200
```

Locally, before the VPS: `pnpm --filter @am/web site` serves `web/dist/.well-known/` the same way
(`curl -sI http://localhost:4173/.well-known/ucp`), and the reports from `VERIFY_REPORTS_DIR`.

## 12. The demo owner and the demo agent

The demo owner is a new account made for the demo, never a personal one (JB's decision of December 4): it is the account filmed, and its key lives only on the demo workstation.

On the demo workstation, from the repository root (never `npx sealcell …` while the npm name is not
ours: whoever publishes it first would run on this machine; once it is published, only at an exact
version, `npx sealcell@x.y.z …`):

```sh
export SEALCELL_GATEWAY_URL=<gateway URL> SEALCELL_FLEET_HOST_URL=<fleet host URL> SEALCELL_API_URL=https://<site domain>
# demo credit: the CLI's default <SEALCELL_API_URL>/api/demo-credit reaches the faucet (the edge routes it)
node packages/cli/src/cli.ts init                    # init wallet (0600), the coding assistant, the panel module
node packages/cli/src/cli.ts wallet import-owner --key-type ecdsa < <owner key file>   # owner.json (0600); never the init wallet
node packages/cli/src/cli.ts wallet                  # both accounts, no key shown
```

Fund the owner: HBAR (portal faucet, ≈ 55: one launch took 42.25 HBAR from the demo owner on testnet
on December 5, 25 of them for the agent and 10.14 for `createVault`; plus the 10 HBAR of the swap
below and about 2.4 for a stop that sets the allowances to 0), Circle USDC (≥ 3 for the AI budget), and SaucerSwap's test USDC `0.0.5449` (the
trading budget, 14 for the demo draft). The owner must already be associated with the three tokens
(step 1 does it at creation; its automatic slots are not enough: a contract's token transfer did not
use them on December 5).

SaucerSwap's test USDC, bought with HBAR on SaucerSwap's V1 router (`routerV1` of
`deployments/hedera-testnet.json`, `0.0.19264`), signed by the owner's key on the demo workstation
(`--interactive` asks for the key: never on the command line). The path is the WHBAR **token**
`0x…3ad2` (`0.0.15058`), then SaucerSwap's USDC `0x…1549`: not what the router's `WHBAR()` returns
(`0x…3ad1`, the WHBAR contract `0.0.15057`), which reverts in a path. `amountOutMin` 0 is for
testnet only. Measured on December 5: 10 HBAR gave about 24.9 test USDC.

```sh
cast call 0x0000000000000000000000000000000000004b40 "WHBAR()(address)" --rpc-url "$RPC"   # 0x…3ad1: NOT the path's first token
cast send 0x0000000000000000000000000000000000004b40 \
  "swapExactETHForTokens(uint256,address[],address,uint256)" 0 \
  "[0x0000000000000000000000000000000000003ad2,0x0000000000000000000000000000000000001549]" \
  <owner EVM address> $(( $(date +%s) + 600 )) --value 10ether --rpc-url "$RPC" --interactive
```

(`--value 10ether` is 10 HBAR: the relay counts HBAR with 18 decimals.)

Plan the agent's HBAR by its swaps (measured on testnet with `dca-5` on December 5; Hedera charges the
gas used, at 188 to 197 tinybars per gas): a Smart DCA+ swap costs the agent 1.85 to 1.95 HBAR, mostly
the vault's HTS `approve(router)` before each swap; its ERC-8004 registration 2.12 HBAR, its first
top-up 1.84 HBAR, each of its two topics 0.46 HBAR, a journal line 0.004 to 0.015 HBAR (the local
rehearsal of 4/12, `docs/rehearsal.md` § 2, measured 0.67 HBAR a swap). The 25 HBAR it gets at launch
last about 10 swaps (COMPUTED; `dca-5`'s owner sent it 40 HBAR more after its sixth): count the swaps a draft may make
before its end, and give more HBAR at launch or send `fleet_topup {agent, hbar}` before they run
out. Watch the agent's balance on the mirror node (`/api/v1/accounts/<agent 0.0.x>`). Check:

```sh
curl -s "$MIRROR/api/v1/accounts/<owner 0.0.x>/tokens?limit=10"      # 0.0.429274, 0.0.5449, 0.0.15058
```

In the coding assistant, through the MCP tools (or the panel's buttons):

1. `fleet_plan` with "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week" → a draft
   (signs nothing).
2. `fleet_launch {draftId}` → the dialog asks to type the total budget (I15; declined, empty or
   wrong: nothing is signed). Then the steps, each with its HashScan link: vault, association, the
   two allowances, the orders topic and `set-rules`, the birth on the fleet host (sealed), the
   agent's HBAR, `registerAgent` (I6: the certificate signed by the admitted fleet host key).
3. `fleet_status {agent}` and `fleet_logs {agent}`: the `born` line, then one decision per turn,
   each with its AI model and receipt; `ledger-<agent>` gets a `usdc-cost` line per decision.
4. `fleet_test_vault {agent}` → the dialog (tick "I confirm"), then a swap over the rules sent past
   the host's own check: the vault refuses it.

Checks:

- the vault `https://hashscan.io/testnet/contract/<vault 0.0.x>`; the agent's account and its
  journal topic `https://hashscan.io/testnet/account/<agent 0.0.x>`;
- the refused test `https://hashscan.io/testnet/transaction/<0.0.x-seconds-nanos>` shows
  `CONTRACT_REVERT_EXECUTED` with the vault's reason, and `fleet_logs` shows "Refused by vault";
- an AI payment: the `usdc-cost` line's transaction moves 0.015 USDC from the agent's account to
  the gateway's (`payTo` = the gateway's ERC-8004 agent wallet);
- `curl -s https://<site domain>/api/fleet?owner=<owner 0.0.x>` shows the agent with its host
  verified; the site's "Try it" on `/trapped` gives a run whose attacker feed stays empty.

## 12 bis. The HOL directory (P2: once `video-cut`, the data seller and the demo agent are live)

Lists `video-cut` first, then the data seller and the gateway, then the night agent, in Hashgraph
Online's HCS-10 registry (an HCS-11 profile and an HCS-14 id each). What is listed, which account
signs and why: [`ops/src/hol/README.md`](../ops/src/hol/README.md). It needs an account and a key of its
own in `.env`, `HOL_ACCOUNT_ID` and `HOL_PRIVATE_KEY` (a new ECDSA portal account with ≈ 20 HBAR,
ESTIMATED ≈ 3.5 HBAR per listing): never the platform key and never a machine key (the script
refuses the same key as any other key of `.env`, in any written form; a machine key never leaves
its enclave). It reads `MIRROR_NODE_URL` (the registry topic's custom fees) and `HEDERA_JSON_RPC_URL`
(each machine's ERC-8004 `agentWallet`, which must be the machine's address).

```sh
# read the plan first: the exact profiles, topic memos and messages; nothing is sent, no key needed
node ops/scripts/register-hol.ts --dotenv .env --dry-run --site https://<site domain> --skill video-cut \
  --data-seller --gateway --machine gateway=<gateway URL> --agent-id gateway=<gateway's ERC-8004 id> \
  --agent <owner 0.0.x>/<agent name>
# then the real runs, in the spec's order (each run resumes where the last one stopped)
node ops/scripts/register-hol.ts --dotenv .env --site https://<site domain> --skill video-cut
node ops/scripts/register-hol.ts --dotenv .env --site https://<site domain> --data-seller --gateway \
  --machine gateway=<gateway URL> --agent-id gateway=<gateway's ERC-8004 id>
node ops/scripts/register-hol.ts --dotenv .env --site https://<site domain> --agent <owner 0.0.x>/<agent name>
git add deployments/hol-hedera-testnet.json    # the HOL ids, public; commit it
```

`--machine <key>=<URL>` and `--agent-id <key>=<n>` are needed only while our indexer does not show a
machine's public URL or its ERC-8004 id (its `GET /attestation` gives the id). If a run stops at
"HOL's reader does not see the profile yet", wait a minute and run the same command again. A run
that stopped after sending the registration only confirms it next time. "identity mismatch" means
the ERC-8004 id does not name that machine: fix `--agent-id` (or the indexer) before any real run.

Checks (the ids are in `deployments/hol-hedera-testnet.json`):

```sh
curl -s "$MIRROR/api/v1/accounts/<listing 0.0.x>" | grep -o '"memo":"[^"]*"'     # hcs-11:hcs://1/<profile topic>
curl -s "$MIRROR/api/v1/topics/<inbound 0.0.x>" | grep -o '"memo":"[^"]*"'       # hcs-10:0:60:0:<listing 0.0.x>
curl -s "https://moonscape.tech/api/registrations?accountId=<listing 0.0.x>&network=testnet" | head -c 400
```

and the listing appears in the search of `hol.org/registry` (task S.7).

**Where it stands (December 5, VERIFIED on the mirror node):** the first run, `--skill video-cut`,
created the HCS-10 listing account `0.0.11752348` (inbound topic `0.0.11752350`, outbound
`0.0.11752349`) and its HCS-11 profile `0.0.11752351` on testnet, named in the account memo. The ids
are in `deployments/hol-hedera-testnet.json`. The registration step did not go through: the HOL
registry's `POST https://moonscape.tech/api/request-register` answered **405**, so `video-cut` is
**not** in HOL's index yet, and the data seller, the gateway and the agent were not run. The SDK
0.1.192 still names that URL; until HOL gives a working one, a rerun stops
at the same step (it resumes there: the account and the profile are not created twice).

## 13. While it runs

- Admissions end after 8 days: `admit.ts … --renew` (step 6) before.
- Agents' HBAR: ≈ 1.9 HBAR per swap on testnet (25 HBAR ≈ 10 swaps, step 12): `fleet_topup {agent, hbar}`
  before it runs out.
- Balances: `node ops/scripts/preflight.ts --dotenv .env --only operator,faucet,demo-runner`
  (HBAR and USDC per account, no value of `.env` printed); refill from the faucets, never from a
  team member's personal account (I12).
- A restarted machine has new keys: admit it again (step 6); the fleet host's agents are gone
  (their vaults bound the loss; the owner launches again).
- The VPS: `docker compose … ps` and `logs --tail 50 <service>` (no service logs a key or a
  request body); never `down -v` (the faucet's `served.jsonl` is the I12 record).
