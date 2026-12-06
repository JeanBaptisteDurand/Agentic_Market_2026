# `@am/enclave-deploy`: putting a sealed machine on Hedera

The operator side of spec S2 (§ 3 and § 4): build a machine's compose and check it (I14), build its
image, deploy it at Phala on dstack 0.6.6 only, then admit it on `EnclaveRegistry` (route C, the route in use; route A, as written, would refuse Phala's machines: their MRCONFIGID is dstack's version 3, not the version 1 it reads).
Nothing here runs against the network in tests. **Keys come from the environment only**; no script
prints one, and none takes a key on its command line.

All commands run from the repository root.

## 1. The image

```sh
docker buildx build -f enclave/deploy/docker/machine.Dockerfile \
  --build-arg PACKAGE=@am/gateway --build-arg ENTRY=enclave/gateway/src/main.ts \
  -t <registry>/sealcell-gateway:0.1.0 --push .
# note the digest buildx prints: the compose pins the image by digest (I14)
```

Node 24 slim, non-root user `node`, production dependencies of the role's package only, and only
the workspace packages it needs at run time (`src/cli/prune-workspace.ts`: the closure of its
`dependencies`; video-cut's gate keeps `skills/video-cut`, the gateway keeps no skill). The fleet
host (lane C) and a skill's gate (lane E) use the same Dockerfile with their `PACKAGE` and `ENTRY`.

## 2. The compose (I14)

Copy an example and fill the `TODO`s (image digest, `EnclaveRegistry` from
`deployments/hedera-testnet.json`, RedPill's accepted compose hashes):

```sh
cp enclave/deploy/config/inference.example.json enclave/deploy/config/inference.json
node enclave/deploy/src/cli/compose.ts --role inference \
  --config enclave/deploy/config/inference.json --out out/inference
```

A skill machine (`skill:<id>`) is built by the skill base's builder, which this command runs:
`node enclave/deploy/src/cli/compose.ts --role skill --skill video-cut --config
skills/video-cut/machine/compose.json --out out/video-cut` (the same as
`node enclave/skill-base/src/cli/compose.ts --skill video-cut …`): the gate, and the worker behind its
supervisor, with its limits, users and tmpfs volumes. As for the inference config, copy the
skill's `machine/compose.example.json` to `compose.json` and fill its `TODO`s first: both commands
refuse a config with a `TODO` left.

It writes `out/inference/docker-compose.yml` and `out/inference/app-compose.json`, prints the
compose hash (`sha256` of `app-compose.json`) and the checks, and exits 1 if one fails:
`public_logs: false`, `public_sysinfo: false`, `public_tcbinfo: true`; no service with
`privileged`, `pid: host`, `network_mode: host`, `uts: host`, nor the Docker socket; images pinned
by digest; for a skill machine (a `skill:<id>` role, or any compose with a `gate` or `worker`
service, so it cannot be skipped) the skill checks too: `checkSkillCompose` (the worker without
network, I3, behind the supervisor: an allowlist of its keys and values, no `entrypoint` or
`command`, the three tmpfs volumes) and `checkSkillComposeBinding` (the manifest in the gate's
measured environment is the role's skill, agrees with the gate config, and names the worker image
unless it is still a placeholder); no `bash_script`, and no `pre_launch_script`
(it runs as root before the containers) unless the operator read it and pins its sha256 with
`admit.ts --allow-pre-launch-script <sha256>` (if `phala deploy` adds its own default script to
the app-compose, read it in the served app-compose, then pin it). Secrets are `${NAME}` references listed in
`allowed_envs` (passed encrypted by Phala, not measured): `REDPILL_API_KEY` (gateway),
`PUBLIC_URL` when not known in advance, `HEDERA_JSON_RPC_BACKUP_URL`, and `MACHINE_OPERATOR`
(the address the machine names as its operator on `EnclaveRegistry`; it may only revoke the key).

The platform then allows the image: `EnclaveRegistry.allowImage(role, MRTD, RTMR0, RTMR1, RTMR2,
composeHash)`, one per VM size (RTMR0 depends on it). The admission dry run below prints the
measurements to use, the compose hash included: on Phala it is the machine's own, never the one
printed above, because Phala rebuilds the app-compose around our docker compose file (compare that
file first: `docs/runbook-testnet.md` step 5).

## 3. Deploy at Phala (dstack 0.6.6 only)

```sh
export PHALA_CLOUD_API_KEY=…        # from your shell or a secrets manager, never on the command line
node enclave/deploy/src/cli/deploy-phala.ts --name sealcell-gateway \
  --compose out/inference/docker-compose.yml --instance-type tdx.small \
  --env-file <path to the secrets env file> --role inference --dry-run   # prints the command
# then the same without --dry-run
```

The wrapper always passes `--image dstack-0.6.6 --no-public-logs --no-public-sysinfo`, refuses
any other image, `--dev-os`, or a `KEY=VALUE` secret, and checks the compose (I14) first. The env
file holds `REDPILL_API_KEY=…` (gateway), `MACHINE_OPERATOR=0x…` and the optional ones; the Phala
CLI encrypts it for the VM.

## 4. Admit the machine on Hedera

The machine boots, draws its keys in memory, asks dstack for its quote and serves
`GET /attestation`. The script reads it and checks everything before sending anything.

```sh
# every check, no key needed, nothing sent (reads EnclaveRegistry through Hashio):
node enclave/deploy/src/cli/admit.ts --machine https://<machine> --role inference \
  --vm-size tdx.small --route C --dry-run

# offline (no chain read at all): the measurements, osId and imageId to allow
node enclave/deploy/src/cli/admit.ts --machine https://<machine> --role inference --route C --offline

# send (route C, the route in use: our verifier checks the quote and signs the admission; the
# machines topic is read from deployments/hedera-testnet.json). Route A (Automata's DCAP verifier
# on chain, one jumbo transaction, ≈ 7 M gas) would refuse Phala's machines as written: their
# MRCONFIGID is dstack's version 3 (docs/guarantees.md).
set -a; . ./.env; set +a     # OPERATOR_ID, OPERATOR_KEY, VERIFIER_KEY
node enclave/deploy/src/cli/admit.ts --machine https://<machine> --role inference \
  --vm-size tdx.small --route C --wait-identity

# the same, with the machines topic given on the command line instead of read from deployments/hedera-testnet.json
node enclave/deploy/src/cli/admit.ts --machine https://<machine> --role inference \
  --vm-size tdx.small --route C --machines-topic 0.0.<machines> --wait-identity
```

A skill machine also needs `--expected-compose <file>`: the served compose hash must be that file's
hash (`compose-expected`); without it the script refuses. On Phala the file is the app-compose the
deployed machine serves in `GET /attestation` (`docs/runbook-testnet.md` step 8), once its docker
compose file matches the one the skill base's builder wrote from the registered inputs (gate image,
the worker image the verifier built, the manifest's exact bytes, the gate config): Phala rebuilds
the app-compose it measures, so the builder's own `out/<id>/app-compose.json` never matches.

What it checks (each one named in the JSON it prints): the role; REPORTDATA = `sha256(address ‖
HPKE key ‖ role)` in the document and in the quote; a TDX quote, not a debug TD; dstack 0.6.6; the
app-compose served is the one measured and passes I14; route A: MRCONFIGID binds the compose hash
(else use route C); route C: the event log replays to the quote's RTMR3 (sha384 fold of the IMR 3
digests from zero) and its single `compose-hash` event, digest recomputed from its payload, is that
compose hash (`rtmr3-compose`); on chain: the system image and the image allowed now (`imageAllowedNow`), and
the quote never used (`quoteUsed`).

What it sends, in order:

1. 25 HBAR to the machine's EVM address (creates its hollow account; the machine completes the
   account with its first transaction, the creation of its ledger topic. It is meant to write the
   25 HBAR as its HBAR cost in its own ledger, but on testnet no machine has so far: the deployed
   images look that transfer up on the mirror node with `order=asc` and no timestamp, which gets an
   empty first page; since PR #97 the kit starts at the account's creation (`findFunding`,
   `enclave/kit/src/hedera.ts`), for the next images);
2. route C: the quote verified off chain first (TCB status `UpToDate`, `SWHardeningNeeded` or
   `ConfigurationAndSWHardeningNeeded`), before anything is paid or published; the event log is
   replayed again against the RTMR3 of the *verified* report, and the `imageId` that is signed is
   rebuilt from the verified measurements and the compose hash RTMR3 measured;
3. the `machine-proof` on the HCS `machines` topic (when given);
4. route A: `admit(quote, role, address, hpkeKey)`; route C: the verifier signs the EIP-712
   `Admission(…, uint64 expiresAt, address registry)` bound to this registry, expiring 8 days less
   10 minutes from now, never before the key's current end, and `admitAttested` is sent;
5. the `machine-verdict` on `machines`.

Then the machine does the rest with its own key: it names its operator (`setOperator(key,
MACHINE_OPERATOR)`: sending an admission gives no right over the key), registers its ERC-8004
identity (its `agentWallet` is its address, its x402 `payTo`, I16), asks for the validation and
calls `answerValidation`. `--wait-identity` waits for the identity and checks the agent wallet.

**Renewal.** An admission lasts 8 days and a quote admits once. When the machine's quote was
already used, the script asks the machine for a new one (`POST /attestation/renew`, same keys, at
most once a minute) and plans again. Before the 8 days end, add `--renew`:

```sh
node enclave/deploy/src/cli/admit.ts --machine https://<machine> --role inference \
  --vm-size tdx.small --route C --machines-topic 0.0.<machines> --renew
```

**Environment of the admission script.**

| Variable | Needed for | What |
|---|---|---|
| `ENCLAVE_REGISTRY` | reads | else `contracts.EnclaveRegistry` of `deployments/hedera-testnet.json` (`--deployments`) |
| `HEDERA_JSON_RPC_URL`, `HEDERA_JSON_RPC_BACKUP_URL` | reads | Hashio by default, then the backup, then thirdweb |
| `MIRROR_NODE_URL` | reads | the testnet mirror node by default |
| `OPERATOR_ID`, `OPERATOR_KEY` | sending | the operator's account and ECDSA key: pays the 25 HBAR, the admission, the HCS messages |
| `MACHINES_TOPIC_KEY` | sending | the `machines` topic's submit key, when it is not the operator's |
| `VERIFIER_KEY`, `PCCS_URL` | route C | a verifier allowed on `EnclaveRegistry`; Phala's PCCS by default |

## Costs (spec S2 § 4)

- 25 HBAR per machine (account and HCS fees until 10/12, ≈ 1 600 messages);
- route A: ≈ 7 M gas with Automata's verifier (to measure at test S2); route C: ≈ 0.22 M gas;
- the VM: `tdx.small` with 20 GB, declared by the machine as an `offchain-cost` line each day
  (`VM_COST_MICRO_USD_PER_DAY`).
