# Runbook: going live on Hedera testnet

The exact order and commands to put everything on Hedera testnet once the team's `.env` is filled.
Commands only: **no key, no account id, no host name in this file.** Every value written
`<like-this>` comes from the step before it or from the team's secrets vault. Every HashScan link is
written without `@` (transaction ids in the dash form `0.0.x-seconds-nanos`).

Rules for every step:

- Keys come from the environment only (`set -a; . ./.env; set +a` in your shell), never on a command
  line, never in a chat, a log or a commit. A secret that a machine needs goes in a Phala secrets env
  file (encrypted by the Phala CLI), outside the repository.
- Hedera testnet only: every script refuses another chain (296 is checked first).
- Foundry is always `~/.foundry/bin/forge` and `~/.foundry/bin/cast` (1.5.1).
- Do the check after each step before the next one. A failed check: stop, fix, run the step again.

Shortcuts used below (set them in your shell as you go; they are public data, not secrets):

```sh
export RPC="$HEDERA_JSON_RPC_URL"                         # Hashio by default
export MIRROR=https://testnet.mirrornode.hedera.com
cast() { ~/.foundry/bin/cast "$@"; }
```

## 0. Before anything

```sh
git checkout main && git pull
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test                                  # all green
(cd contracts && ~/.foundry/bin/forge test)                  # all green
set -a; . ./.env; set +a
cast chain-id --rpc-url "$RPC"                               # 296
```

`.env` must hold (names from `.env.example`): `HEDERA_JSON_RPC_URL`, `PLATFORM_ACCOUNT_ID`,
`PLATFORM_PRIVATE_KEY`, `VAULT_DEPLOYER_PRIVATE_KEY`, `OPERATOR_ID` and `OPERATOR_KEY` (the machine
operator: pays 25 HBAR per machine and the admissions), `VERIFIER_KEY` (route C only),
`PHALA_CLOUD_API_KEY`. The platform account needs about 300 HBAR (deploys, `allowImage`, route A
≈ 7 M gas each), the operator 25 HBAR per machine plus fees: use the portal faucet on two or three
accounts the day before.

## 1. Contracts

```sh
cd contracts
# Route C needs our verifier's address at deploy time (MACHINE_VERIFIER_ADDRESS); route A needs
# Automata's verifier (DCAP_VERIFIER_ADDRESS). Skills need SKILL_VERIFIER_ADDRESS.
export MACHINE_VERIFIER_ADDRESS=<address of VERIFIER_KEY> SKILL_VERIFIER_ADDRESS=<skill verifier address>
script/deploy.sh platform      # EnclaveRegistry, SkillRegistry, ReceiptVotes -> deployments/hedera-testnet.json
script/deploy.sh factory       # AgentVaultFactory -> deployments/hedera-testnet.json
cd ..
```

Checks:

```sh
node -e 'const d=require("./deployments/hedera-testnet.json");for(const[k,v]of Object.entries(d.contracts))console.log(k,v.address,v.contractId)'
# every contract has a 0.0.x id (else rerun: RECORD_OFFLINE was set or the mirror node lagged)
cast code <EnclaveRegistry address> --rpc-url "$RPC" | head -c 20          # not 0x
cast call <EnclaveRegistry address> "owner()(address)" --rpc-url "$RPC"    # the platform address
```

- HashScan: `https://hashscan.io/testnet/contract/<0.0.x>` for each of the four contracts.
- Then `pnpm --filter @am/sdk test` (the deployments file parses with `DeploymentsSchema`) and commit
  `deployments/hedera-testnet.json` on `main`: the CLI, the site API, the admission script and the
  fleet host image read it. Until it exists, each of them answers "not deployed yet".

## 2. The platform's HCS topics (`machines`, `skills`, `verify`)

**No script in the repository yet** (request to the lead: a `contracts/script/create-topics.mjs`
that creates the three topics with the platform key as submit key and writes their ids in
`topics` of `deployments/hedera-testnet.json`). Until then, create them with the platform account
(Hiero SDK `TopicCreateTransaction`, memo `<name>:machines` etc., submit key = the platform key) and
write the three `0.0.x` ids in `topics` by hand.

Checks:

```sh
curl -s "$MIRROR/api/v1/topics/<machines topic>" | head -c 300          # exists, submit_key set
```

- HashScan: `https://hashscan.io/testnet/topic/<0.0.x>` for each topic. Commit the file again.

## 3. Images (pinned by digest)

The gateway and the skills first; the fleet host **after** step 1 is committed (its image carries
`deployments/hedera-testnet.json`) and after the gateway's URL is known (step 5: it is measured in
the fleet host's compose).

```sh
docker buildx build -f enclave/deploy/docker/machine.Dockerfile \
  --build-arg PACKAGE=@am/gateway --build-arg ENTRY=enclave/gateway/src/main.ts \
  -t <registry>/sealcell-gateway:<version> --push .
docker buildx build -f enclave/fleet-host/deploy/fleet-host.Dockerfile \
  -t <registry>/sealcell-fleet-host:<version> --push .
docker buildx build -t <registry>/video-cut-worker:<version> --push skills/video-cut
```

Check: each push prints `sha256:<digest>`; note it. `docker buildx imagetools inspect
<registry>/<name>:<version>` shows the same digest.

## 4. Composes (I14)

```sh
cp enclave/deploy/config/inference.example.json enclave/deploy/config/inference.json      # fill the TODOs
node enclave/deploy/src/cli/compose.ts --role inference --config enclave/deploy/config/inference.json --out out/inference
cp enclave/fleet-host/deploy/fleet-host.example.json enclave/fleet-host/deploy/fleet-host.json  # fill the TODOs (GATEWAY_URL after step 5)
node enclave/deploy/src/cli/compose.ts --role fleet-host --config enclave/fleet-host/deploy/fleet-host.json --out out/fleet-host
```

Check: each prints `"check": { "ok": true, "errors": [] }` and a `composeHash`; exit code 0. The
filled `*.json` configs hold an image digest and an address only, but keep them out of git anyway
(`out/` is never committed).

## 5. Machines at Phala (dstack 0.6.6 only)

One secrets env file per machine, outside the repository (the Phala CLI encrypts it for the VM):
the gateway's holds `REDPILL_API_KEY`, `MACHINE_OPERATOR` (the operator address), and optionally
`PUBLIC_URL`, `HEDERA_JSON_RPC_BACKUP_URL`; the fleet host's holds `MACHINE_OPERATOR` and the
optional ones.

```sh
node enclave/deploy/src/cli/deploy-phala.ts --name sealcell-gateway --compose out/inference/docker-compose.yml \
  --instance-type tdx.small --env-file <gateway secrets file> --role inference --dry-run   # read the command
node enclave/deploy/src/cli/deploy-phala.ts --name sealcell-gateway --compose out/inference/docker-compose.yml \
  --instance-type tdx.small --env-file <gateway secrets file> --role inference
# the gateway's public URL is now known: put it in fleet-host.json (GATEWAY_URL), rebuild its compose (step 4)
node enclave/deploy/src/cli/deploy-phala.ts --name sealcell-fleet --compose out/fleet-host/docker-compose.yml \
  --instance-type tdx.small --env-file <fleet host secrets file> --role fleet-host
```

Checks, per machine:

```sh
curl -s <machine URL>/health          # {"ok":true,"role":…,"admitted":false,…}  (fleet host: {"v":1,"ok":true,"role":"fleet-host",…})
curl -s <machine URL>/attestation | head -c 400     # role, address, hpkePublicKey, quote, composeHash = the one printed at step 4
```

A fleet host whose deployments file is missing stops at boot with `fleet host stopped: not deployed
yet: …` in its (private) logs: rebuild the image after step 1.

## 6. Allow the system image and each role's image

The dry run reads everything and prints the measurements to allow (no key, nothing sent):

```sh
node enclave/deploy/src/cli/admit.ts --machine <gateway URL> --role inference --vm-size tdx.small --route C --dry-run
node enclave/deploy/src/cli/admit.ts --machine <fleet host URL> --role fleet-host --vm-size tdx.small --route C --dry-run
```

Then, once per role and per VM size, with the values it printed (`AllowImage` also allows the
system image, `allowOs`):

```sh
cd contracts
ROLE=inference  MRTD=<0x…> RTMR0=<0x…> RTMR1=<0x…> RTMR2=<0x…> COMPOSE_HASH=<0x…> \
  ~/.foundry/bin/forge script script/AllowImage.s.sol:AllowImage --rpc-url "$RPC" --broadcast --slow
ROLE=fleet-host MRTD=<0x…> RTMR0=<0x…> RTMR1=<0x…> RTMR2=<0x…> COMPOSE_HASH=<0x…> \
  ~/.foundry/bin/forge script script/AllowImage.s.sol:AllowImage --rpc-url "$RPC" --broadcast --slow
cd ..
```

Check: the dry run again: every check `ok`, including `os-allowed`, `image-allowed` and `quote-unused`.

## 7. Admissions (route C, or route A when MRCONFIGID binds the compose hash)

```sh
node enclave/deploy/src/cli/admit.ts --machine <gateway URL> --role inference --vm-size tdx.small \
  --route C --machines-topic <machines topic> --wait-identity
node enclave/deploy/src/cli/admit.ts --machine <fleet host URL> --role fleet-host --vm-size tdx.small \
  --route C --machines-topic <machines topic> --wait-identity
```

Then the machine itself names its operator (`setOperator(key, MACHINE_OPERATOR)`, signed by its
key) and registers its ERC-8004 identity. Checks, per machine (`<key>` = the `address` of its
`/attestation`):

```sh
cast call <EnclaveRegistry> "isAdmitted(address,string)(bool)" <key> inference  --rpc-url "$RPC"   # true
cast call <EnclaveRegistry> "isAdmitted(address,string)(bool)" <key> fleet-host --rpc-url "$RPC"   # true
cast call <EnclaveRegistry> "operatorOf(address)(address)" <key> --rpc-url "$RPC"                 # the operator
curl -s <machine URL>/health                     # admitted: true, funded: true, ledger: true
curl -s <gateway URL>/model-attestation          # "ok": true, signed by <key>
curl -s <machine URL>/attestation | grep -o '"agentId":"[0-9]*"'      # its ERC-8004 identity
```

- HashScan: the admission transaction the script prints
  (`https://hashscan.io/testnet/transaction/<0.0.x-seconds-nanos>`), the machine's account
  (`https://hashscan.io/testnet/account/<0.0.x>`, first transaction = its ledger topic) and the
  `machine-proof` and `machine-verdict` messages on `https://hashscan.io/testnet/topic/<machines topic>`.
- An admission lasts 8 days: renew with `--renew` before it ends (the script asks the machine for a
  new quote).

## 8. Skills: published, verified, then their machines

**No script in the repository yet** for `SkillRegistry.publish` (creator) and `setStatus`
(skill verifier), nor the verifier service (`store_publish` answers `not-supported`): request to
the lead. Order once they exist: the creator publishes the manifest hash and package hash; the
verifier rebuilds the image from the source, sets the version `verified` (or `flagged`) with the
measured image; then `AllowImage` with `ROLE=skill:<id>` (it reverts unless the image is the
verified one, I13); then the skill's machine is deployed (`skillCompose`, step 4 with
`--role skill`) and admitted (step 7 with `--role skill:<id>`).

Checks:

```sh
cast call <SkillRegistry> "latest(string)" <id> --rpc-url "$RPC"       # the version, then the Skill struct: status 2 (verified) or 3 (flagged)
curl -s <site>/api/skills/<id>/manifest -D - -o /dev/null | grep -i x-manifest-hash   # = the hash on chain (I5)
```

## 9. Site and services on the VPS

```sh
pnpm --filter @am/web build                                    # web/dist, served by Caddy (web/README.md, "Hosting")
API_DEPLOYMENTS_FILE=<repo>/deployments/hedera-testnet.json API_DEMO_OWNER=<demo owner 0.0.x> \
  API_SITE_URL=<site URL> pnpm --filter @am/api start          # 127.0.0.1:8788, proxied at /api
pnpm --filter @am/attacker start                               # 127.0.0.1:8787, proxied at /attacker/
```

The faucet and the demo runner are not in the repository yet (lane E, spec S4 § 3).
`services/api/config/accounts.hedera-testnet.json` must list our public accounts (the five members,
platform, operator, faucet, demo button) before any revenue is called external (I12).

Checks:

```sh
curl -s <site>/api/health          # deployment read, no "not-deployed"
curl -s <site>/api/machines        # the gateway and the fleet host, verified
```

## 10. The demo owner and its funds

On the demo machine (the person's workstation), from the repository root (`npx sealcell …` once the
npm package is published):

```sh
export SEALCELL_GATEWAY_URL=<gateway URL> SEALCELL_FLEET_HOST_URL=<fleet host URL> SEALCELL_API_URL=<site URL>
node packages/cli/src/cli.ts init                    # init wallet (0600), the coding assistant, the panel module
node packages/cli/src/cli.ts wallet import-owner --key-type ecdsa < <owner key file>   # owner.json (0600); never the init wallet
node packages/cli/src/cli.ts wallet                  # both accounts, no key shown
```

Fund the owner account: HBAR (portal faucet, about 40: 25 for the agent and the launch fees), Circle
USDC (the Circle testnet faucet, captcha: at least 3 for the AI budget), SaucerSwap test USDC
`0.0.5449` (the SaucerSwap testnet app: at least the trading budget, 14 for the demo draft), and
associate WHBAR `0.0.15058` (the swaps' output).

Check:

```sh
curl -s "$MIRROR/api/v1/accounts/<owner 0.0.x>" | grep -o '"balance":[0-9]*' | head -1
curl -s "$MIRROR/api/v1/accounts/<owner 0.0.x>/tokens?limit=10"      # 0.0.429274, 0.0.5449, 0.0.15058
```

## 11. The demo agent

In the coding assistant, through the MCP tools (or the panel's buttons):

1. `fleet_plan` with the sentence "buy HBAR every hour when it's cheap, max 2 USDC a day, for a
   week" → a draft (signs nothing).
2. `fleet_launch {draftId}` → the dialog asks to type the total budget (I15; declined, empty or wrong:
   nothing is signed). Then the 7 steps, each with its HashScan link: vault, association, the two
   allowances, the orders topic and `set-rules`, the birth on the fleet host (sealed), the agent's
   HBAR, activation, `registerAgent` (I6: the certificate signed by the admitted fleet host key).
3. `fleet_status {agent}` and `fleet_logs {agent}`: the `born` line, then one decision per turn; with
   a gateway, each decision names its AI model and receipt, and `ledger-<agent>` gets a `usdc-cost`
   line per decision (x402 paid by the agent's own account after the I16 check).
4. `fleet_test_vault {agent}` → the dialog (tick "I confirm"), then a swap over the rules sent past
   the host's own check: the vault refuses it.

Checks:

- the vault: `https://hashscan.io/testnet/contract/<vault 0.0.x>`; the agent's account and its first
  transaction (its journal topic): `https://hashscan.io/testnet/account/<agent 0.0.x>`;
- the refused test: `https://hashscan.io/testnet/transaction/<0.0.x-seconds-nanos>` shows
  `CONTRACT_REVERT_EXECUTED` with the vault's reason, and `fleet_logs` shows "Refused by vault";
- an AI payment: the `usdc-cost` line's transaction on HashScan moves 0.015 USDC from the agent's
  account to the gateway's account (`payTo` = the gateway's ERC-8004 agent wallet);
- `curl -s <site>/api/fleet?owner=<owner 0.0.x>` shows the agent with its host verified.

## 12. While it runs

- Admissions end after 8 days: `admit.ts … --renew` (step 7) before.
- The operator's and the machines' HBAR: `curl -s "$MIRROR/api/v1/accounts/<0.0.x>"`; refill from the
  faucet, never from a team member's personal account (I12).
- A restarted machine has new keys: it must be admitted again (step 7), and the fleet host's agents
  are gone (their vaults bound the loss; the owner launches again).
