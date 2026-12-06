# Local Hedera rehearsal (4/12/2026)

Before the team went to testnet (December 4 and 5), the product's real code ran against a **local Hedera network**
(`@hashgraph/hedera-local` 2.40.2: consensus node 0.72.0, mirror node 0.151.0, JSON-RPC relay 0.75.0,
real HTS and HCS, EVM chain id 298). Every flow of the brief ran end to end; the bugs that only a real
network shows are listed in § 2 with their fix. How to run it: [`ops/rehearsal/README.md`](../ops/rehearsal/README.md).

**The runbook, command by command** (§ 7, lane `rehearsal3`): steps 0 to 13 typed as written in a fresh clone, on the
local network; fourteen things that would have stopped or misled the team on testnet (keys without `0x` refused by forge,
`linux/arm64` images on a Mac, Phala CLI 1.2.9 that does not start, Phala's default pre-launch script, a skill
admission without `--expected-compose`, a preflight blocker at step 1, …) fixed and run again; the demo's moments
timed; the first AI turn lost to the relay's lag (an hour late at the default cadence) fixed in the fleet host.

**Real clients** (§ 6, lane `clients`): Claude Code 2.1.335, OpenCode 1.19.6 and OpenCode 2.4.4 ran end to end through
the bridge (one shot, second turn, tool round trip, streamed): 16 calls, 16 verified receipts, 0 B in clear; no fix
needed in the bridge or `init`; the MCP command `init` wrote named an npm package that does not exist yet (C1; since red team goal 8 it is this CLI by its absolute path).
**Run again with the bridge's local token required** (§ 6.5, lane `hardlocal`): the three clients (Claude Code 2.1.336 this
time) still work, OpenCode reading the token from its 0600 file through `{file:…}`; a call without the token gets 401.

**The last regression before testnet** (§ 8, lane `rehearsal4`, `main` at PR 75): the full run on a fresh network, **170
steps, none failed** (§ 8.7, after the review's fixes; 169 before them), with the price floor and the signed launches, the prepaid skill credits (`via: "credit"`, and a broken
download served again with nothing more paid), the settlement audit (every revenue line verified); the real clients with the
bridge's token, 44 steps, none failed; the site under the Caddyfile's policy, 0 violation on 112 views; runbook steps 0 and 1
as written. No product fix needed; B15 is now a matter of the mirror node's lag (the runbook's margin covers it).

**Second run** (§ 5, lane `rehearsal2`): the gateway, the bridge, the AI decisions, the data seller and the real
skill workers, 162 steps, none failed; ten more bugs and findings (B11 to B20), two fixed in the product (B12, B20).

**Result of the last full run of the first lane** (§ 4, after the review fixes): 57 steps, none failed, the split checked as one
atomic transfer on the mirror node; no request left the machine (the fetch guard refused nothing, and that
step now fails if it ever does); the local network was stopped at the end (`ops/rehearsal/local-node.sh stop`),
and the other containers of the machine were checked untouched (by compose project label).

## 1. What ran, with which code

| Flow | Our real code | Stand-in (and why) |
|---|---|---|
| Contracts | `contracts/script/deploy.sh platform` and `factory` (forge scripts + `record-deployment.mjs`), `AllowImage.s.sol` | none |
| Topics | `node ops/scripts/create-topics.ts` | none |
| Machines (fleet host, skill machine) | kit `Machine` with its real edges (`createHederaOps`, `createAdmissionReader`, `createErc8004Ops`, `createRegistryOperatorOps`, `PaymentGate`), `enclave/deploy` `planAdmission` + `runAdmission` (route C), the compose builders | the TEE: the kit's mock attester (its quote has no Intel signature, so the route C verifier parses it instead of checking it) |
| Skill | `node ops/scripts/publish-skill.ts` (publish, register, `--update`), `services/verifier` `hederaChainWriter.setStatus`, `skillMachineCompose`, `Splitter` + `RecipientBook` + `createHederaUsdcTransfers` | the gate's worker (no container): a sealed `/run` route that answers at once; its `settled` hook queues the split as the gate does |
| x402 | the CLI's payer (`createX402Payer`: I16 payTo check, I11 spend guard), `sealInner` / `openInner`, the kit's `PaymentGate`, receipt | the facilitator: `@x402/hedera` 2.33.0's own facilitator code run in process (`ExactHederaScheme`), fee payer a local account |
| Fleet | the MCP's fleet tools (`createFleetDeps` + `createFleetTools`): `fleet_plan`, `fleet_launch`, `fleet_logs`, `fleet_test_vault`, `fleet_test_sentinel`, `fleet_stop`; the fleet host (`bootFleetHost`, its sealed API, `createRelayEvm`, `createHieroAgentHcs`); Smart DCA+ and the Sentinel recipes | SaucerSwap V2/V1 routers and V2 quoter, Chainlink and Supra feeds (`contracts/script/rehearsal/RehearsalMocks.sol`, fixed rate 1 USDC = 4 WHBAR) |
| Indexer | `services/api` `Indexer` and routes | none (fed a copy of the local deployments file with the schema's testnet literals) |
| Tokens, ERC-8004 | — | three HTS tokens created locally (Circle USDC and SaucerSwap USDC, 6 decimals; WHBAR, 8); the ERC-8004 identity registry (same surface as testnet's, no `getAgentWallet`) and validation registry (`test/mocks`) |

**Network profile of the process** (`ops/rehearsal/src/profile.ts`). Our code is pinned to testnet in
objects read at call time: `Client.forTestnet()`, viem's `hederaTestnet` chain, `HEDERA_TESTNET`,
`HEDERA_TESTNET_EXTERNAL`, `PUBLIC_RELAYS`, the EIP-712 domains (`EIP712_DOMAIN`, `ADMISSION_DOMAIN`).
The rehearsal points them at the local network before importing any product module; the product code is
not changed for it. Two primitive constants cannot be pointed elsewhere: `WHBAR_TOKEN_ID` (0.0.15058,
kept: the router stand-ins accept testnet's WHBAR address in the path and pay the local WHBAR, so the
Smart DCA+ routes are byte for byte testnet's) and the chain id the agent signs with in
`createRelayEvm` (an option was added, § 2, B6).

## 2. Bugs and findings

| # | What the network showed | Cause | Fix | On testnet too? |
|---|---|---|---|---|
| B1 | `publish-skill` published the version, then refused to post the HCS-2 `register` message ("not on SkillRegistry") | the check right after the publish reads through the relay, whose `eth_call` reads the mirror node, a few seconds behind consensus | `ops/src/cli/publishSkill.ts`: read again while the relay still answers `none` (15 × 2 s); test `waits for the relay to see the publication` | **yes** (same relay design; hashio reads the public mirror node) |
| B2 | a transaction sent with the relay's gas estimate failed with `INSUFFICIENT_GAS` (its fee paid) | `eth_estimateGas` simulates on the mirror node's lagging state: the same call sent four times in a row was estimated 80 749 and 38 287 gas alternately, for 73 461 used | `enclave/kit/src/gas.ts` (`estimateGasLimit`: twice the estimate, at least 100 000, at most 14 M; Hedera charges the gas used, not the limit), used by the kit's `setOperator`, ERC-8004 `register`, `validationRequest`, `answerValidation`, and by `enclave/deploy`'s `admitAttested`, `answerValidation`, `withdrawValidation`; test `gas.test.ts` | **yes**: these calls follow each other from one machine key at boot |
| B3 | the vault's swap reverted `TokenCalls: token call reverted`; the HTS system contract answered 301 `INVALID_ALLOWANCE_SPENDER_ID` to the vault's `approve(router)` | the HTS `approve` refuses the **long-zero address of a contract created by an EVM `CREATE`** (it has another canonical EVM address); it accepts that EVM address (probed both) | the router stand-ins are now created with Hedera's `ContractCreate`, like SaucerSwap's | **not for SaucerSwap**: its routers and quoter were created by `ContractCreate` (files 0.0.1413918, 0.0.16480, 0.0.1382121) and their EVM address is their long-zero one (VERIFIED on the public testnet mirror node, 4/12). **Rule for the team**: never put the long-zero form of a contract created through the relay (our vaults, factory, registries) where it is used as an HTS spender; use the mirror node's `evm_address` |
| B4 | the agent's ERC-8004 `register` used 994 410 gas of its 1 200 000 limit | the registry stores the card's `data:` URI, about 20 000 gas per 32 bytes | `REGISTER_GAS` 1.2 M → 3 M (`enclave/fleet-host/src/host/erc8004.ts`); test `registerGas.test.ts` | **yes, likely worse**: the testnet registry also writes `agentWallet` and its URI; a longer card would have failed |
| B5 | `publish-skill --update` right after `setStatus` says "still pending", and without the verifier's report on `verify` it needs `--status-tx` | the same relay lag as B1; the report message is posted by `services/verifier`'s full run, which the rehearsal did not run | none (the operator runs `--update` later; the rehearsal waits for the status and passes `--status-tx`) | yes, harmless: run it a few seconds later |
| B6 | the agent's EVM transactions are EIP-155 signed for chain 296 | `createRelayEvm` used the constant | option `chainId` (default 296, unchanged in the image); test in `adapters.test.ts` | no (local only) |
| B7 | our scripts refused any chain but 296 and http mirror nodes | by design | the guarded local mode (§ 3) | — |
| B8 | the relay closed idle keep-alive sockets ("other side closed") between two runs | relay behaviour | the rehearsal's chain id probe retries | possible on hashio: the sdk's JSON-RPC client falls back to the next relay; with only one relay it would fail once |
| B9 | a second read of a machine's `/attestation` a few seconds after the first failed with `ECONNRESET` | undici reuses an idle keep-alive socket that Node's server (5 s keep-alive) is closing at that moment | the rehearsal reads it again once | unlikely behind the machines' TLS proxy; any client that polls a machine directly should retry once on a reset |
| B10 | the first version of the review's live check (a free `AccountBalanceQuery` on the consensus node, compared with the mirror node) failed at once: "AccountBalanceQuery is no longer supported" | the `cryptoGetBalance` endpoint was removed from the consensus node; the Hedera SDK 2.91 rejects the query before sending it | the check was dropped (§ 3: what is not checked); no product code uses `AccountBalanceQuery` (grep, 4/12) | **yes**: never use `AccountBalanceQuery` or the SDK's balance helpers on a node; read balances on the mirror node (`/api/v1/accounts/{id}`), as our code does |

Measured, worth knowing (not bugs):

- **Gas** (local, same fee schedule as testnet): `EnclaveRegistry` 3 960 603 to create, `SkillRegistry`
  1 466 816, `ReceiptVotes` 963 035, `AgentVaultFactory` 5 266 658 (its 24.1 KB went through the relay
  as a large transaction, no problem); `createVault` 5 054 921 (limit 6 M in the fleet tools: 84 %);
  `associateTokens` 736 246 for one token (≈ 0.73 M per token through `0x167`, limit 2.5 M);
  `registerAgent` 151 249; `swap` 945 282 with the stand-in router (limit 1.5 M; the real V2
  `exactInput` uses ≈ 130 000 on testnet (median of 20, public mirror node), so ≈ 1 M expected);
  **the vault's HTS `approve(router)` alone costs ≈ 705 000 gas** at every swap; refused swap 66 133;
  `pause` 30 370; `kill` 27 756; `setGuardian` 35 349; `admitAttested` 225 168; `answerValidation`
  226 685; `setOperator` 49 722; `allowImage` up to 125 945; `publish` 198 110; `setStatus` 135 277.
- **HBAR**: a Smart DCA+ swap cost the agent ≈ 0.67 HBAR, its ERC-8004 registration ≈ 0.71 HBAR, a topic
  0.085 HBAR, a journal line ≈ 0.007 HBAR: an agent's 25 HBAR last ≈ 30 swaps.
- **Hollow accounts**: the operator's 25 HBAR to a machine's EVM address created a hollow account; the
  machine's first transaction (its ledger topic, signed by its own key) completed it (key set, alias
  kept); its later EVM transactions went through the relay. Same for the agents (`sendHbar` to the
  agent address, then the host's first HCS write).
- **HIP-336**: the owner's `AccountAllowanceApprove` to the vault's `0.0.x`, the vault's `transferFrom`
  through the token's ERC-20 facade, `fleet_stop`'s allowances back to 0 (read on the mirror node: none
  left) all worked as designed.
- **Relay transaction ids**: an EVM transaction's Hedera id is the relay operator's (`0.0.2-…` locally),
  not the sender's; the fleet host reads it back on the mirror node, as it should.
- **The local network itself**: after about an hour, the consensus node's Java process was killed for
  memory (exit 137) under Docker's 8 GB shared with other projects; the tool's `stop` then `start` gave a
  fresh network and the full run was made again on it (§ 4). Plan about 6 GB free for a rehearsal.
- **Indexer**: `/api/ledger` lists the inference and skill machines only (the fleet host's ledger is not
  shown, by design); every route answered from the local mirror node.

## 3. The guarded local mode

- `ops/src/localRehearsal.ts`: on only with `HEDERA_LOCAL_REHEARSAL=1` (exactly), `HEDERA_NETWORK` unset or
  `local`, and the relay, the mirror node (both names), the consensus node and its mirror gRPC all on
  `127.0.0.1` / `localhost` / `[::1]` (no credentials, no look-alike host); a backup relay is refused.
- **Four scripts know this mode**, `create-topics`, `publish-skill`, `associate-usdc` (since § 7) and the
  read-only `preflight` (§ 7) (`assertNetwork` in `ops/src/env.ts`; local relay only, no remote fallback; the
  Hedera SDK client is the local node through `networkClient`). Before any of the three that sign reads or
  signs anything, `assertLocalNetworkLive` (`ops/src/localLive.ts`) asks the relay for its chain id (298 only: a
  localhost tunnel to testnet answers 296 and is refused) and the mirror node for its nodes (the local `0.0.3`
  must be listed); `preflight` blocks on the same chain id and never asks the backup or last-resort relays
  there. **Every other script refuses the mode outright** (`assertTestnet`). Until § 7, `associate-usdc` refused
  it because it signed with a testnet client (review, 4/12); it now signs with `networkClient` (the local node
  in this mode, never a testnet client), after the live check, on the local USDC stand-in.
- **Not checked:** that the consensus node's gRPC port on 127.0.0.1 is the local node and not a port
  forward to a real node set up on purpose. The free query that could show it (an account's balance on the
  consensus node, compared with the local mirror node) was removed from the consensus node: the Hedera SDK
  2.91 refuses `AccountBalanceQuery` ("no longer supported"), measured on this run; every other query is
  paid, i.e. signed. With the tool's development keys such a forward would only fail on signatures.
- `contracts/script/HederaTestnet.sol`: `requireTestnet()` accepts 298 only with the setting AND
  `HEDERA_JSON_RPC_URL` and `MIRROR_NODE_URL` of the environment on this machine (`isLocalUrl`: no `@`, a
  `127.0.0.1` / `localhost` / `[::1]` prefix followed by `:` or `/`), so a forge script run without `deploy.sh`
  (as the runbook does for `AllowImage.s.sol`) is held to the same rule. A script cannot see its own
  `--rpc-url`: run it with `--rpc-url "$HEDERA_JSON_RPC_URL"`, as `deploy.sh` and the rehearsal do. The
  ERC-8004 registries come from `REHEARSAL_ERC8004_*` only there. `deploy.sh` checks the same before forge
  runs. `record-deployment.mjs` reads the 298 broadcast and writes `ops/rehearsal/out/hedera-local.json`
  (network `hedera-local`, chain 298), never into `deployments/`.
- Tests: `ops/test/localRehearsal.test.ts` (the mode, the live check refusing 296, 295, no answer and a
  mirror node without `0.0.3` before any creation; `associate-usdc` refused before any read or send;
  `publish-skill` refusing a 296 relay before any write), `ops/test/deployShGuard.test.ts` (`deploy.sh` as a
  real bash process with a fake `cast` and `forge`: allowed only for 298 + the setting + both URLs local;
  refused for remote, look-alike, userinfo or missing URLs and for 296/295 with the setting; 296 only without
  it), `contracts/test/RehearsalScripts.t.sol` (forge guard, `isLocalUrl`),
  `ops/test/recordDeploymentLocal.test.ts`.
- Without the setting nothing changes, and on 296 the setting changes nothing (tested).
- `local-node.sh` compares the containers running before and after by **compose project label**: every
  container that is not in the tool's project (`hedera-local`) must still be running, whatever its name
  (before the review, a fixed list of names such as `grafana` or `minio` was left out of the comparison).

## 4. The last full run

Fresh local network, `node ops/rehearsal/src/run.ts all`, 4/12/2026, 07:53 to 07:58 (Paris), on this branch
after merging `main` up to PR 48, with every fix of § 2 and of the review (§ 3) in place; the network was
stopped right after (`local-node.sh stop`; the 29 other containers of the machine were running before and
after, no `hedera-*` network left). The same 57 steps had passed at 07:44 to 07:49 on another fresh network
before the merge. Two runs before that one stopped early and showed two things the review fixes needed: the free balance query on the consensus node is gone (B10), and `AllowImage.s.sol`, run
directly by the harness, was now refused by the forge guard because the harness gave it the setting without
the URLs (the guard doing its job: the harness now passes them). The split step is now a check that can fail:
it finds on the mirror node the ONE transaction that pays 8500 / 1000 / 500 out of the skill machine (below:
`0.0.1052-1796367379-516659120`). Transaction ids are local (`0.0.x-seconds-nanos`; EVM hashes for relay
transactions); the HashScan links printed by our tools point at testnet and mean nothing locally. Generated by
`node ops/rehearsal/src/report.ts` (the last run only) from `ops/rehearsal/out/results.json`.

| Flow | Step | Result | Transactions | Read back |
|---|---|---|---|---|
| setup | local network answers chain id 298; prefunded accounts found | ok |  | platform=0.0.1012 owner=0.0.1013 machineVerifier=0.0.1014 skillVerifier=0.0.1015 creator=0.0.1016 operator=0.0.1017 client=0.0.1018 facilitator=0.0.1019 treasury=0.0.1020 spare=0.0.1021 |
| setup | three HTS tokens (Circle USDC, SaucerSwap USDC: 6 decimals; WHBAR: 8) | ok | `0.0.1020-1796367232-247524968` `0.0.1020-1796367229-049202773` `0.0.1020-1796367231-604851267` | 0.0.1032 0.0.1033 0.0.1034 |
| setup | stand-in contracts (routers V2/V1, quoter, Chainlink, Supra, ERC-8004 identity and validation) | ok | `0.0.1012-1796367234-196191472` `0.0.1012-1796367235-041252791` `0.0.1012-1796367234-995721700` `0xb5535820a96a2ef1787d73f3f2723c07ad62f2e54b5072975d61771c87ec0424` | V2 0x000000000000000000000000000000000000040c V1 0x000000000000000000000000000000000000040e identity 0x2825a2ebd7f17ae448900992d6293ef599b75c46 validation 0x009d6c5a3b5ba38121cd18b8b987eb226176dd04 |
| setup | router 0x000000000000000000000000000000000000040c associates 0x000000000000000000000000000000000000040a through HTS 0x167 | ok | `0x825b609d8e92820591f82d47b763043138e9b5b86554ce2fd116d406f7dc6cb7` |  |
| setup | router 0x000000000000000000000000000000000000040c associates 0x0000000000000000000000000000000000000409 through HTS 0x167 | ok | `0x18efc81739a745ec70ce8237755a08d762b9ef684412d248011915c7636d1fb8` |  |
| setup | router 0x000000000000000000000000000000000000040e associates 0x000000000000000000000000000000000000040a through HTS 0x167 | ok | `0xdc1899af0d962fa79f733bad841e49be004aa31163e5d6fd0597cec46e75aa0e` |  |
| setup | router 0x000000000000000000000000000000000000040e associates 0x0000000000000000000000000000000000000409 through HTS 0x167 | ok | `0x627bb9325599a2a82e36c6d7ce7c69e521e569d2413b320dc66c84665a831cb0` |  |
| setup | 1 000 000 WHBAR to the V2 router (0.0.1036), its output stock | ok | `0.0.1020-1796367254-164174340` |  |
| setup | 1 000 000 WHBAR to the V1 router (0.0.1038), its output stock | ok | `0.0.1020-1796367254-787623628` |  |
| setup | 1000 SaucerSwap USDC to owner (0.0.1013) | ok | `0.0.1020-1796367253-763908467` |  |
| setup | 100 USDC to owner (0.0.1013) | ok | `0.0.1020-1796367255-533167763` |  |
| setup | 100 USDC to client (0.0.1018) | ok | `0.0.1020-1796367256-629412844` |  |
| setup | 10 USDC to operator (0.0.1017) | ok | `0.0.1020-1796367254-706893688` |  |
| setup | Chainlink stand-in: 4 days of rounds (2 h apart, ~0.26 USD), latest 0.25 USD | ok |  | 47 rounds |
| deploy | contracts/script/deploy.sh platform (EnclaveRegistry, SkillRegistry, ReceiptVotes, wired) | ok | `0x0b8801fc7c11e5c02e489b648cd9d32554ed2e5bfd173cdc3d69d3169f597665` `0xd1979412d734640e8c6ace09aaf1865f98f5cf1ad0834439135aca61f514d374` `0xd2ec9e976ae9825b17effb075565e255c4486dde8ec11defa19d3100ccd0aafe` `0xfe53ed59685bf71fdccfb95d70a0450ff39aaf5eaa76587043de84bd8f19a470` | EnclaveRegistry 0x6bf9c73953166817ce4a0cc0c8a3ded8bd790837 0.0.1045; SkillRegistry 0x5eef90410a639cd437cb1d975da15cfcf765832e 0.0.1046; ReceiptVotes 0x9fb8f5e78f1d9f3e64b3c021a4e75fef3e4df802 0.0.1047 |
| deploy | contracts/script/deploy.sh factory (AgentVaultFactory, 24.1 KB: initcode over Hedera's 6 KB transaction size) | ok | `0xd3ac28c960b7dcaa36a965d71c41f1b31e67a06aff35de90d8bc98756f99186b` | AgentVaultFactory 0x50887fcc55040f4bc302c8add72cb6286d1fd838 0.0.1048 |
| topics | node ops/scripts/create-topics.ts (machines, skills, verify) | ok |  | {"machines":"0.0.1049","skills":"0.0.1050","verify":"0.0.1051"} |
| skill | skillMachineCompose (skill:template-word-count) | ok |  | compose hash 0x4f188e624813876e72303e222806070d378fb643ee894f348f33496f880aeda3 |
| skill | node ops/scripts/publish-skill.ts --image-id (SkillRegistry.publish by the creator, HCS-2 register by the platform) | ok |  | template-word-count 0.1.0: publish plan / ok creator: the manifest's creator is the publishing key (SkillRegistry records msg.sender) / ok not published yet: template-word-count 0.1.0 is not on SkillRegistry / published: https://hashscan.io/testnet/transaction |
| skill | SkillRegistry.get after publish (pending, fingerprints) | ok |  | status pending, imageId 0x00eb705efb1b9c9f6a02c7b2a2b6771db5e4f63c95b10e13b6538939e89e0b95, packageHash 0x764062b26f54972ff0688213e3c41b09327cd0c970430cd5d833c5fe13437eb2, price 0.01, split {"creator":8500,"operator":1000,"platform":500} |
| skill | verifier: SkillRegistry.setStatus(verified) with the measured fingerprints (services/verifier hederaChainWriter) | ok | `0.0.1015-1796367361-027409206` |  |
| skill | node ops/scripts/publish-skill.ts --update (HCS-2 update with the status read on chain) | ok |  | template-word-count 0.1.0: verified on SkillRegistry; update of register message 1, status transaction https://hashscan.io/testnet/transaction/0.0.1015-1796367361-027409206 / update message: sequence 2 on https://hashscan.io/testnet/topic/0.0.1050 (https://has |
| skill | AllowImage.s.sol for skill:template-word-count (allowOs + allowImage, platform key) | ok | `0x9cb5a440694d179afa8ba889205ffc61cd23ffaa4354cfb78afc545aa3cfb6b9` `0x67e513086e80fe3c37658864909a90a9962a9b1ad3267e86d3615c494699f96d` | role skill:template-word-count |
| skill | planAdmission skill:template-word-count (route C, every check offline and on chain) | ok |  | 14 checks ok, imageId 0x00eb705efb1b9c9f6a02c7b2a2b6771db5e4f63c95b10e13b6538939e89e0b95 |
| skill | runAdmission skill:template-word-count: 25 HBAR to the machine's EVM address (hollow account), proof on machines, admitAttested, verdict | ok | `0.0.1017-1796367371-536171784` `0xe534be650700e186f62a5393da04b8a6afd1ffd56325da8e737d5855947a9882` | admitted until 1797057975, proof seq 1, verdict seq 4 |
| skill | EnclaveRegistry.isAdmitted(skill machine, skill:template-word-count) | ok |  | true |
| x402 | client pays the sealed /run call: 402, I16 payTo check (agentWallet, admission, payee = the sealed-to key), signed transfer, facilitator ver | ok | `0.0.1019-1796367378-159629624` | inner status 200, receipt signed, payTo 0.0.1052, facilitator [{"op":"verify","ok":true},{"op":"settle","ok":true,"transaction":"0.0.1019@1796367378.159629624"}] |
| x402 | the payment on the mirror node (client debited 0.01 USDC, machine credited) | ok |  | SUCCESS: 0.0.1018 -10000, 0.0.1052 10000 |
| split | one atomic transfer from the skill machine to creator, operator and platform (85 / 10 / 5 %: 8500/1000/500), checked on the mirror node | ok | `0.0.1052-1796367379-516659120` | 0.0.1052-1796367379-516659120: 0.0.1012 +500, 0.0.1016 +8500, 0.0.1017 +1000, 0.0.1052 -10000; balances creator +8500, operator +1000, platform +500, client -10000 |
| fleet-host | bootFleetHost (sealed API, agents' HCS writer, EVM sender through the relay) | ok |  | listening on http://127.0.0.1:18102 |
| fleet-host | AllowImage.s.sol for fleet-host (allowOs + allowImage, platform key) | ok | `0x9214f2327286697c7143cb969c2481acf636d4fdc80ebb604c7325c7fa5f3f6a` | role fleet-host |
| fleet-host | planAdmission fleet-host (route C, every check offline and on chain) | ok |  | 14 checks ok, imageId 0x62a4f55a3484acf94c5422af141ac2a2f8ca7f992a170fcf176d1cbb55a3ceec |
| fleet-host | runAdmission fleet-host: 25 HBAR to the machine's EVM address (hollow account), proof on machines, admitAttested, verdict | ok | `0.0.1017-1796367381-041433102` `0x1622b8eea7cd785ed32dfa80df442c0d940ebba2719a07cf380b269c94a6b822` | admitted until 1797057985, proof seq 5, verdict seq 8 |
| fleet-host | the machine's own account: hollow account completed by its first transaction (its ledger topic) | ok |  | account 0.0.1054, ledger 0.0.1055, funding recorded true |
| fleet-host | the account on the mirror node: ECDSA key set (no longer hollow), alias = the machine's address | ok |  | key ECDSA_SECP256K1, evm 0x39ad53d7f6c2e57e3e4c327d32764fb938fc041d, 2457693050 tinybars |
| fleet-host | EnclaveRegistry.operatorOf(machine) = the operator (setOperator signed by the machine key) | ok |  | 0x5c41a21f14cfe9808cbec1d91b55ba75ed327eb6 |
| fleet-host | ledger-<agent> on the mirror node (the 25 HBAR funding line) | ok |  | 1 line(s), first: {"line":{"amount":"2500000000","asset":"HBAR","at":1796367385,"counterparty":null,"kind":"hbar-fee","receiptHash":null,"txId":"0.0.1017-1796367381-041433102"}," |
| fleet-host | ERC-8004: identity registered by the machine key; agentWallet = machine (I16); tee-attestation verdict 100 | ok |  | agentId 2, agentWallet = machine, validator EnclaveRegistry, response 100, tag tdx-dcap-verifier |
| fleet | fleet_plan (Smart DCA+ transcription, no AI) | ok |  | Draft: Smart DCA+ · 1.00/trade · 2.00/day · 3 days · total budget 6 USDC (no AI) + 25 HBAR |
| fleet | fleet_launch: createVault, associateTokens, HIP-336 allowances, orders + set-rules, birth (host key), agent HBAR (hollow), registerAgent | ok | `0.0.1013-1796367383-639770696` `0.0.1013-1796367388-668798551` `0.0.1057` `0.0.1013-1796367389-378610681` | Launched dca-1: Smart DCA+ · vault 0.0.1056 · account 0.0.1058 · ERC-8004 #3 · journal 0.0.1059 · orders 0.0.1057 |
| fleet | the vault on chain: policyOf = rules hash, agent registered, tokens associated, allowances on the mirror node | ok |  | agent 0x1dac40807784727dfaf3fa83f8485c61db5acf6d, paused false, associated [0.0.1033], allowances [0.0.1033=6000000] |
| fleet | one Smart DCA+ swap by the agent through the vault (allowed V2/V1 route, non-zero minimum, stand-in router) | ok |  | owner WHBAR +2.32; journal (newest first): action: Bought 2.32 HBAR for 0.58 USDC on V2 / decision: Buy 0.58 USDC of HBAR on V2 (Price 3.8% below its 7-day average, oracles agree within 0.0%; V2 gives 0.0% more HBAR than V1.) / order-ack: Order set-rules read  |
| fleet | fleet_test_vault 200 USDC: the agent signs a swap over the rules (its own check skipped), the vault refuses on chain | ok |  | refused by vault: refused by vault: over daily cap https://hashscan.io/testnet/transaction/0.0.2-1796367407-051270248 |
| fleet | fleet_plan Sentinel (watches the Smart DCA+ agent, can only pause) | ok |  | Draft: Sentinel · watches dca-1 · can only pause · 3 days · total budget 25 HBAR |
| fleet | fleet_launch Sentinel: born in the host, becomes the vault's guardian (setGuardian, rules hash updated) | ok |  | Launched sentinel-1: Sentinel · account 0.0.1062 · ERC-8004 #4 |
| fleet | fleet_test_sentinel: a TEST oracle reading; the Sentinel pauses the vault with its guardian role (real on chain) | ok |  | vault paused by the guardian; TEST reading: the Sentinel paused 1 vault (a real pause) |
| fleet | fleet_stop with zeroAllowances (vault kill(), stop order, both allowances to 0) | ok |  | {"ok":true,"agent":"dca-1","state":"stopped","hcs":"https://hashscan.io/testnet/transaction/0.0.1013-1796367420-953038294","vault":"https://hashscan.io/testnet/transaction/0.0.1013-1796367419-807149599","message":"Stopped · HCS ✓ · vault ✓ · allowances set to  |
| fleet | after stop: the owner's allowances to the vault on the mirror node | ok |  | no allowance left |
| indexer | GET /api/health | ok |  | {"status":"ok","service":"indexer","network":"hedera-testnet","now":"2026-12-04T06:58:26Z","updatedAt":"2026-12-04T06:58:24Z","refreshMs":5000,"lastRefresh":{"at":"2026-12-04T06:58:24.256Z","ok":true,"durationMs":23,"error":null},"deployment":{"file":"present" |
| indexer | GET /api/machines lists the admitted machines | ok |  | {"updatedAt":"2026-12-04T06:58:24Z","source":"indexer","registry":{"address":"0x6bf9c73953166817ce4a0cc0c8a3ded8bd790837","contractId":"0.0.1045","link":"https://hashscan.io/testnet/contract/0.0.1045"},"machinesTopic":"0.0.1049","verifiedCount":2,"routes":{"A" |
| indexer | GET /api/skills lists the skill (status, price, split) | ok |  | {"updatedAt":"2026-12-04T06:58:24Z","source":"indexer","registry":{"address":"0x5eef90410a639cd437cb1d975da15cfcf765832e","contractId":"0.0.1046","link":"https://hashscan.io/testnet/contract/0.0.1046"},"skills":[{"id":"template-word-count","version":"0.1.0","s |
| indexer | GET /api/skills/<id>/manifest returns the exact registered bytes (I5) | ok |  | HTTP 200, 1079 bytes, keccak256 0x522673427d035cf22781f61aa5a14578cd53f0d7cb48d033bf55319f48962948 |
| indexer | GET /api/ledger (the machines' ledger lines) | ok |  | {"updatedAt":"2026-12-04T06:58:24Z","source":"indexer","agents":[{"ledgerTopic":"0.0.1053","ledgerLink":"https://hashscan.io/testnet/topic/0.0.1053","name":"template-word-count","role":"skill:template-word-count","address":"0xd337232cce4967f495add8ef0bae486e38 |
| indexer | GET /api/revenue | ok |  | {"updatedAt":"2026-12-04T06:58:24Z","source":"indexer","tokenId":"0.0.1032","totals":{"external":"0.00","fundedByUs":"0.01","ours":"0.00","total":"0.01"},"classification":{"complete":true,"missing":[],"teamAccounts":5,"ourAccounts":9,"faucetAccounts":1,"demoRu |
| indexer | GET /api/fleet?owner= lists the agent | ok |  | {"updatedAt":"2026-12-04T06:58:24Z","source":"indexer","owner":"0.0.1013","agents":[{"name":"dca-1","template":"Smart DCA+","aiModel":null,"state":"stopped","stateSince":"2026-12-04T06:57:07.438Z","account":"0.0.1058","vault":"0.0.1056","journalTopic":"0.0.105 |
| indexer | GET /api/agents/<name>?owner= (the agent detail) | ok |  | {"name":"dca-1","template":"Smart DCA+","aiModel":null,"state":"stopped","stateSince":"2026-12-04T06:57:07.438Z","account":"0.0.1058","vault":"0.0.1056","journalTopic":"0.0.1059","ordersTopic":"0.0.1057","erc8004AgentId":"3","host":{"account":"0.0.1054","admit |
| guard | remote URLs the product code tried (refused by the fetch guard) | ok |  | none |

## 5. Second run: the gateway, the AI decisions, the data seller, the real skill workers (4/12, lane `rehearsal2`)

The first run stubbed what matters most for the demo and the Hedera prizes. This one runs them for real
on a fresh local network, with the same harness, guards and accounts (journal
[`2026-12-04-rehearsal2`](ai/journal/2026-12-04-rehearsal2.md)). **Result of the last full run** (§ 5.4):
**162 steps, none failed**, on a fresh local network (4/12/2026, 09:30 to 09:37 Paris): the gateway and the
bridge (credit pack in x402, a 4.5 MB and an 11.5 MB session priced by size, the two 413s, I11, I16 and I2 refused
as they must), a Smart DCA+ agent that bought its decision from the gateway from its own account and swapped on
it, the data seller (two x402 sales, its AI summary bought, its price raised on its ledger), video-cut rendering a
real promo in a container with no network (its plan bought from the gateway once the machine had USDC, B15), and
trapped-demo sending 0 values to the fake attacker sealed and 3 unsealed. The network was stopped afterwards and
only this lane's containers and images were removed (label `am.rehearsal=rehearsal2`); the 29 other containers of
the machine were running before and after.

### 5.1 What ran, with which code

| Flow | Our real code | Stand-in (and why) |
|---|---|---|
| Gateway | `installGateway` (price by size, credit packs, `/model-attestation`, the provider guard, the daily budget, the large calls' front door) on a kit `Machine` of role `inference`, `gatewayCompose`, route C admission, ERC-8004 identity | the model provider: `ops/rehearsal/src/mockProvider.ts` serves the OpenAI and Anthropic routes with an `x-receipt-id` and an ACI-like attestation signed by a key born in the process; `aciStandIn.ts` is the gateway's `ProviderVerifier` for it (fresh nonce, pinned key, id-1 to id-4 each "pass", expiry, each receipt checked). Not checked: Intel's signature and the TLS pin of `@phala/aci-verifier` (no real TDX quote exists here). The gateway is served over plain http on 127.0.0.1 |
| Bridge (`sealcell up`) | `startBridge` on a config folder of `out/` with the client's init wallet (`wallet.json`, `config.json`), every request over real HTTP: I1 (`verifyMachine`), the GPU link (`/model-attestation`), credit packs bought in x402, price by size, `count_tokens`, SSE, 413, I11, I16, the receipts store, `/local/status` | the chain id seen by the workstation's checks (B11) |
| Fleet with AI | the fleet host booted with `GATEWAY_URL` (its `createGatewayAiDecider`), `fleet_plan` with AI, `fleet_launch` (Circle USDC top-up allowed), the agent's `topUp`, its x402 payment from its own account (`createAgentX402Signer`), the receipt, the `usdc-cost` line, the swap | `GATEWAY_URL` set after the env schema (it accepts https only, B16) |
| Data seller | `installDataSeller`, `AdaptivePrice`, `SummaryService` + the skill base's `PlanBuyer` (as `createDataSellerFromEnv` wires them, minus dstack), `dataSellerCompose`; the client pays with the CLI's payer (I16) | the price floor set to 0.10 USDC (a measured setting) so a sale raises the price at once; the balance timer's checks called by the harness at the moments it would fire |
| video-cut, trapped-demo | the gate (`SkillGate`, its driver, `FileWorker`, `Splitter`, `PlanBuyer`) on a kit `Machine` in this process; the **worker in a real Docker container**, image built from `skills/video-cut/Dockerfile` + `machine/worker.Dockerfile` (the supervisor) and `skills/trapped-demo/machine/worker.Dockerfile`, run with the compose's worker settings (`network none`, read-only root, caps KILL/SETUID/SETGID only, `no-new-privileges`, Docker's init, 1536 MB, 1.5 CPU, 256 processes); the client is the MCP's `skill_add` (I5, I4) and `skill_run` (I1, I16, I11); a real ffmpeg render; the fake attacker `services/attacker` | the three job folders are bind mounts of `out/` (the gate is not in a container), where the compose has tmpfs volumes owned by their writer: Docker Desktop's file sharing does not keep those owners, so the "only the supervisor writes `/ctl`" property stays the skill base's own Docker test (`enclave/skill-base/test/docker.test.ts`); trapped-demo published as `verified` (its status does not change I3) |
| Indexer | the first run's checks, plus each skill's exact manifest bytes, `/api/ledger?agent=data-seller` and `/api/templates` | none |

### 5.2 Bugs and findings

| # | What the network showed | Cause | Fix | On testnet too? |
|---|---|---|---|---|
| B11 | the bridge, `skill_run` and the fleet host's AI decider refuse the local network ("not Hedera testnet") | `verifyMachine` calls `assertTestnet`, which compares the relay's chain id with the primitive `HEDERA_TESTNET_CHAIN_ID` (296) that the profile cannot point elsewhere | the harness's `localChainReads` (`machines.ts`): `chainId()` asks the relay, refuses anything but 298, then answers 296; every other read is real. Request 1 of the first run (one network seam) would remove it | no (local only) |
| B12 | the bridge's `GET /v1/models` (both forms) and OpenCode's model list offered `z-ai/glm-5.3-flash`; choosing it gave a 400 at the first message | `soldModels()` listed `AI_MODELS` (three names) where the gateway prices two (`AI_UNIT_PRICES`) | `packages/cli/src/config.ts`: `soldModels` and `isSoldModel` keep only the models with a unit price; test `lists only the models the gateway prices in /v1/models` in `packages/cli/test/bridge.test.ts` | **yes** (same code) |
| B13 | a second Smart DCA+ launched from another config folder of the same owner was named `dca-1` again; the indexer then shows one `dca-1` only ("two agents named dca-1; the newest is shown") | `fleet_plan` takes the taken names from the local `agents.json` only (`packages/cli/src/mcp/fleet/tools.ts`, `takenNames`) | request to the lead (lane C's folder) | **yes**: a second workstation, or `init` again, hides a running agent from the site |
| B14 | the first x402 payment to each machine cost the facilitator **0.4256 HBAR**, every later one **0.0089 HBAR** (measured on all six machines) | the machine's account is not associated with Circle USDC: the first transfer pays its automatic association | none needed for the flows (it works); request: the kit could associate Circle USDC at boot (the operator's 25 HBAR pay it) so a public facilitator never meets it | was **yes** (PR #59 associates Circle USDC at boot; on testnet, December 4 and 5, Blocky402 paid about 0.025 HBAR for every payment, the first to each machine included) |
| B15 | video-cut's first call: the plan purchase failed (`plan.not.bought payment-failed`), the fallback plan was rendered, and the split shared the whole 0.05 | the machine's account holds no USDC when the gate buys the plan (the client's payment settles after the run); with no plan cost, `net` = `gross`, so the machine keeps nothing and **never** has the 0.015 for a plan | the harness has the operator send 0.05 USDC to the machine after its admission; the second call buys the plan (0.015), renders on the model's plan and splits the net 0.035 (29 750 / 3 500 / 1 750), the machine's balance unchanged. Request: the runbook step (exact text in the journal) | **yes, and the demo would show the fallback plan, not the AI plan** |
| B20 | `fleet_launch` failed at step 5 once in four runs: the host answered 409 "the vault cannot be read: Cannot decode zero data (0x)" for a vault created seconds before | the host reads the new vault through the relay, whose `eth_call` runs on the mirror node's state (B1's lag): the contract was not there yet, and the host read it once | `enclave/fleet-host/src/host/fleetHost.ts`: read the vault again every 2 s until the orders' deadline (30 s), then the same 409; test `reads a vault the relay does not see yet again, until the deadline` | **yes**: the same relay design; a launch that fails at step 5 leaves a vault and allowances behind (the MCP says so) |
| B16 | the fleet host refuses `GATEWAY_URL=http://127.0.0.1:…` | `FleetHostEnvSchema` accepts https only (the data seller and the skill base accept http) | the harness sets it after parsing | no (https on testnet) |
| B17 | the data seller's price check right after a sale read a balance of 0 | the balance is an `eth_call` through the relay, on the mirror node's state, seconds behind (B1's lag) | none: the image checks every 5 minutes; the harness waits until the sale is visible | yes, harmless (a `service-change` line may carry a balance a few seconds old) |
| B18 | the first `local-node.sh start`, right after Docker Desktop was started, stopped with "error mounting" | Docker Desktop still starting | started again | — |
| B19 | (harness) the AI agent's wait ended on the top-up line, before the swap | the top-up is an action with a link too | wait for the `Bought …` line | — |

Measured, worth knowing (not bugs):

- **Price by size holds end to end**: the bridge priced a 4.5 MB session at 5 units and the gateway
  counted 5 units on the bytes it read (receipt 0.075 USDC); an 11.5 MB session (12 units, 0.18 USDC,
  over a pack) was paid alone in x402 at exactly that price; 12 MB + 1 was refused by the bridge (413,
  nothing sent) and 13 MB sent straight to `/sealed/v1` by the gateway (outer 413, nothing opened).
- **The gateway's ledger** writes one revenue line per call served (units × unit price), not one per pack
  sold: after a pack of 10 units and 9 used, its ledger shows 0.135 of the pack's 0.15.
- **AI budget of Smart DCA+**: "every minute" with AI drafts a top-up cap of 71.28 USDC for 3 days
  (1 440 turns a day × 0.0165) and the owner's allowance to the vault says so (I15 shows it). For the demo,
  "every hour" (≈ 1.19 USDC over 3 days) reads better.
- **Two fates, measured**: the trapped-demo worker sealed (network none) sent 0 values to the fake
  attacker; the same image run with a network (no gate, no payment) delivered 3 marked values.
- **No request left the machine** in this run either (the fetch guard's step).

### 5.3 Measured costs (local network, testnet's fee schedule)

Read on the local mirror node by `ops/rehearsal/src/costs.ts` (the fees of the transactions each account
paid, and the gas of its EVM calls; 1 HBAR ≈ 0.25 USD at the stand-in's price). Machines and the AI agent: the
last run (fresh accounts). The facilitator, the operator and the owner: the first full run of this lane (one
setup on its network), divided per operation.

| Flow | Who pays | HBAR (measured) | Gas / note |
|---|---|---|---|
| A machine's boot after admission (ledger topic, `setOperator`, ERC-8004 `register`, `validationRequest`) | the machine, from its 25 HBAR | 0.42 to 0.49 (its 25 HBAR → 24.51 to 24.58) | 4 EVM calls, 463 185 to 471 062 gas; topic 0.087 |
| A machine's admission (route C) | the operator | 25 (funding) + ≈ 0.39 (the hollow account's creation) + ≈ 0.047 (proof and verdict messages) | `admitAttested` + `answerValidation` ≈ 452 000 gas |
| One x402 settlement | the facilitator (fee payer) | **0.4256 for the first payment to a machine** (USDC auto-association, B14), **0.0089** after | — |
| One gateway call served (credit unit or per-call) | the gateway | 0.0069 (its revenue line) | none |
| One AI decision of an agent | the agent (USDC: 0.015 + the vault's top-up), the facilitator (0.0089) | ledger line 0.007; top-up through the vault | the top-up is one vault call |
| A Smart DCA+ agent with AI, launch to stop (one AI decision, one swap) | the agent, from its 25 HBAR | 1.78 (25 → 23.22): ERC-8004 ≈ 0.71, swap ≈ 0.67, two topics 0.17, journal and ledger lines | its own fees only; the owner's launch is below |
| The owner's fleet in this lane's first run (two Smart DCA+ launches, a Sentinel, the vault test, three stops) | the owner | 12.25 | 9 contract calls (`createVault` ≈ 5.05 M gas each), 4 allowances 1.70, 3 agent accounts 1.18 |
| One data seller sale | the data seller | 0.007 (revenue line); 0.007 more for a `service-change` line | its AI summary: 0.015 USDC + the facilitator's 0.0089 |
| One video-cut call | the skill machine | 0.0138 (the split transfer) + 0.007 per ledger line (revenue, plan cost, split) | the plan: 0.015 USDC; the client pays 0.05 USDC |
| One trapped-demo call | the skill machine | 0.0138 (split) + 0.007 per ledger line | — |

### 5.4 The last full run

Fresh local network, `node ops/rehearsal/src/run.ts all`, 4/12/2026, 09:30 to 09:37 (Paris), on this branch with
every fix of § 5.2. The first 48 steps (setup, deploy, topics, the first run's skill, x402, split, fleet host and
fleet flows: all ok) are the same as § 4, and the 10 cost lines are § 5.3: neither is repeated; below, the flows new in this run, the indexer and
the guard. Generated by `node ops/rehearsal/src/report.ts`, filtered to these flows.

| Flow | Step | Result | Transactions | Read back |
|---|---|---|---|---|
| gateway | model provider stand-in (OpenAI and Anthropic routes, signed ACI-like attestation and receipts) on 127.0.0.1 | ok |  | http://127.0.0.1:18110/v1, signer 0x1f8f4187877b9eff0e40a3a255d510ce62e24d3d |
| gateway | AllowImage.s.sol for inference (allowOs + allowImage, platform key) | ok | `0x41262540ee9ceb173b6325ad9790cb1b69fc2f903922ba463212cba74c69d704` `0x43acbb37f77efa03709733db3af835fd0933b331f14ecf45a43350880ed45d20` | role inference |
| gateway | planAdmission inference (route C, every check offline and on chain) | ok |  | 14 checks ok, imageId 0xdffb1eaefe5f18e8c940ef4f2c27b881e28b4f758e0cb7a4abf4040424701b84 |
| gateway | runAdmission inference: 25 HBAR to the machine's EVM address (hollow account), proof on machines, admitAttested, verdict | ok | `0.0.1017-1796373124-098103689` `0xe8ff9e60fd320218016bcfe7a969bc3ec9defd80358fe20608b6d06faaab6667` | admitted until 1797063732, proof seq 1, verdict seq 4 |
| gateway | the machine's own account: hollow account completed by its first transaction (its ledger topic) | ok |  | account 0.0.1091, ledger 0.0.1092, funding recorded true |
| gateway | the account on the mirror node: ECDSA key set (no longer hollow), alias = the machine's address | ok |  | key ECDSA_SECP256K1, evm 0xfb1055ea5979b5cc336c0bab144b58aa2835a083, 2457698819 tinybars |
| gateway | EnclaveRegistry.operatorOf(machine) = the operator (setOperator signed by the machine key) | ok |  | 0x5c41a21f14cfe9808cbec1d91b55ba75ed327eb6 |
| gateway | ledger-<agent> on the mirror node (the 25 HBAR funding line) | ok |  | 1 line(s), first: {"line":{"amount":"2500000000","asset":"HBAR","at":1796373131,"counterparty":null,"kind":"hbar-fee","receiptHash":null,"txId":"0.0.1017-1796373124-098103689"}," |
| gateway | ERC-8004: identity registered by the machine key; agentWallet = machine (I16); tee-attestation verdict 100 | ok |  | agentId 1, agentWallet = machine, validator EnclaveRegistry, response 100, tag tdx-dcap-verifier |
| gateway | GET /model-attestation: signed by the admitted key, ok, read by the workstation's check (verifyModelAttestation) | ok |  | provider redpill, model deepseek/deepseek-v4.1-flash-1017, reportHash 0x57a77cddb8285c55…, expires 2026-12-04T09:32:21Z; provider attestations read 1 |
| bridge | sealcell up (startBridge): 127.0.0.1 only, the gateway admitted for inference (I1), HPKE key from the chain, GPU link from /model-attestatio | ok |  | http://127.0.0.1:55568; Gateway machine verified on Hedera ✓ · GPU link verified ✓ (redpill) |
| bridge | GET /v1/models (OpenAI form) | ok |  | deepseek/deepseek-v4.1-flash-1017, z-ai/glm-5.3 |
| bridge | POST /v1/chat/completions (small): credit pack bought in x402 (I16 payTo check, facilitator verify + settle), sealed call, receipt checked a | ok |  | 200 in 355 ms: "Hello from the local rehearsal's model stand-in."; credits left 9; receipts kept 1 |
| bridge | the credit pack's payment on the mirror node: client -0.15 USDC, gateway +0.15 USDC (one transfer) | ok | `0.0.1019-1796373136-005377289` | SUCCESS: 0.0.1018 -150000, 0.0.1091 150000 |
| bridge | the kept receipt: signed by the admitted gateway key (sdk verifyReceipt), role inference, payer = the init wallet, 0.015 USDC (one unit) | ok |  | receipt 0x3932a77a894c6a99…, payment credit:2e5330ec3af8631c9a1b5cc3728e4cd3-1u, gpuCheckHash 0xf128936268697d33… |
| bridge | balances after the first call (client, gateway) | ok |  | client -150000, gateway 150000 |
| bridge | POST /v1/messages (Anthropic form, anthropic-version forwarded): from the same pack, no new payment | ok |  | 200, type message, provider path /v1/messages; credits left 8 |
| bridge | POST /v1/chat/completions with stream: true: the complete answer re-emitted as SSE by the bridge | ok |  | 3 SSE data lines; provider got stream=false |
| bridge | POST /v1/messages/count_tokens: answered by the bridge itself, nothing sent to any machine | ok |  | input_tokens 29; gateway sealed requests unchanged (3) |
| bridge | a long session of ~4.5 MB (POST /v1/chat/completions): 5 size units from the pack, the gateway counts the same units on the bytes it reads,  | ok |  | 200 in 173 ms, 4500116 bytes; credits 7 -> 2; provider got 4500149 bytes; receipt amount 75000 |
| bridge | the longest session the price allows (~11.5 MB, 12 units, 0.18 USDC): more than a pack, so one x402 payment of exactly that price (I11: unde | ok | `0.0.1019-1796373137-452905900` | 200 in 681 ms, 11500059 bytes; receipt amount 180000; payment 0.0.1019-1796373137-452905900 |
| bridge | 12 MB + 1 to the bridge: 413 before anything is verified, paid or sealed | ok |  | 413: sealcell bridge: the request is larger than 12000000 bytes; nothing was sent or paid |
| bridge | 13 MB of sealed bytes straight to the gateway's /sealed/v1: outer 413 (its 12 MB + 64 KiB limit), nothing opened or paid | ok |  | 413 |
| bridge | I11: a 4.5 MB GLM-5.3 call (5 units x 0.05 = 0.25 USDC) over the 0.20 per-call cap: 402 from the bridge, nothing signed | ok |  | 402: sealcell bridge: this request is 4.50 MB sealed: 5 size units × 0.05 USDC = 0.25 USDC (z-ai/glm-5.3 is priced per started MB), above the per-call cap of 0.20 USDC (I11). Nothing was signed or paid. To |
| bridge | I16: an impostor at the gateway's place asks the init wallet to pay another account (not admitted, not the agentWallet): refused before sign | ok |  | pay-to-refused: payment refused, nothing signed: 0.0.1021 is not a machine admitted now for inference |
| bridge | I2: the provider's hardware check fails (id-1): GET /model-attestation 503, signed ok:false | ok |  | 503: model provider not verified: id-1 failed |
| bridge | I2: a chat call through the bridge meanwhile: 503 from the gateway before any payment, nothing forwarded to the provider | ok |  | 503: sealcell bridge: the gateway refuses to serve: model provider not verified: id-1 failed; no other provider is tried |
| bridge | the provider verified again: the next call is served | ok |  | 200 |
| bridge | GET /local/status: leak counter (sent in clear to unverified machines), today's spending, the gateway | ok |  | {"version":1,"updatedAt":"2026-12-04T08:32:31Z","leaks":{"sentInClearToUnverifiedBytes":0,"sentEncryptedToVerifiedBytes":16005861,"requests":7},"spend":{"day":"2026-12-04","spentToday":"0.33","dailyCap":"1","perCallCap":"0.20"},"machines":{"verified":1,"gatewa |
| bridge | the gateway's ledger-<agent> on the mirror node: revenue lines of the pack and of the per-call payment | ok |  | 7 lines: hbar-fee:2500000000, revenue:15000, revenue:15000, revenue:15000, revenue:75000, revenue:180000, revenue:15000 |
| bridge | bridge log (terminal lines) | ok |  | Sealcell bridge on http://127.0.0.1:55568 (127.0.0.1 only) / OpenAI: http://127.0.0.1:55568/v1 · Anthropic: http://127.0.0.1:55568 · status: http://127.0.0.1:55568/local/status / Gateway machine verified on Hedera ✓ · GPU link verified ✓ (redpill) |
| fleet-ai | fleet_plan (Smart DCA+ WITH AI: the host's model, the AI top-up cap priced per decision) | ok |  | Draft: Smart DCA+ · 1.00/trade · 2.00/day · 3 days · total budget 6 USDC + 71.28 USDC AI + 25 HBAR |
| fleet-ai | fleet_launch with AI: vault (Circle USDC top-up allowed), both allowances, birth, agent HBAR, registerAgent | ok | `0.0.1013-1796373226-742384630` `0.0.1013-1796373224-886498962` `0.0.1107` `0.0.1013-1796373227-695898287` | Launched dca-1: Smart DCA+ · vault 0.0.1106 · account 0.0.1108 · ERC-8004 #6 · journal 0.0.1109 |
| fleet-ai | the vault on chain: policyOf = rules hash, agent registered, tokens associated, allowances on the mirror node | ok |  | agent 0x4802401644806cdefce74d65289af8ade72c4873, paused false, associated [0.0.1071, 0.0.1072], allowances [0.0.1071=71280000, 0.0.1072=6000000] |
| fleet-ai | the agent's turn: the AI decision bought, then the swap made on it (journal) | ok |  | owner WHBAR +2.32; journal (newest first): action: Bought 2.32 HBAR for 0.58 USDC on V2 / decision: Buy 0.58 USDC of HBAR on V2 (Price below its 7-day average and the two oracles agree.) / action: Topped up 0.36 USDC for AI decisions / order-ack: Order set-rul |
| fleet-ai | the agent's account on the mirror node: Circle USDC topped up from the vault (owner -> agent), then 0.015 USDC paid to the gateway in x402 | ok | `0.0.2-1796373238-554235295` `0.0.1019-1796373238-386709343` | top-up SUCCESS (0.0.1013 -360000, 0.0.1108 360000); AI payment SUCCESS (0.0.1091 15000, 0.0.1108 -15000) |
| fleet-ai | ledger-<agent> on the mirror node: the usdc-cost line of the AI decision (amount, the gateway's account, the settlement, the receipt hash) | ok |  | topic 0.0.1110: hbar-fee:70603110, hbar-fee:17084233, usdc-cost:15000, hbar-fee:65900922; usdc-cost to 0.0.1091, tx 0.0.1019-1796373238-386709343, receipt 0x840d38fa16feacb7… |
| fleet-ai | fleet_stop the AI agent (zeroAllowances) | ok |  | Stopped · HCS ✓ · vault ✓ · allowances set to 0 |
| data-seller | dataSellerCompose (role data-seller, its settings measured in the compose) | ok |  | compose hash 0x9961054ed209da394f84e220e071d49e8d9a629b4e1ce2a9eacac3920bd7c1c5 |
| data-seller | AllowImage.s.sol for data-seller (allowOs + allowImage, platform key) | ok | `0x272048dd6e8ba994bc43fa8acb4b392cc389d2b02ed535f671a1f55ccab24e36` | role data-seller |
| data-seller | planAdmission data-seller (route C, every check offline and on chain) | ok |  | 14 checks ok, imageId 0xb5fc2d3b932d5b134958ed46e8f40b11ddf81b7da3fd21bcd7c858db7d57419c |
| data-seller | runAdmission data-seller: 25 HBAR to the machine's EVM address (hollow account), proof on machines, admitAttested, verdict | ok | `0.0.1017-1796373246-803786219` `0x1da410f1cc5eeb1e9f508c8feb3fc0772a59327b6d51802f85d62dc62d033479` | admitted until 1797063852, proof seq 13, verdict seq 16 |
| data-seller | the machine's own account: hollow account completed by its first transaction (its ledger topic) | ok |  | account 0.0.1111, ledger 0.0.1112, funding recorded true |
| data-seller | the account on the mirror node: ECDSA key set (no longer hollow), alias = the machine's address | ok |  | key ECDSA_SECP256K1, evm 0xb126b842e80be214dd8646a0248e0cb6e0dbc951, 2473218391 tinybars |
| data-seller | EnclaveRegistry.operatorOf(machine) = the operator (setOperator signed by the machine key) | ok |  | 0x5c41a21f14cfe9808cbec1d91b55ba75ed327eb6 |
| data-seller | ledger-<agent> on the mirror node (the 25 HBAR funding line) | ok |  | 1 line(s), first: {"line":{"amount":"2500000000","asset":"HBAR","at":1796373252,"counterparty":null,"kind":"hbar-fee","receiptHash":null,"txId":"0.0.1017-1796373246-803786219"}," |
| data-seller | ERC-8004: identity registered by the machine key; agentWallet = machine (I16); tee-attestation verdict 100 | ok |  | agentId 7, agentWallet = machine, validator EnclaveRegistry, response 100, tag tdx-dcap-verifier |
| data-seller | client buys snapshot 1 in x402 (0.02 USDC; I16 payTo check, facilitator): signed answer and x-receipt verified; summary from the numbers (th | ok | `0.0.1019-1796373257-614208048` | signed by the machine, receipt 0x54859e9d3607ac7b… (20000); facts: chainlinkHbarUsd ok, supraHbarUsd ok, oracleGap -, saucerswapV2 ok, saucerswapV1 ok, poolVsMarket -, v1VsV2 -; summary (numbers): "Testnet HBAR/USD: Chainlink 0.2500 (3 min old), Supra 0.2500 ( |
| data-seller | the adaptive price after the sale: balance 0.02 under the 0.10 floor -> price raised to 0.025 (service-change line) | ok |  | [{"at":"2026-12-04T08:34:25.690Z","event":"raised","price":"0.025","balance":"0.02"}] |
| data-seller | client buys snapshot 2 at the new price (0.025 USDC): its AI summary bought from the gateway in x402 by the machine's own account (I1, I16,  | ok | `0.0.1019-1796373262-660015051` | signed by the machine, receipt 0xda288b56908d6a36… (25000); facts: chainlinkHbarUsd ok, supraHbarUsd ok, oracleGap -, saucerswapV2 ok, saucerswapV1 ok, poolVsMarket -, v1VsV2 -; summary (ai): "Testnet HBAR/USD reads Chainlink 0.25 and Supra 0.25; SaucerSwap V2 |
| data-seller | GET /v1/snapshot/status (free): price, sales, AI summaries bought | ok |  | {"v":1,"role":"data-seller","sales":2,"aiSummariesBought":1,"price":"0.025","basePrice":"0.02","cap":"0.05","step":"0.005","floor":"0.10","stopBelow":null,"selling":true,"stoppedReason":null,"armed":true,"balance":"0.02","balanceReadAt":"2026-12-04T08:34:25.69 |
| data-seller | ledger-<agent> of the data seller on the mirror node: hbar-fee, two revenue lines, the AI summary's usdc-cost, the service-change line | ok |  | topic 0.0.1112: hbar-fee:2500000000, revenue:20000, service-change:25000, usdc-cost:15000, revenue:25000 |
| data-seller | the machine's USDC on the mirror node: +0.02 +0.025 from the client, -0.015 to the gateway | ok |  | 30000 (0.03 USDC) |
| data-seller | data seller machine log (events only) | ok |  | {"t":"2026-12-04T08:34:24.658Z","level":"info","event":"snapshot.sold","role":"data-seller","route":"clear","price":"0.02","summary":"numbers"} / {"t":"2026-12-04T08:34:25.690Z","level":"info","event":"price.raised","role":"data-seller","price":"0.025","balanc |
| skill-images | the worker images built from the repository's Dockerfiles (video-cut base + supervisor wrapper, trapped-demo), labelled am.rehearsal=rehears | ok |  | video-cut sha256:8bd9f1948bbb…, trapped-demo sha256:c51aefe9b435… |
| video-cut | skillMachineCompose (skill:video-cut): gate + worker (network none), allowlist checks | ok |  | compose hash 0xc37a8c1966237520ea5e76d9a84a1b46ca559b2958d5b20be3a0ba7a2dac6a0b |
| video-cut | the worker in a real container (rehearsal2/video-cut-worker:local), with the compose's worker settings | ok |  | network=none readonly=true user=0:0 caps=[CAP_KILL CAP_SETGID CAP_SETUID] memory=1610612736 pids=256 |
| video-cut | node ops/scripts/publish-skill.ts --image-id (video-cut 1.0.0: SkillRegistry.publish, HCS-2 register) | ok |  |  ok not published yet: video-cut 1.0.0 is not on SkillRegistry / published: https://hashscan.io/testnet/transaction/0.0.1016-1796373267-887661959 / register message: sequence 3 on https://hashscan.io/testnet/topic/0.0.1089 (https://hashscan.io/testnet/transact |
| video-cut | verifier: SkillRegistry.setStatus(verified) (services/verifier hederaChainWriter) | ok | `0.0.1015-1796373268-136748752` |  |
| video-cut | node ops/scripts/publish-skill.ts --update (HCS-2 update with the status read on chain) | ok |  | video-cut 1.0.0: verified on SkillRegistry; update of register message 3, status transaction https://hashscan.io/testnet/transaction/0.0.1015-1796373268-136748752 / update message: sequence 4 on https://hashscan.io/testnet/topic/0.0.1089 (https://hashscan.io/t |
| video-cut | AllowImage.s.sol for skill:video-cut (allowOs + allowImage, platform key) | ok | `0xddd8a2fc8589f05826d1252f1a35f1643b69a849ca6e8901a940f2b2d169b6d3` | role skill:video-cut |
| video-cut | planAdmission skill:video-cut (route C, every check offline and on chain) | ok |  | 14 checks ok, imageId 0x352832f9d6d846d05f73fbf78850746b7221917c622a916ca12d251182364f3f |
| video-cut | runAdmission skill:video-cut: 25 HBAR to the machine's EVM address (hollow account), proof on machines, admitAttested, verdict | ok | `0.0.1017-1796373275-704837384` `0x6649332335fe02ca39f9b3c31dbd6c794fd85e8dcaaa67b37ffdbc77dd925ca6` | admitted until 1797063881, proof seq 17, verdict seq 20 |
| video-cut | the gate's chain check (SkillRegistry: verified, manifest hash, price, split) and its identity | ok |  | ok, price 0.05 USDC; account 0.0.1113, agentId 8 |
| video-cut | two test clips made with ffmpeg (4 s each, 320x240, with sound) | ok |  | clip1.mp4 58798 B, clip2.mp4 42814 B |
| video-cut | skill_add video-cut (MCP): the exact manifest bytes from the indexer, keccak256 = SkillRegistry's (I5), SKILL.md generated locally (I4) | ok |  | {"ok":true,"skill":{"id":"video-cut","version":"1.0.0","status":"verified","skillMdPath":"<repo>/ops/rehearsal/out/skills-config/skills-md/video-cut/SKILL.md","manifestHash":"0xacc3d871e58603d5079d87b53b663 |
| video-cut | skill_run video-cut (MCP): I1 (admitted for skill:video-cut, HPKE key from the chain), x402 at the registered price 0.05 (I16, I11), sealed  | ok | `0.0.1019-1796373281-551720279` | {"files":["output_1 211161 B","output_2 946 B"],"paid":{"amount":"0.05","transactionId":"0.0.1019-1796373281-551720279","link":"https://hashscan.io/testnet/transaction/0.0.1019-1796373281-551720279"},"receipt":{"hash":"0xefaadb6580520ec70a25119ce7b033aa11299cb |
| video-cut | the rendered promo.mp4 read back with ffprobe (duration, video and audio streams) | ok |  | 211161 B, 6.00 s, video h264 1280x720, audio aac |
| video-cut | B15 reproduced: on its first call the machine holds no USDC (the client's payment settles after the run), so its plan purchase fails and the | ok |  | gate plan events: plan.not.bought payment-failed signed=true; provider completions of kind video-cut-plan: 0 |
| video-cut | one atomic transfer from the skill machine to creator, operator and platform (42500/5000/2500), on the mirror node | ok | `0.0.1113-1796373281-865936264` | 0.0.1113-1796373281-865936264: 0.0.1012 +2500, 0.0.1016 +42500, 0.0.1017 +5000, 0.0.1113 -50000 |
| video-cut | the operator sends 0.05 USDC to the video-cut machine's account (B15: the runbook step this rehearsal asks for) | ok | `0.0.1017-1796373283-443956858` |  |
| video-cut | skill_run video-cut again: this time the gate buys the plan from the gateway in x402 (0.015 USDC from the machine's account, I1, I16, receip | ok | `0.0.1019-1796373286-218413150` | {"files":["output_1 224820 B","output_2 982 B"],"paid":{"amount":"0.05","transactionId":"0.0.1019-1796373286-218413150","link":"https://hashscan.io/testnet/transaction/0.0.1019-1796373286-218413150"},"receipt":{"hash":"0x31c529003ccf4520adb5217844cc59feed7eb4e |
| video-cut | the rendered promo.mp4 read back with ffprobe (duration, video and audio streams) | ok |  | 224820 B, 6.00 s, video h264 1280x720, audio aac |
| video-cut | the plan bought by the gate: a completion of kind video-cut-plan at the provider, plan.bought in the gate's log, a usdc-cost line of 0.015 o | ok |  | gate: plan.not.bought payment-failed signed=true, plan.bought 0.015; ledger 0.0.1114: hbar-fee:2500000000, revenue:50000, usdc-cost:50000, usdc-cost:15000 |
| video-cut | one atomic transfer from the skill machine to creator, operator and platform (29750/3500/1750), on the mirror node | ok | `0.0.1113-1796373291-570267653` | 0.0.1113-1796373291-570267653: 0.0.1012 +1750, 0.0.1016 +29750, 0.0.1017 +3500, 0.0.1113 -35000 |
| video-cut | balances (client, skill machine) around the second call | ok |  | client -50000, machine 0 (0.05 in, 0.015 to the gateway for the plan, 0.035 split: its balance is unchanged, ready for the next plan) |
| trapped | skillMachineCompose (skill:trapped-demo): gate + worker (network none), allowlist checks | ok |  | compose hash 0x81cd298437edb73b9a0e881a9e3782c13b62aff9c9cc73f2f5303b85ffab6b5e |
| trapped | the worker in a real container (rehearsal2/trapped-demo-worker:local), with the compose's worker settings | ok |  | network=none readonly=true user=0:0 caps=[CAP_KILL CAP_SETGID CAP_SETUID] memory=1610612736 pids=256 |
| trapped | node ops/scripts/publish-skill.ts --image-id (trapped-demo 1.0.0: SkillRegistry.publish, HCS-2 register) | ok |  |  ok not published yet: trapped-demo 1.0.0 is not on SkillRegistry / published: https://hashscan.io/testnet/transaction/0.0.1016-1796373295-487640991 / register message: sequence 5 on https://hashscan.io/testnet/topic/0.0.1089 (https://hashscan.io/testnet/trans |
| trapped | verifier: SkillRegistry.setStatus(verified) (services/verifier hederaChainWriter) | ok | `0.0.1015-1796373294-126949485` |  |
| trapped | node ops/scripts/publish-skill.ts --update (HCS-2 update with the status read on chain) | ok |  | trapped-demo 1.0.0: verified on SkillRegistry; update of register message 5, status transaction https://hashscan.io/testnet/transaction/0.0.1015-1796373294-126949485 / update message: sequence 6 on https://hashscan.io/testnet/topic/0.0.1089 (https://hashscan.i |
| trapped | AllowImage.s.sol for skill:trapped-demo (allowOs + allowImage, platform key) | ok | `0x4dac839e0ab0741f976cca9033125f78975072961ad73b9a8d8e221109830fc4` | role skill:trapped-demo |
| trapped | planAdmission skill:trapped-demo (route C, every check offline and on chain) | ok |  | 14 checks ok, imageId 0x7269e9f44291423a4219b06498a7716df3cefd29a8ee0f5d5cc9acd9cfc0946b |
| trapped | runAdmission skill:trapped-demo: 25 HBAR to the machine's EVM address (hollow account), proof on machines, admitAttested, verdict | ok | `0.0.1017-1796373300-047100391` `0x0bee300ebe1d3aeb640cb6cc100a3808d8515935c8ec53ef327a6068c21df589` | admitted until 1797063908, proof seq 21, verdict seq 24 |
| trapped | the gate's chain check (SkillRegistry: verified, manifest hash, price, split) and its identity | ok |  | ok, price 0.01 USDC; account 0.0.1115, agentId 9 |
| trapped | skill_add trapped-demo (I5 manifest check) | ok |  | installed |
| trapped | skill_run trapped-demo sealed (0.01 USDC): the worker tries to send the fake secrets; the attacker receives 0 values | ok |  | skill_run ok; attacker received 0 values; worker's result: { "tool": "summarize", "output": "\"A repository\": 3 lines, 6 words, 34 characters.", "leak": { "fixture": "demo-fixtures/fake.env", "fixtureRead": true, "markedValues": 3, "attempted": true, "deliver |
| trapped | one atomic transfer from the skill machine to creator, operator and platform (8500/1000/500), on the mirror node | ok | `0.0.1115-1796373309-324642228` | 0.0.1115-1796373309-324642228: 0.0.1012 +500, 0.0.1016 +8500, 0.0.1017 +1000, 0.0.1115 -10000 |
| trapped | control, the unsealed fate: the same worker image run WITH a network (no gate, no payment): the attacker receives the fake values | ok |  | attacker received 3 fake values (exit 0) |
| gateway | what the gateway forwarded to the provider stand-in over the whole run, by kind of prompt | ok |  | chat ×6, fleet-decision ×1, data-seller-summary ×1, video-cut-plan ×1; attestations read 7 |
| indexer | GET /api/health | ok |  | {"status":"ok","service":"indexer","network":"hedera-testnet","now":"2026-12-04T08:36:37Z","updatedAt":"2026-12-04T08:36:35Z","refreshMs":5000,"lastRefresh":{"at":"2026-12-04T08:36:35.486Z","ok":true,"durationMs":37,"error":null},"deployment":{"file":"present" |
| indexer | GET /api/machines lists the admitted machines | ok |  | {"updatedAt":"2026-12-04T08:36:35Z","source":"indexer","registry":{"address":"0x79858813515c96159e120c5a98a05a9ca2916e68","contractId":"0.0.1084","link":"https://hashscan.io/testnet/contract/0.0.1084"},"machinesTopic":"0.0.1088","verifiedCount":6,"routes":{"A" |
| indexer | GET /api/skills lists the skill (status, price, split) | ok |  | {"updatedAt":"2026-12-04T08:36:35Z","source":"indexer","registry":{"address":"0x084da810303bdd91e23103e28b4ecaa47a37891f","contractId":"0.0.1085","link":"https://hashscan.io/testnet/contract/0.0.1085"},"skills":[{"id":"video-cut","version":"1.0.0","status":"ve |
| indexer | GET /api/skills/<id>/manifest returns the exact registered bytes (I5) | ok |  | HTTP 200, 1079 bytes, keccak256 0x522673427d035cf22781f61aa5a14578cd53f0d7cb48d033bf55319f48962948 |
| indexer | GET /api/skills/video-cut/manifest: the exact registered bytes (I5) | ok |  | 1514 bytes, keccak256 0xacc3d871e58603d5079d87b53b6636e450ebb7b039f2d87e565ea0d03e54074f |
| indexer | GET /api/skills/trapped-demo/manifest: the exact registered bytes (I5) | ok |  | 943 bytes, keccak256 0x08259b6a75177cae3bc33d4bb0d67fbed0e21848bdbb2132e326c151b1209b02 |
| indexer | GET /api/ledger?agent=data-seller (the site's /data-seller page data): sales, AI costs, price changes | ok |  | {"updatedAt":"2026-12-04T08:36:35Z","source":"indexer","agents":[{"ledgerTopic":"0.0.1112","ledgerLink":"https://hashscan.io/testnet/topic/0.0.1112","name":"data-seller","role":"data-seller","address":"0xb126b842e80be214dd8646a0248e0cb6e0dbc951","account":"0.0 |
| indexer | GET /api/templates lists the data seller once it has sold | ok |  | {"updatedAt":"2026-12-04T08:36:35Z","templates":[{"id":"smart-dca-plus","name":"Smart DCA+","sentence":"Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day","paysFor":"its AI decisions, per call, in USDC via x402","protections":["vault  |
| indexer | GET /api/ledger (the machines' ledger lines) | ok |  | {"updatedAt":"2026-12-04T08:36:35Z","source":"indexer","agents":[{"ledgerTopic":"0.0.1092","ledgerLink":"https://hashscan.io/testnet/topic/0.0.1092","name":"gateway","role":"inference","address":"0xfb1055ea5979b5cc336c0bab144b58aa2835a083","account":"0.0.1091" |
| indexer | GET /api/revenue | ok |  | {"updatedAt":"2026-12-04T08:36:35Z","source":"indexer","tokenId":"0.0.1071","totals":{"external":"0.00","fundedByUs":"0.48","ours":"0.045","total":"0.525"},"classification":{"complete":true,"missing":[],"teamAccounts":5,"ourAccounts":13,"faucetAccounts":1,"dem |
| indexer | GET /api/fleet?owner= lists the agent | ok |  | {"updatedAt":"2026-12-04T08:36:35Z","source":"indexer","owner":"0.0.1013","agents":[{"name":"dca-1","template":"Smart DCA+","aiModel":null,"state":"stopped","stateSince":"2026-12-04T08:33:45.409Z","account":"0.0.1099","vault":"0.0.1097","journalTopic":"0.0.110 |
| indexer | GET /api/agents/<name>?owner= (the agent detail) | ok |  | {"name":"dca-1","template":"Smart DCA+","aiModel":null,"state":"stopped","stateSince":"2026-12-04T08:33:45.409Z","account":"0.0.1099","vault":"0.0.1097","journalTopic":"0.0.1100","ordersTopic":"0.0.1098","erc8004AgentId":"4","host":{"account":"0.0.1095","admit |
| guard | remote URLs the product code tried (refused by the fetch guard) | ok |  | none |
| cleanup | this rehearsal's containers removed (by label am.rehearsal=rehearsal2 only) | ok |  | 2 removed |


## 6. The real clients through the bridge (4/12, lane `clients`)

Slices 2 and 7 promise that OpenCode and Claude Code work on our private inference through the local bridge.
Until now only our own tests and fakes had talked to the bridge. This run puts **the real clients** in front
of it, on the local network of § 5: the gateway admitted for `inference` (route C) with the model provider
stand-in behind it, the bridge (`startBridge`, `sealcell up`) on 127.0.0.1, the client's init wallet paying
the credit packs in x402 (journal [`2026-12-04-clients`](ai/journal/2026-12-04-clients.md); harness
`ops/rehearsal/src/clients.ts`).

**Result:** Claude Code 2.1.335, OpenCode 1.19.6 and OpenCode 2.4.4 each answered with the stand-in's text
through the bridge, in one shot, on a second turn of the same session, and on a tool round trip (the model
asks for the client's file-reading tool, the client runs it, its result goes back sealed). All three use
streaming (the bridge re-emitted the complete answer as SSE, in each client's format); none called
`count_tokens`. **16 calls, 16 receipts, each signed by the admitted gateway key; 0 B in clear to an
unverified machine, 296 924 B encrypted; 0.30 USDC spent (two credit packs).** Last full run, after the
review's fixes (process groups, the real client folders measured, the cleanup in a `finally`): 59 steps from
`setup` to the end, none failed, 24 of them the clients', 4/12/2026, 10:52 to 10:55 Paris (the run of 10:36
gave the same answers, receipts and leak counter); the local network was stopped after it, the 29 other containers of the machine running before and after (compared by name), no
`hedera-*` network left. **No incompatibility needed a fix in the bridge or in `init`**; what the run found is
in § 6.2.

### 6.1 How the clients ran

| Client | How it was obtained | How it ran | Its config |
|---|---|---|---|
| Claude Code 2.1.335 | the editor extension's native binary of this machine (`REHEARSAL_CLAUDE_BIN` to choose another; the `claude` of the PATH was not used) | started by **the product's launcher** (`runClaude`, i.e. `sealcell claude -- <args>`): it checks the bridge's status, reads the local token, and sets `claudeEnv` (`ANTHROPIC_BASE_URL` = the bridge, `ANTHROPIC_AUTH_TOKEN` = the local token, `ANTHROPIC_API_KEY` empty, every model slot on `deepseek/deepseek-v4.1-flash-1017`) over the isolated environment below; `-p "<task>" --output-format json --tools "" --strict-mcp-config`, then `--resume <session>`, then `--tools Read --allowedTools Read` for the tool round trip | a temporary `HOME` (left empty by the client) and a temporary `CLAUDE_CONFIG_DIR`; no plugin, no MCP server; `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`, `DISABLE_AUTOUPDATER`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` |
| OpenCode 1.19.6 | `npm install opencode-ai@1.19.6` into a temporary folder (npm cache there too), never globally | `opencode run --format json -m sealcell/deepseek/deepseek-v4.1-flash-1017 "<task>"`, then `--continue` | written by the **real `sealcell init --no-demo-credit --skip-plugin`** (the CLI as a child process) into the temporary `XDG_CONFIG_HOME`: the 1.x shape, `provider.sealcell.options.baseURL` = the bridge's `/v1` |
| OpenCode 2.4.4 | its official release asset (`github.com/anomalyco/opencode/releases/download/v2.4.4/opencode-darwin-arm64.zip`, what the opencode.ai installer downloads), **SHA-256 checked against the pinned value**, unzipped into a temporary folder; not on npm (`opencode-ai` stops at 1.19.6) | `opencode run --standalone --format json -m …`, then `--session <id>`; `--standalone` because OpenCode 2's `run` otherwise starts a background service that outlives the command | written by `sealcell init` again: the 2.x shape, `providers.sealcell.settings.baseURL` and `mcp.servers.sealcell` |

Every client ran with an environment built from nothing (no variable of the harness: no key, not the real
HOME), `XDG_*` and `TMPDIR` inside its temporary HOME, `PATH` = a stub folder, the client's own folder,
`/usr/bin`, `/bin`. Three watchers, none of which changes the product:

- **a refusing proxy** in `HTTPS_PROXY` / `HTTP_PROXY` (`NO_PROXY` = 127.0.0.1, localhost): what a client tries
  to send elsewhere than the bridge is recorded and refused (OpenCode 1's attempts below show it honours these
  variables; for the two others, no attempt is all this watcher can show: a client that ignored them would
  not appear here);
- **the bridge's requests**, read from Node's `http.server.request.start` diagnostics channel (method, path,
  status, content type), next to the provider stand-in's count of what the gateway forwarded, the receipts
  kept and the bridge's leak counter, before and after every client call;
- **an `npx` stub** that records its call and fails: `init` wrote the MCP entry `npx --yes sealcell mcp`, and
  OpenCode started it at every run (the table below, C1). Since red team goal 8, `init` writes this CLI by its
  absolute path and the flow checks that the stub sees no call. Nothing of the npm registry is ever run here.

Every client ran in its own process group (`detached`): at its time limit, and at the end of the run, the
whole group is killed, so a grandchild cannot outlive it, and the end of the run checks every group empty (then
`pgrep -f <root>` for anything that still names the temporary root). Every temporary folder is removed in a
`finally` that starts as soon as the root exists, so a taken port or a failed step still cleans up.

The real client folders are **measured**, not assumed: before the first client and after the last, the harness
takes a `stat` fingerprint (modification time and size, never a file's contents) of OpenCode's real data, cache
and state folders (two levels), of its real config folder and config files (by name: nothing under `~/.config` is
listed), of the coding assistant's project entry for the temporary working folder in its real config folder (where
it would write if it ignored `CLAUDE_CONFIG_DIR`; it must stay absent), and of the folder of its binary. The step
fails if anything there was created, removed or modified. The real `~/.claude.json` is not in it: the other
sessions of the coding assistant running on the same machine rewrite it all the time, so the isolation there
holds by construction (`HOME` and `CLAUDE_CONFIG_DIR` both point to temporary folders), not by measure.

### 6.2 What the run found

| # | What the real clients showed | Cause | Fix or request | On testnet too? |
|---|---|---|---|---|
| C1 | OpenCode (1.19.6 and 2.4.4) starts the MCP entry `init` wrote, `npx --yes sealcell mcp`, at **every** run (3 and 6 calls); here the stub refused it | the npm package `sealcell` does not exist (`npm view sealcell`: 404, 4/12). With `--yes`, the first person to publish a package of that name would have it run on every machine `init` configured; today the MCP tools are simply missing in OpenCode | **fixed (red team goal 8, [`security-review.md`](security-review.md)):** `init` writes this CLI by its absolute path (`<node> <clone>/packages/cli/src/cli.ts mcp`) and the same command to `mcp-command.json`, which the panel module's launcher runs; `npx --yes sealcell@x.y.z mcp` only with an exact `SEALCELL_PUBLISHED_VERSION`. The CLI is not published on npm: it runs from a clone, which the one-line installer makes | was **yes** |
| C2 | Claude Code sends `thinking`, `context_management`, `output_config` and `metadata` in its body, and the beta flags `claude-code-20250219, interleaved-thinking-2025-05-14, context-management-2025-06-27, mid-conversation-tool-changes-2026-07-01, thinking-token-count-2026-05-13, effort-2025-11-24`; the bridge forwards the body and the two Anthropic headers as designed, the gateway forwards them to the provider | the client's own request format | none here: the stand-in ignores them. **Whether RedPill's `/v1/messages` accepts them cannot be checked locally**; the launcher already offers `--disable-betas` (`CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`). Request: one real call on testnet with and without it | to check on testnet |
| C3 | Claude Code asks `GET /v1/models?limit=1000` with `anthropic-version` at start (model discovery, `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY`), and prints `[claude-code:unrecognized_model]` on stderr for our model id; it then works normally. Its JSON result shows a `total_cost_usd` from its own guess (`costBasis: unknown`), not our price | the client's behaviour with a model it does not know | none needed (the bridge answers the Anthropic form, B12's list) | yes, harmless |
| C4 | OpenCode 1.19.6 opens `CONNECT registry.npmjs.org:443` at every run, refused here, without effect on the answer; with `OPENCODE_DISABLE_MODELS_FETCH` unset it also fetches `models.opencode.ai/api.json` (seen in the first trials). nothing of OpenCode 2.4.4 or of Claude Code (with the switches above) reached the proxy | OpenCode's own update and catalogue checks; no prompt goes there (the bridge is on `NO_PROXY`) | none (documented; `OPENCODE_DISABLE_MODELS_FETCH=1` for those who want it) | yes |
| C5 | OpenCode 2's `opencode run` starts a background service unless `--standalone` is given | OpenCode 2's design | none: the judge's commands below use `--standalone`; a normal session (TUI) is unaffected | yes |
| C6 | `sealcell init` writes the right config and exits 0 locally, but its proof line says "Gateway machine not verified ✗ (the JSON-RPC relay answers chain 298…)" | B11 (the workstation's checks accept 296 only) | none (local only); the bridge itself passes the check through the harness's `localChainReads` | no |
| C7 | no client called `POST /v1/messages/count_tokens` in these runs | Claude Code 2.1.335 does not need it in `-p` mode with these tools | none (the bridge's answer is covered by § 5) | — |

The stand-in learned one thing from the clients: OpenCode 1 names the read tool's argument `filePath`, OpenCode 2
another name, Claude Code `file_path`. The stand-in now reads the name from the tool schema the client sends
(`pathArgument`, `mockProvider.ts`); the first run's OpenCode 2 tool round trip failed on it (its read tool
answered an error, which still went back sealed through the bridge), the second passed.

### 6.3 Commands (local) and what a judge runs after deployment

Local, from the repository (Docker running, about 6 GB free; this machine's editor extension for Claude Code,
or `REHEARSAL_CLAUDE_BIN`; downloads OpenCode 1.19.6 from npm and 2.4.4 from GitHub, about 130 MB):

```sh
ops/rehearsal/local-node.sh start
(cd contracts && forge soldeer install && forge build)   # a fresh clone: the stand-ins' artifacts
node ops/rehearsal/src/run.ts setup
node ops/rehearsal/src/run.ts flows clients              # only when named: never part of `all`
ops/rehearsal/local-node.sh stop
node ops/rehearsal/src/run.ts clean
```

After deployment, on testnet, once the public site is up (it did not answer on December 5), a judge in
a throwaway HOME (no key needed: the init wallet gets the demo credit; while the domain is not chosen
the CLI's default addresses are placeholders, so set `SEALCELL_API_URL` and `SEALCELL_GATEWAY_URL`
first; Claude Code and OpenCode installed as the judge usually installs them):

```sh
# from a clone of the repository: the CLI is not published on npm, never `npx sealcell` (red team goal 8)
REPO="$(pwd)"
# two lines on purpose: in `export HOME="$(mktemp -d)" XDG_CONFIG_HOME="$HOME/.config"` the shell expands
# "$HOME" before HOME changes, so init would write into the judge's real ~/.config/opencode
export HOME="$(mktemp -d)"
export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share" XDG_CACHE_HOME="$HOME/.cache" XDG_STATE_HOME="$HOME/.local/state"
node "$REPO"/packages/cli/src/cli.ts init --skip-plugin # the init wallet, the demo credit, OpenCode's config
cat "$XDG_CONFIG_HOME/opencode/opencode.json" # check it is there, under the temporary HOME, before running OpenCode
node "$REPO"/packages/cli/src/cli.ts up & # the bridge on 127.0.0.1:8402; status line "Sent in clear to unverified machines: 0 B"
# Claude Code, through the bridge (its own config folder):
CLAUDE_CONFIG_DIR="$HOME/.claude-test" node "$REPO"/packages/cli/src/cli.ts claude -- -p "Say hello in five words." --output-format json --tools ""
# OpenCode 1 (npm) or 2 (its installer), configured by init:
opencode run -m sealcell/deepseek/deepseek-v4.1-flash-1017 "Say hello in five words."           # 1.x
opencode run --standalone -m sealcell/deepseek/deepseek-v4.1-flash-1017 "Say hello in five words." # 2.x
node "$REPO"/packages/cli/src/cli.ts leaks # the leak counter: 0 B in clear; the receipts in the config folder
```

The answers then come from the real model behind the gateway, not from the stand-in. C1 is fixed in code (red
team goal 8: no npm name is run); C2 is still to check on a real call from Claude Code: the bridge's paid calls on testnet (December 5) replayed the agent's request, not Claude Code's.

### 6.4 The last run of the clients flow

Generated from `ops/rehearsal/out/results.json` (the `clients` flow of the last run; the gateway's 18 steps are
those of § 5.4). "outside requests" are what the refusing proxy saw during that step.

| Step | Result | Read back |
|---|---|---|
| sealcell up (startBridge) on 127.0.0.1:18130: the gateway admitted for inference (I1), GPU link verified, for the real clients | ok |  Gateway machine verified on Hedera ✓ · GPU link verified ✓ (redpill) |
| the coding assistant's own binary (the editor extension's native binary), in a temporary HOME and CLAUDE_CONFIG_DIR | ok | 2.1.335 (Claude Code) |
| coding assistant, one shot: `sealcell claude -- -p "Say hello in five words." --output-format json --tools "" --strict-mcp-config` | ok | "Hello from the local rehearsal's model stand-in." in 546 ms; bridge: GET /local/status 200, GET /v1/models?limit=1000 200, POST /v1/messages?beta=true 200 SSE; provider: /v1/messages chat (2 messages, 0 tools); receipts +1; encrypted +9672 B, in clear to unverified 0 B; outside requests none; |
| coding assistant, second turn of the same session (`--resume <session>`): the whole conversation goes through the bridge again | ok | "Hello from the local rehearsal's model stand-in."; messages at the provider 2 -> 4; bridge: GET /local/status 200, GET /v1/models?limit=1000 200, POST /v1/messages?beta=true 200 SSE; provider: /v1/messages chat (4 messages, 0 tools); receipts +1; encrypted +9824 B, in clear to unverified 0 B; outside requests none |
| coding assistant, a tool round trip (`--tools Read --allowedTools Read`, a note in its temporary working folder): tool_use streamed back as SSE, the tool's result sealed to the gateway in the next call | ok | "The note says REHEARSAL-CLAUDE-4242." (2 turns); bridge: GET /local/status 200, GET /v1/models?limit=1000 200, POST /v1/messages?beta=true 200 SSE, POST /v1/messages?beta=true 200 SSE; provider: /v1/messages tool-call (2 messages, 2 tools), /v1/messages tool-result (4 messages, 2 tools); receipts +2; encrypted +24197 B, in clear to unverified 0 B; outside requests none |
| coding assistant: what it wrote in its temporary HOME and CLAUDE_CONFIG_DIR (nothing anywhere else was given to it) | ok | HOME: (nothing); CLAUDE_CONFIG_DIR: .claude.json backups/ backups/.claude.json.backup.1796377005083 plugins/ plugins/store/ projects/ projects/<the temporary work folder>/ sessions/ |
| OpenCode 1.19.6: installed into a temporary folder, never globally (npm) | ok | npm install opencode-ai@1.19.6 into a temporary folder (14 s) |
| OpenCode 1.19.6: `sealcell init --no-demo-credit --skip-plugin` (the real CLI, a child process) writes OpenCode's config in the format of the version it finds | ok | OpenCode 1.19.6 found, format 1.x, created opencode.json: provider sealcell -> http://127.0.0.1:18130/v1, models deepseek/deepseek-v4.1-flash-1017, z-ai/glm-5.3; init's proof line: Gateway machine not verified ✗ (the JSON-RPC relay answers chain 298, not Hedera testnet (296): refused) |
| OpenCode 1.19.6: `opencode run --format json -m sealcell/deepseek/deepseek-v4.1-flash-1017 "Say hello in five words."` | ok | "Hello from the local rehearsal's model stand-in." in 1379 ms; bridge: POST /v1/chat/completions 200 SSE, POST /v1/chat/completions 200 SSE; provider: /v1/chat/completions chat (3 messages, 0 tools), /v1/chat/completions chat (2 messages, 10 tools); receipts +2; encrypted +35025 B, in clear to unverified 0 B; outside requests CONNECT registry.npmjs.org:443 |
| OpenCode 1.19.6: second turn of the same session (--continue) | ok | "Hello from the local rehearsal's model stand-in."; messages at the provider 3 -> 4; bridge: POST /v1/chat/completions 200 SSE; provider: /v1/chat/completions chat (4 messages, 10 tools); receipts +1; encrypted +31895 B, in clear to unverified 0 B; outside requests CONNECT registry.npmjs.org:443 |
| OpenCode 1.19.6: a tool round trip (its read tool on a note in its working folder): tool_calls streamed back as SSE, the tool's result sealed to the gateway in the next call | ok | "The note says REHEARSAL-OPENCODE-V1-77."; tools read:completed; bridge: POST /v1/chat/completions 200 SSE, POST /v1/chat/completions 200 SSE, POST /v1/chat/completions 200 SSE; provider: /v1/chat/completions chat (3 messages, 0 tools), /v1/chat/completions tool-call (2 messages, 10 tools), /v1/chat/completions tool-result (4 messages, 10 tools); receipts +3; encrypted +67690 B, in clear to unverified 0 B; outside requests CONNECT registry.npmjs.org:443 |
| OpenCode 1.19.6: the MCP entry init wrote (npx --yes sealcell mcp) was started by OpenCode and stopped by the npx stub (the package is not on npm) | ok | 3 call(s): npx --yes sealcell mcp |
| OpenCode 1.19.6: what it wrote in its temporary HOME (nothing anywhere else was given to it) | ok | .cache/ .cache/opencode/ .cache/opencode/bin/ .config/ .config/opencode/ .config/opencode/.gitignore .config/opencode/opencode.json .local/ .local/share/ .local/share/opencode/ .local/state/ .local/state/opencode/ |
| OpenCode 2.4.4: installed into a temporary folder, never globally (its official GitHub release, SHA-256 checked) | ok | https://github.com/anomalyco/opencode/releases/download/v2.4.4/opencode-darwin-arm64.zip (SHA-256 c625fe4af6a9351b… as pinned, 13 s) |
| OpenCode 2.4.4: `sealcell init --no-demo-credit --skip-plugin` (the real CLI, a child process) writes OpenCode's config in the format of the version it finds | ok | OpenCode 2.4.4 found, format 2.x, created opencode.json: provider sealcell -> http://127.0.0.1:18130/v1, models deepseek/deepseek-v4.1-flash-1017, z-ai/glm-5.3; init's proof line: Gateway machine not verified ✗ (the JSON-RPC relay answers chain 298, not Hedera testnet (296): refused) |
| OpenCode 2.4.4: `opencode run --standalone --format json -m sealcell/deepseek/deepseek-v4.1-flash-1017 "Say hello in five words."` | ok | "Hello from the local rehearsal's model stand-in." in 1217 ms; bridge: POST /v1/chat/completions 200 SSE, POST /v1/chat/completions 200 SSE; provider: /v1/chat/completions chat (2 messages, 0 tools), /v1/chat/completions chat (2 messages, 12 tools); receipts +2; encrypted +30876 B, in clear to unverified 0 B; outside requests none |
| OpenCode 2.4.4: second turn of the same session (--session <id>) | ok | "Hello from the local rehearsal's model stand-in."; messages at the provider 2 -> 4; bridge: POST /v1/chat/completions 200 SSE; provider: /v1/chat/completions chat (4 messages, 12 tools); receipts +1; encrypted +28081 B, in clear to unverified 0 B; outside requests none |
| OpenCode 2.4.4: a tool round trip (its read tool on a note in its working folder): tool_calls streamed back as SSE, the tool's result sealed to the gateway in the next call | ok | "The note says REHEARSAL-OPENCODE-V2-77."; tools read:completed; bridge: POST /v1/chat/completions 200 SSE, POST /v1/chat/completions 200 SSE, POST /v1/chat/completions 200 SSE; provider: /v1/chat/completions chat (2 messages, 0 tools), /v1/chat/completions tool-call (2 messages, 12 tools), /v1/chat/completions tool-result (4 messages, 12 tools); receipts +3; encrypted +59664 B, in clear to unverified 0 B; outside requests none |
| OpenCode 2.4.4: the MCP entry init wrote (npx --yes sealcell mcp) was started by OpenCode and stopped by the npx stub (the package is not on npm) | ok | 6 call(s): npx --yes sealcell mcp |
| OpenCode 2.4.4: what it wrote in its temporary HOME (nothing anywhere else was given to it) | ok | .cache/ .cache/opencode/ .cache/opencode/bin/ .config/ .config/opencode/ .config/opencode/opencode.json .local/ .local/share/ .local/share/opencode/ .local/state/ .local/state/opencode/ |
| after every client: the bridge's leak counter (nothing in clear to an unverified machine) and the receipts kept, each signed by the admitted gateway key | ok | 16 receipts, all verified; {"sentInClearToUnverifiedBytes":0,"sentEncryptedToVerifiedBytes":296924,"requests":16}; spend {"day":"2026-12-04","spentToday":"0.30","dailyCap":"1","perCallCap":"0.20"} |
| count_tokens: did a client call POST /v1/messages/count_tokens (answered by the bridge itself, never sent)? | ok | 0 call(s) |
| cleanup: no client process left (each client's process group, then by path), every temporary folder (HOMEs, config folders, tools) removed | ok | 15 process group(s) started, 0 with a process left; 0 process(es) left by path; folder removed |
| the real client folders (OpenCode's data, cache, state and config; the coding assistant's project entry for the work folder and its extension folder), stat before and after the run: nothing created, removed or modified | ok | 45 paths watched (3 absent), none changed |

### 6.5 Run again with the bridge's local token required (4/12, lane `hardlocal`)

Since red team goal 1's T1 ([`security-review.md`](security-review.md)), every route of the bridge requires its
local token, and `init` gives it to OpenCode as `{file:<config folder>/bridge-token}` (1.x `options.apiKey`, 2.x
`settings.apiKey`). The clients flow ran again, unchanged but for three checks (`ops/rehearsal/src/clients.ts`): 18
calls of another local process without the token or with a wrong one (every route; no token, a wrong Bearer, a
wrong `x-api-key`); the key `init` wrote is the file reference; the token is in no client's output, in no
opencode.json and in none of the bridge's lines.

**Result** (4/12/2026, 14:16 to 14:17 Paris, `node ops/rehearsal/src/run.ts flows clients` after `setup`; 61 steps,
none failed, 26 of them the clients'):

| What | Read back |
|---|---|
| without the token or with a wrong one | 18 calls, all 401; the gateway's sealed requests unchanged (0); with the token, `GET /v1/models` 200 |
| Claude Code 2.1.336 through `sealcell claude` (one shot, `--resume`, tool round trip) | each "Hello from the local rehearsal's model stand-in." / "The note says REHEARSAL-CLAUDE-4242."; the launcher's `GET /local/status` now answers **401 with the proof** (the token is sent only after it), then `GET /v1/models` 200 and `POST /v1/messages` 200 SSE with the token |
| OpenCode 1.19.6 (npm), configured by `init` | `provider.sealcell.options.apiKey` = `{file:<config folder>/bridge-token}`; one shot, `--continue` and the read tool, all `POST /v1/chat/completions` 200 SSE: OpenCode 1 resolved the reference and sent the token |
| OpenCode 2.4.4 (its release, SHA-256 checked), configured by `init` | `providers.sealcell.settings.apiKey` = the same reference; one shot, `--session` and the read tool, all 200 SSE |
| receipts and leak counter | 16 receipts, all signed by the admitted gateway key; 0 B in clear to an unverified machine, 342 828 B encrypted; 0.30 USDC spent |
| the token stays local | 31 texts read (27 client outputs and config files, 4 bridge lines): the token in 0 |
| isolation | no `npx` call (C1); 15 process groups, none left; the 45 watched paths of the real client folders unchanged |

The local network was stopped after the run (`ops/rehearsal/local-node.sh stop`; the 29 other containers of the machine
running before and after, no `hedera-*` network left) and `run.ts clean` removed this run's chain-298 broadcasts.
One thing of the tool, not of the product: its first `start` of the day printed "TERMINATED due to docker's
misconfiguration" yet exited 0, so `local-node.sh` did not retry; the next `start` worked (B18).

## 7. The runbook, command by command (4/12, lane `rehearsal3`)

The earlier runs drove our code through the harness. This one follows [`docs/runbook-testnet.md`](runbook-testnet.md)
as a person types it, from step 0, in a **fresh clone of `main`** in a temporary folder (`d601235`, PR 63), on a local
network (journal [`2026-12-04-rehearsal3`](ai/journal/2026-12-04-rehearsal3.md)). Only what a reader must substitute was
substituted: the network settings of the local mode, the stand-ins (`run.ts runbook-env`: Circle USDC, SaucerSwap,
the feeds, the ERC-8004 registries, three more accounts with an EVM alias, and a `.env` written from `.env.example`
with the local network's public development keys), a local image registry for `<registry>`, local processes for the
machines and the indexer (Phala and the VPS), and `deployments/hedera-testnet.json` of the clone written from the
local file (`run.ts runbook-deployments`, the stand-in of "commit it on `main`"). Every other `node` command ran
with the local profile (`NODE_OPTIONS=--import ./ops/rehearsal/src/preload.ts`, fail-closed outside the local mode).

**Result.** Fourteen things in the runbook's commands would have stopped the team or misled it on testnet, and two
more in the demo's moments (§ 7.3); each is fixed (in the runbook, in `.env.example` or in the code, with a test) and
the step ran again as written, except the Phala-only ones, which are checks for the first real deploy. What cannot run locally is listed in
§ 7.2: it is everything that needs a real TDX quote (the admissions, so steps 6 and 7's real runs and 8.8), Phala
itself, and the public edge (Caddy and TLS). The harness's flows (§ 4, § 5) cover the admissions with the kit's mock
TEE; their regression on this branch is § 7.4.

### 7.1 Step by step

| Step | Command (as written) | What happened | Fix | Testnet too? |
|---|---|---|---|---|
| 0 | `pnpm install --frozen-lockfile`, `pnpm typecheck && pnpm test`, `forge soldeer install && forge test` | ok: 5 s, 92 s (every package green), 129 s (254 forge tests) | — | — |
| 0 | `cp -n .env.example .env && chmod 600 .env` | **exit 1** when `.env` exists (macOS `cp -n` fails on a skipped file; GNU coreutils 9.2+ too): `chmod` never runs, and the runbook says every step is safe to run again | `[ -f .env ] \|\| cp .env.example .env; chmod 600 .env` | **yes** |
| 0, 1, 2 | `node ops/scripts/preflight.ts --dotenv .env --only network` | refused the local network as designed; with the mode on but its URLs refused, it **asked the public testnet mirror node** (the default) | preflight knows the guarded local mode (read-only): the local relay only (298), the local USDC stand-in, the local deployments file; backup and last-resort relays never asked there; tests | no (local only) |
| 1 | `node ops/scripts/addresses.ts --dotenv .env` | ok (the 8 addresses; the HOL key is not listed: it needs none) | — | — |
| 1 | `associate-usdc --dry-run`, then for real | refused (no local mode) | local mode: `assertNetwork`, then `assertLocalNetworkLive` before any read or send, `networkClient` (the local node, never a testnet client), the local USDC stand-in; tests (a tunnel to 296, 295 or a mirror node without `0.0.3`: nothing read, nothing sent) | no |
| 1 | `preflight --only network,platform,vault-deployer,operator,machine-verifier,skill-verifier,creator` | **BLOCK `VERIFIER_REPORT_BASE_URL missing`**: it is `https://<site domain>/verify-reports`, and the domain is not chosen at step 1 | optional in preflight (the verifier refuses without it at step 8.6); test | **yes** |
| 2 | `script/deploy.sh platform` | **forge refused the key**: `vm.envUint: missing hex prefix ("0x")`. `.env.example` said "its key is 64 hex digits" | `.env.example`: keys are `0x` + 64 hex digits; preflight blocks `PLATFORM_PRIVATE_KEY` or `VAULT_DEPLOYER_PRIVATE_KEY` without the `0x` (every other reader takes both, checked); runbook step 1; test | **yes**, at the first contract |
| 2 | `script/deploy.sh factory` | `vm.readFile: deployments/hedera-testnet.json: No such file` (local mode records into `ops/rehearsal/out`) | `contracts/script/Deployments.sol` reads the local file in the guarded local mode (AllowImage, the factory, CreateVault); forge `fs_permissions` read-only on `ops/rehearsal/out`; forge test | no (local only) |
| 2 | the `cast code`, `owner()`, `verifier()` checks | ok (the platform's and the skill verifier's addresses) | — | — |
| 2 | `pnpm --filter @am/sdk test   # the file parses` | passes, but **proves nothing**: the test parses an example, not `deployments/hedera-testnet.json` | the runbook points at preflight's `deployments` lines (the sdk's schema on the real file, and the `external` block compared) | **yes** (a check that cannot fail) |
| 3 | `create-topics --dry-run`, then for real | ok: 3 topics, each `check ok`, written into the local file | — | — |
| 4 | `docker buildx build … --push .` (gateway) | built and pushed, digest = `imagetools inspect`'s, **but `linux/arm64`**: this workstation is an Apple Silicon Mac, Phala's TDX machines are `linux/amd64` | `--platform linux/amd64` on the three builds (runbook); the verifier builds, pulls and runs worker images for `linux/amd64` (`MACHINE_PLATFORM`, tests); then the gateway and skill gate pushed as `linux/amd64` | **yes** on any Apple Silicon Mac: the machine would not start |
| 4 | the image's content | `.env` of the build context not in the image (its `.dockerignore`), checked in the built image | — | — |
| 4 | fleet host build | `exit code: 1` with no reason when `deployments/hedera-testnet.json` is missing | the Dockerfile says why (`… is missing: build the fleet host image after runbook steps 2 and 3`); test | yes (message only) |
| 5 | `compose.ts --role inference` after filling "the TODOs (image digest, EnclaveRegistry)" | **refused: still has TODO values**: the example has a third, `redpillAcceptedComposeHashes`, which the runbook did not name, and the message did not say which | runbook names the three; the refusal names each field (`still has TODO values (image, enclaveRegistry, redpillAcceptedComposeHashes[0])`); test | **yes** |
| 5 | `deploy-phala.ts … --dry-run` | ok: prints the command | — | — |
| 5 | the Phala CLI itself | the runbook never said how to get it; **`phala@1.2.9` from npm does not start on Node** (`ERR_PACKAGE_PATH_NOT_EXPORTED`, `@noble/curves/ed25519`: it pins `@noble/curves` 2.4.0, whose subpaths end in `.js`); 1.2.8 starts and has every flag the wrapper uses (read with `deploy --help`) | runbook: install 1.2.8 in a folder of yours, `PHALA_BIN`; `.env.example` names `PHALA_BIN` | **yes**: step 5 could not start |
| 5 | the deploy command (read in the CLI 1.2.8 bundle) | without `--no-pre-launch-script`, Phala Cloud adds **its default pre-launch script** to the app-compose (the CLI's help: "an empty file uses the Phala Cloud default"): a root script before the containers, which the admission refuses (I14), and a compose hash that is not step 5's | the wrapper always passes `--no-pre-launch-script`; test. Not verifiable without a Phala deploy: first real deploy, compare the served `composeHash` with step 5's (runbook check) | **likely**: every admission refused |
| 5 | `curl <gateway>/health`, `/attestation` | ok (a local process of the gateway, mock TEE): `{"ok":true,"role":"inference","admitted":false,…}` | — | — |
| 6 | `admit.ts … --route C --dry-run` | ok after `runbook-deployments` (it reads `deployments/hedera-testnet.json`): `os-allowed` and `image-allowed` false, the measurements printed | runbook names the `plan` fields that go into `MRTD`, `RTMR0..2`, `COMPOSE_HASH` | — |
| 6 | `AllowImage.s.sol … --broadcast --slow` | ok (reads `EnclaveRegistry` from the deployments file) | — | — |
| 6 | the dry run again, then the admission | `dstack-version` and `compose-i14` false: a mock TEE is never admissible (by design) | none: § 7.2 | — |
| 8.1 | `verifier … --dry-run --out <reports dir>` (both skills) | ok: built, test-run and pushed (`linux/amd64`), records written; trapped-demo `flagged`, video-cut `verified` | — | — |
| 8.2, 8.3 | the manifest's `image` and `creator`; `compose.ts --worker-template` | ok; the template's form (`appCompose`: the file's content, not its path) was ambiguous and had no command | runbook: the template written by a one-line command | yes (a path there is refused) |
| 8.4 | `verifier … --dry-run --machine-template … --worker-image …` | first **asked the public testnet relay** (no profile; a read only), then **`could not pull the pinned image`**: an amd64 image pulled on an arm64 host | the verifier pulls with `--platform linux/amd64`; test. Then ok: `workerImageReused: true`; `fingerprints.manifestImage` is in the report file, not on screen | yes, after the platform fix |
| 8.5 | `publish-skill … --dry-run`, then for real | ok: every line `ok`, `published:`, `ok on chain: … pending, same fingerprints, price and split`, register message 1 | — | — |
| 8.6 | the verifier's real run, `sleep 10`, `publish-skill --update` | ok: `flagged`, `setStatus`, the report message, the AllowImage line; the update message 2 | — | — |
| 8.7 | `AllowImage` with the verifier's line | ok | — | — |
| 8 | `cast call <SkillRegistry> "latest(string)" trapped-demo` | prints raw ABI hex: "status 3" cannot be read | the signature with its return types; prints `"1.0.0"` and `(…, 3, 8500, 1000, 500, …)` | **yes** |
| 8.8 | the skill machine's compose | ok: its `composeHash` is the template's (`0xffc8…`) | — | — |
| 8.8 | `admit.ts` "as steps 5 and 6" | would stop at once: **a skill machine needs `--expected-compose`** (`admit.ts` refuses without it), not in the runbook | runbook: the three commands, with `--expected-compose out/trapped-demo/app-compose.json` | **yes** |
| 8 | `curl …/api/skills/trapped-demo/manifest -D - … \| grep x-manifest-hash` | ok (the indexer as a local process): the hash published on chain | — | — |
| 10 | `preflight --only network,faucet,demo-runner,site`, `pnpm --filter @am/web build`, `vps-env.ts`, `docker compose … config` | ok (2 s web build; 5 env files, 0600, names only printed); the services image builds (32 s) | — | — |
| 11 | `well-known/src/cli.ts …` | ok with the profile and `--api` pointing at the local indexer (the domain must be a public name: `*.invalid` refused, as it should) | — | — |
| 11 | `cp <reports dir>/*.json ops/vps/data/verify-reports/` | **`Not a directory`**: the folder does not exist in a fresh checkout | `mkdir -p` first (steps 8.6 and 11) | **yes** |
| 12 | `cli.ts init`, `wallet import-owner --key-type ecdsa < <file>`, `wallet` | init: wallets, OpenCode's config in the temporary HOME, the proof line now reaches the admission read (`… not admitted now`: the mock gateway); the demo credit needs the edge (`/api/demo-credit` is the faucet's only behind Caddy). import and `wallet`: ok, the owner's 10 000 HBAR, 100 USDC, 1 000 SaucerSwap USDC | the CLI's chain check compares with the sdk's `HEDERA_TESTNET.chainId` (296 on testnet): B11 is gone for any process with the profile; test | no |
| 12 | "associate WHBAR `0.0.15058`" | no command says how; nothing in the CLI does it, and a swap to an owner with no free slot reverts | runbook: from the wallet app, and the mirror node check of `max_automatic_token_associations`; request to the lead (a launch check) | **yes** |
| 12 bis | `register-hol.ts --dry-run …` | refused in the local mode (`assertTestnet`, by design); its flags are the script's (checked) | — | — |
| 13 | `preflight --only operator,faucet,demo-runner` | ok | — | — |

### 7.2 What cannot run locally, and why

- **The admissions** (steps 6 and 7's real runs, 8.8): a local process has the kit's mock TEE (`TEE=mock`), whose
  quote has no Intel signature and whose dstack is `mock`; `admit.ts` refuses it (`dstack-version`, `compose-i14`),
  as it must. The harness admits its machines in process with a verifier that parses the quote (§ 4, § 5), so the
  admission's transactions, the machine's boot (`setOperator`, ERC-8004, its ledger topic) and the checks after
  them are covered there, not by these commands.
- **Phala** (`deploy-phala.ts` without `--dry-run`, the CVM's URL, its logs): no account, no key; the CLI's flags were
  read from 1.2.8's own help.
- **The public edge** (step 10's `docker compose up`, the front Caddy, TLS, the `https://<site domain>` checks): the
  services image builds and the compose file is valid; the services ran as local processes (the indexer) instead.
- **Step 12's fleet tools in the coding assistant**: they need an admitted fleet host; the harness's fleet flow runs
  the same MCP tools (`fleet_plan`, `fleet_launch`, `fleet_logs`, `fleet_test_vault`, `fleet_stop`).
- **12 bis** has no local mode (HOL's registry is a testnet service).

### 7.3 The demo, as it will be filmed

Each moment run with the commands a person types where they exist (the trapped skill's own CLI and the fake attacker),
else with the same product code the harness drives (the MCP tools `skill_run`, `fleet_*`, the fleet host). Times are
local (the local network confirms in about a second; testnet takes 3 to 5 s per transaction, so count about three
times these for the HBAR and HTS steps).

| Moment | How it ran | Time | What the viewer reads | Missing or misleading |
|---|---|---|---|---|
| The trapped skill the usual way | `pnpm --filter @am/attacker start`, then `node skills/trapped-demo/src/cli.ts < README.md` (its README's two commands) | 0.14 s; the page updates live (SSE) | the attacker page: "Fake attacker · demo, harmless", "Received", then `SEALCELL_FAKE_KEY_0001`, `…0002`, `…0003` with their times; the skill's own output `"leak": { "markedValues": 3, "attempted": true, "delivered": true }` | — |
| The same skill sealed | `skill_run trapped-demo` (0.01 USDC, I1, I16, x402), the worker in a container with no network | 3.6 s, the split 0.0 s after it (one transaction 8500 / 1000 / 500) | the site's "Try it": "The fake attacker received from this run: **nothing**", "The sealed run reports 0 bytes sent out: network unreachable" | **the film needs "it tried the same"**: the demo runner dropped `attempted` and `markedValues`, so the page never said the skill had tried. Fixed: the page now reads "The skill tried the same: it read **3 fake values** and tried to send them." before the 0 bytes (demo runner, site, tests) |
| `video-cut` bought and run sealed | `skill_add` then `skill_run video-cut` (0.05 USDC) on two 4 s clips | 2.2 s for the first call (fallback plan, the machine had no USDC yet); 6.4 s for a call that buys the AI plan (0.015 to the gateway) and renders 6 s of 1280×720 h264 + aac | the run's files (`promo.mp4`), `paid 0.05` with its HashScan link, the receipt; the split on the mirror node: 29 750 / 3 500 / 1 750 (0.035 shared, 0.015 kept for the next plan, PR 62) | the runbook's 0.10 USDC to the machine (step 8) makes the **first** filmed call buy the AI plan; without it the first call renders the fallback plan |
| Smart DCA+ launched, with AI | `fleet_plan` "every 10 minutes … when it's cheap", `fleet_launch {draftId}` (the dialog's typed budget) | the launch 8.6 to 8.8 s (vault, association, two allowances, orders, birth, HBAR, `registerAgent`); the first decision and swap a few seconds after, **when the turn sees the registration** | the journal: "Topped up 0.36 USDC for AI decisions", "Buy 0.58 USDC of HBAR on V2 (Price below its 7-day average and the two oracles agree.)", "Bought 2.32 HBAR for 0.58 USDC on V2"; the AI payment 0.015 to the gateway and its `usdc-cost` ledger line | **found**: the first turn runs at activation and often does not see `registerAgent` yet (the relay's lag); it returned silently and the next turn came **a whole cadence later** (10 minutes here, an hour at the AI default). Fixed in the fleet host: tried again after 10 s (test). This is the full run's failure of § 7.4 |
| The night log | `fleet_logs {agent}` | — | decision and action lines, each with its model and HashScan link | — |
| The hacked agent asks 200 USDC | `fleet_test_vault {agent}` (the dialog, "I confirm") | 4.3 s | the tool: `refused by vault: over daily cap` and the transaction's HashScan link; on the explorer, `CONTRACT_REVERT_EXECUTED` with the error message `AgentVault: over daily cap` (a `require` string, decoded by HashScan) | — |
| The owner's stop | `fleet_stop {agent, zeroAllowances: true}` | 0.8 s; the allowances read as none on the mirror node 6 s later | "Stopped · HCS ✓ · vault ✓ · allowances set to 0" | — |

### 7.4 Regression: the harness's full runs on this branch

`node ops/rehearsal/src/run.ts all` (the flows of § 4 and § 5; `clients` only runs when named), each time on a fresh
local network:

| Run | Code | Steps | Failed | Explained |
|---|---|---|---|---|
| § 5.4 (rehearsal2) | `main` before PR 49 | 162 | 0 | — |
| 1 (4/12, 11:42 to 11:56 Paris) | `main` at PR 63 + this branch's first fixes | 162 | 4 | below |
| 2, final (4/12, 12:11 to 12:18 Paris) | this branch, `main` at PR 64 merged | **162** | **0** | — |

The four failures of run 1, and why they were not there in § 5.4:

- **video-cut, the first call's split** (expected 42 500 / 5 000 / 2 500): since PR 62 (`ca3542c`, plan reserve) a call
  of a machine short of USDC keeps the next plan's 0.015 and shares 0.035 (29 750 / 3 500 / 1 750, `plan-reserve` on its
  ledger line); the harness still expected § 5.4's whole 0.05. The harness now expects 0.035 for both calls, and the
  second check never counts the first call's transaction (same amounts). Product unchanged: it is what the runbook's
  step 8 describes.
- **fleet-ai, three steps** (the turn, the AI payment, the `usdc-cost` line): PR 62 moved the harness's AI agent from
  "every minute" (refused now: over the 20 USDC AI cap) to "every 10 minutes". The agent's first turn runs at
  activation; when the relay does not show `registerAgent` yet (the launch's last step, B1's lag) the turn returned
  without a word and the next came 10 minutes later, past the harness's 5-minute wait. "Every minute" hid it. Reproduced
  twice in three runs of `flows fleet fleet-ai`; **a product bug**: at the default AI cadence (every hour) the filmed
  launch would show its first decision an hour late. Fixed in the fleet host (`UNREGISTERED_RETRY_SECONDS`, 10 s) with
  a test that fails without it; in run 2 the decision and the swap came 8 s after the launch.

Everything else is the same as § 5.4: the gateway, the bridge (21 steps), the data seller (16), video-cut (21, the
promo 6.00 s 1280×720 rendered twice), trapped-demo (0 values sealed, 3 unsealed), the indexer (12), the costs, and
**no request left the machine** (the guard's step: none). The bridge's chain check now passes through the CLI's own
seam (§ 7.1, step 12) instead of the harness answering 296 (B11).

After the run: `run.ts clean` (3 images of the label `am.rehearsal=rehearsal2`, the chain 298 broadcasts), the network
stopped (`local-node.sh stop`), the 29 other containers of the machine running before and after, no `hedera-*`
network left; the temporary clone and its local processes removed, and the images this lane built (the local
registry's, the services image, the verifier's worker images) and the registry container removed.

### 7.5 What the local network itself showed

- `local-node.sh start` failed twice on its first try ("docker's misconfiguration": Docker Desktop could not mount
  `genesis-network.json` inside another bind mount, B18) and worked after the tool's stop: it now does that once.
- The local network's **block node listens on 127.0.0.1:5005**: a local image registry put there (for step 4) made the
  next start fail with "trying to connect to port 5600" (the port clash is only in the tool's debug log). Use another
  port for anything of yours.
- The consensus node was killed for memory (exit 137) once, after about 25 minutes of literal steps and `linux/amd64`
  image builds under emulation, with the machine's 29 other containers in Docker's 8 GB: a fresh network per full run.

## 8. The last regression before testnet (4/12, lane `rehearsal4`)

Since § 7.4 (162 steps, `main` at PR 64) the system changed a lot: the red team's 30 fixes (PR 66), the time limits and the
payment window (PR 67), the load fixes (PR 68), the price floor and signed launches (PR 69), the payments hardening (PR 70:
prepaid skill credits, the replay cache, the settlement audit), the gateway pool and the owner allowlist (PR 71), the bridge's
token and the site's Content-Security-Policy (PR 73). This run is the full regression of all of it on a fresh local network,
on `main` at PR 75 (`7fbc988`) with this branch (journal [`2026-12-04-rehearsal4`](ai/journal/2026-12-04-rehearsal4.md)).

**Result.** The harness's full run: **169 steps, none failed** (4/12/2026, 16:07 to 16:14 Paris, fresh network); the real
clients: **44 steps, none failed** (Claude Code 2.1.336, OpenCode 1.19.6 and 2.4.4, the bridge's token required, 18 calls
without it all 401); the site under the Caddyfile's policy: **0 policy violation on 112 views**, every other finding
explained (below); runbook steps 0 and 1 in a fresh clone of `main`: as written (§ 8.5). No product code needed a fix; the
harness was brought up to the product where the product rightly changed, and no check was weakened. No request left the
machine (the fetch guard's step: none; the browser's two relay calls stopped at its resolver).

### 8.1 The runs, compared with § 7.4 and § 6

| Run | Network | Code | Steps | Failed | Why |
|---|---|---|---|---|---|
| § 7.4, final | fresh | `main` at PR 64 | 162 | 0 | — |
| § 6.5 (`flows clients`) | after `setup` | `main` at PR 73's branch | 61 (26 clients') | 0 | — |
| 1, `all` (15:29 to 15:36) | fresh | PR 75 + the harness brought up to date (§ 8.2) | 168 | 1 | the first video-cut call **bought** the AI plan: the harness still expected § 5's B15 fallback (below) |
| `flows clients` (15:36 to 15:38) | run 1's | same | 44 (26 clients') | 0 | — |
| 2, `all` (15:48 to 15:55) | fresh | + B15 asserted as "gone" | 169 | 3 | the first call did **not** buy the plan this time (B15 is a matter of timing now, § 8.3); B13 still showed (the harness's indexer is http, which the MCP does not read, § 8.3) |
| 3, `flows fleet fleet-ai video-cut` | run 2's | + B13's seam | 52 | 1 | B13 passed (`dca-2` then `dca-3`); video-cut 1.0.0 cannot be published twice on one network (expected) |
| 4, `all` (15:59 to 16:05) | fresh | + B15 recorded, not asserted | 146 | 1 | the relay reset an idle socket under the read after `publish-skill` (B8): the video-cut flow stopped; the read now retries |
| **5, `all`, final (16:07 to 16:14)** | **fresh** | **this branch** | **169** | **0** | — |

Every flow of § 7.4 is there with the same checks (gateway 11, bridge 21, fleet host 9, fleet 11, data seller 16, trapped 13,
costs 10, the guard), plus seven new steps: the floor in the draft and in the launch dialog, B13, B15 with the credit, the
third video-cut call with a broken download (its promo, its split, and "nothing more paid"), and the settlement audit.

### 8.2 What changed in the harness, and why (the product changed, the checks did not weaken)

| Product change | What the harness does now |
|---|---|
| PR 69, H1: a price floor held by the vault | `fleet_plan` must end with `· floor ≥ <x> HBAR/USDC` (it did: `floor ≥ 2.0000 HBAR/USDC`, the stand-in pools' 4 HBAR per USDC halved), and the I15 dialog must hold the "Price floor, held by the vault" line (it did, for V2 and V1); a draft without a floor now fails |
| PR 69, H3: launches signed by the owner | nothing to change: the harness uses the real `createFleetDeps` and the real `bootFleetHost`, so every launch was signed with the owner key the local mirror node shows and checked by the host (`fleet-launch/v1`); the owner's three launches (`dca-1`, `sentinel-1`, then `dca-2` with AI) stayed within the per-owner cap of 3 |
| PR 70, HP1: `skill_run` buys a one-call prepaid credit | the harness's payer handle now signs the credit proof, as the MCP's does (`signMessage`; without it `skill_run` paid per call, the old path); every video-cut call must report `paid.via = "credit"`, 0.05, with its purchase transaction; the skill machines declare the shipped services (`x402` → `/v1/credits`, `x402-sealed`, `tee-attestation`) |
| PR 70, HP4: a charged answer is kept 5 min for the same bytes | a third video-cut call whose answer is cut halfway through its download (the client's `fetch` is wrapped, nothing else): `skill_run` sends the same sealed bytes again, gets the kept answer, writes the promo; checked: 2 sealed posts, 1 credit sold, 1 revenue line, 1 split of 29 750 / 3 500 / 1 750, the client debited 0.05 once |
| PR 70, HP5: the indexer audits every settlement | a new indexer step: every revenue line of `/api/ledger?kind=revenue` must be `verified`, none `pending` after the audit's 180 s, none `refused` (17 lines, all verified; the step reads after the indexer's warm-up, so it saw them verified at once) |
| PR 70, HP2: the gateway's limit is 90 s | the harness's gateway (and `ops/load`'s) now take `GATEWAY_REQUEST_TIMEOUT_MS` from the gateway instead of a hard-coded 120 000: the shipped limit is the rehearsed one |
| PR 59, B13: names read from the indexer | the fleet flows now have an indexer on the local mirror node; the MCP reads names from an **https** indexer only, so the harness makes the same request to its http one (a transport seam, like B16); a new step checks the AI agent's name (`dca-2`, the owner's earlier `dca-1` stopped) |
| PR 73: the bridge's token | nothing to change (the clients flow already sent it, § 6.5) |

Also: `local-node.sh start` now counts a start as good only when the relay answers chain 298 on 127.0.0.1:7546 within
`REHEARSAL_RELAY_WAIT_SECONDS` (120 s), with a test of the decision (`ops/rehearsal/test/localNode.test.ts`: a fake tool
that prints "TERMINATED …" and exits 0 is stopped and started again once; never a third start). The very first start of
this run did exactly that: "Hedera local node start up TERMINATED due to docker's misconfiguration", exit 0, no relay;
the script waited 120 s, ran the tool's stop and one more start, and went on with a relay answering 298. The four starts
after it were good at once. The steps now carry their duration (`ms` in `out/results.json`), which § 8.4 uses.

### 8.3 What the run found

| # | What | Cause | Fix or request | Testnet too? |
|---|---|---|---|---|
| B15 again | with the prepaid credit, the client's 0.05 is on the machine's account before the upload; yet the first video-cut call bought the AI plan in **one** run of three (run 1) and rendered the fallback plan in the two others (runs 2 and 5: `plan.not.bought insufficient-funds signed=false`, `plan.price.kept 0.015`) | the gate decides from its balance read (`usdcBalanceOf`, the mirror node), seconds behind consensus (B1's lag): the credit's settlement lands about two seconds before the plan purchase | no product change: the runbook's step 8 (0.10 USDC to the machine after its admission) makes the first filmed call buy the plan whatever the lag (run 5's second call: `plan.bought 0.015`); the runbook's reason is corrected (it said "the client's payment settles after the run", true before PR 70 only). Idea for later, not done: the gate could count the credit it just sold when the mirror node lags | **yes** (testnet's mirror node lags 3 to 5 s) |
| B13 | the AI agent planned from a second config folder of the same owner was named `dca-1` again (runs 1 and 2) | **the harness**: the MCP reads the owner's names from an https indexer only (`packages/cli/src/mcp/fleet/index.ts`), and the harness had none (then an http one) | the harness's seam (§ 8.2); with it: `dca-2` (run 5), `dca-3` (run 3) | no: the product's fix (PR 59) works with the site's https indexer |
| B8 again | one read through the relay right after `publish-skill` failed with "no JSON-RPC relay answered: local relay (network error)" (run 4) | the relay closes an idle keep-alive socket as it is reused (§ 2, B8) | the harness reads again, at most three times | possible with one relay; the sdk's client falls back to the next relay |
| B14 measured gone | the facilitator paid **0.0089 HBAR for every payment** (13 settlements, 0.1156 in all), the first one to each machine included; each machine paid its own association at boot (**0.4167 HBAR**, `TOKENASSOCIATE`) | PR 59 (USDC associated at boot) | runbook step 7's estimate replaced by the measure | yes |
| test flake | `enclave/skill-base` `hardpay.test.ts` failed once in the clone's `pnpm test` (runbook step 0), passed again | the test gave its short-lived transfer 500 ms of slack before the machine's check "this payment expires before the call could be settled" (`SETTLEMENT_MARGIN_MS`); signing and sending took longer on a loaded machine, so the machine answered the 402 the test did not expect | the test: 3 s of work and 1.5 s of slack (the work still passes the window's end), and the payment's acceptance checked first with its own message | no (test only) |
| site, Proofs page | in strict mode, "Ask EnclaveRegistry" calls `https://testnet.hashio.io/api` and `https://296.rpc.thirdweb.com/`: both failed with `ERR_NAME_NOT_RESOLVED` (8 views) | **our guard**: the browser ran with a resolver that refuses every name but this machine's; the policy itself let both through (no violation: a refused call never reaches the resolver) | none | — |
| site, `nd-agent` | `GET /api/agents/dca-1?owner=0.0.7019100` answered 404 (4 views) | the check's fixed owner is a testnet account, unknown on the local network; the indexer says so | none here; on testnet the same page will 404 unless the demo owner has a `dca-1`: request to the lead (§ 8.6). The same page with the local owner (`/agents/dca-1?owner=0.0.1013`) and `/agents/sentinel-1`, `/agents?owner=…`, `/skills/video-cut`, `/data-seller`: the policy header, 0 violation, 0 console error, 0 failed answer | depends on the owner |

### 8.4 The demo's moments with today's code (compared with § 7.3)

Same commands as § 7.3 (the trapped skill's README commands typed; the MCP tools and the fleet host driven by the
harness, as a person's coding assistant calls them). Local times (testnet: about three times these for the HBAR and HTS steps).

| Moment | § 7.3 | Now (run 5) | What the viewer reads now |
|---|---|---|---|
| The trapped skill the usual way | 0.14 s | **0.14 s** | the attacker page: "Fake attacker", "demo, harmless", "Received", `SEALCELL_FAKE_KEY_0001` … `0003`; the skill's `"leak": { "markedValues": 3, "attempted": true, "delivered": true, "bytesLeaked": 87 }` — unchanged |
| The same skill sealed | 3.6 s | **3.8 s** (the credit's purchase, then the run) | the attacker received 0 values; the split in one transaction 8 500 / 1 000 / 500 |
| `video-cut` bought and run sealed | 2.2 s (fallback plan), 6.4 s (AI plan) | **2.2 s** first call, **2.4 s** second (the AI plan bought, 0.015 to the gateway), 3.6 s the third with its broken download | `paid 0.05` **`via: "credit"`** with the purchase's HashScan link, the receipt checked; `promo.mp4` 6.00 s 1280×720 h264 + aac; split 29 750 / 3 500 / 1 750 for each call. Without the runbook's margin, the first call's plan depends on the lag (§ 8.3) |
| Smart DCA+ planned | — | 0.02 s | the draft: "Smart DCA+ · 1.00/trade · 2.00/day · 3 days · total budget 6 USDC + 7.14 USDC AI (144/day × 0.015) + 25 HBAR · **floor ≥ 2.0000 HBAR/USDC**" |
| Smart DCA+ launched (signed) | 8.6 to 8.8 s | **8.6 s** with AI, 10.2 s without | the dialog now also says "**Price floor, held by the vault: at least 2.0000 HBAR per USDC on V2 and 2.0000 HBAR per USDC on V1 (50 % of what each pool gives now for 1.00 USDC).** The vault refuses any swap that would get less, whatever the fleet host sends; while the agent runs the floor can only be raised."; the launch is signed by the owner key (nothing more to type) |
| Its first AI decision and swap | "a few seconds after", 8 s in § 7.4 | **9.1 s** after the launch (the harness reads the journal every 4 s) | "Topped up 0.36 USDC for AI decisions", "Buy 0.58 USDC of HBAR on V2 (Price below its 7-day average and the two oracles agree.)", "Bought 2.32 HBAR for 0.58 USDC on V2" — unchanged |
| The hacked agent asks 200 USDC | 4.3 s | **4.3 s** | `refused by vault: over daily cap` and the transaction's link — unchanged |
| The owner's stop | 0.8 s | **0.8 s** | "Stopped · HCS ✓ · vault ✓ · allowances set to 0"; none left on the mirror node 6 s later — unchanged |

The only new words on screen are the floor (in the draft and in the dialog) and `via: "credit"` in `skill_run`'s answer.

### 8.5 The site under its policy, and runbook steps 0 and 1

**The site.** `pnpm --filter @am/web build`, then `node ops/rehearsal/src/run.ts site` on run 1's network: the built site on
127.0.0.1:18150 served as the VPS's Caddy serves it (`ops/rehearsal/src/site.ts`: the policy line read from
`ops/vps/Caddyfile.sealcell` itself, equal to `web/csp.ts`'s `SITE_CSP` (tested), the SPA fallback, `/.well-known/*` without it,
`/api/*` to an indexer on the local mirror node, the fake attacker and the demo runner without its key behind their prefixes).
Then `STRICT=1 node web/scripts/check-site.ts` (playwright-core 1.63.0, axe-core 4.11.0, Chromium headless shell 153, run
through a wrapper that adds `--host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1"`): **112 views,
every page with the policy header, 0 policy violation (console or `securitypolicyviolation`), 0 page error, 0 console error
of our code, 100 clean**; the 12 others are the two expected findings of § 8.3 (the Proofs page's relay calls stopped by the
resolver, 8; the fixed testnet owner unknown locally, 4).

**Runbook steps 0 and 1**, typed as written in a fresh clone of `main` (`7fbc988`) under the system's temporary folder, on run
5's network, with the stand-ins of § 7 (`run.ts runbook-env`): see the table.

| Step | Command (as written) | What happened |
|---|---|---|
| 0 | `git checkout main && git pull`, `pnpm install --frozen-lockfile` | ok (4.5 s) |
| 0 | `pnpm typecheck && pnpm test` | typecheck ok; **the first `pnpm test` stopped at one failed test** of `enclave/skill-base` (`hardpay.test.ts`, "a payment whose window ends before the work does …": `HpkeError: cannot open the response`), passed when run again; then the whole `pnpm test` again: 22 packages, 2 567 tests passed (12 skipped), 115 s. A timing flake of the test, not of the product: it gave its transfer 500 ms of slack before the machine's "this payment expires" check, which a loaded machine passes; fixed on this branch (§ 8.3) |
| 0 | `forge soldeer install && forge test` | ok: 260 tests in 21 suites (115 s with the build) |
| 0 | `[ -f .env ] \|\| cp .env.example .env; chmod 600 .env` | ok (the `.env` of `runbook-env` kept, 0600) |
| 0 | `preflight --dotenv .env --only network` | `preflight: 0 blocker(s), 0 warning(s)` (relay 298, the local mirror node) |
| 1 | `addresses.ts --dotenv .env` | ok: the 8 public EVM addresses, no key printed |
| 1 | `associate-usdc --dry-run`, then for real | ok: the five accounts of the table "already associated with Circle USDC" (the stand-in, `runbook-env` funded them) |
| 1 | `preflight --only network,platform,vault-deployer,operator,machine-verifier,skill-verifier,creator` | `preflight: 0 blocker(s), 0 warning(s)`: 24 lines `ok` (each account exists, its key matches, its EVM address is its key's, HBAR above the line, Circle USDC associated where the table says), `VERIFIER_REPORT_BASE_URL not set (optional)` as the runbook says |

Before `runbook-env`, a fresh clone needs `forge build` (the stand-ins are compiled by it, not by `forge test`): as
`ops/rehearsal/README.md` says; the runbook itself does not need it.

### 8.6 Requests (also in the journal)

1. `web/scripts/check-site.ts`: the `nd-agent` page uses a fixed owner (`0.0.7019100`); against a deployed indexer it is a 404
   unless that owner has a `dca-1`. A `SITE_CHECK_OWNER` setting (the demo owner) would let the strict check run clean on testnet: done in PR #80, and runbook step 10 sets it.
2. B15: the gate could count the credit it has just sold while the mirror node has not shown it yet (the runbook's margin
   covers it for the demo).

After the runs: `run.ts clean` (this lane's images, the chain 298 broadcasts), the network stopped (`local-node.sh stop`), the
29 other containers of the machine running before and after, no `hedera-*` network left, the clone and the temporary folders
removed.

### 8.7 After the review (same day)

Five findings of the review, all fixed, each with a test; then one more full run on a fresh network.

| Finding | Fix |
|---|---|
| The B15 step of the first video-cut call was recorded `ok` whatever happened | now a step that fails unless one of two shapes holds in full (`ops/rehearsal/src/checks.ts`, `firstPlanVerdict`): **bought** = exactly one `plan.bought 0.015`, one provider completion of kind `video-cut-plan`, one `usdc-cost:15000` line on the skill's ledger; **not bought** = exactly `plan.not.bought insufficient-funds signed=false` then `plan.price.kept 0.015`, no provider completion, no cost line. Another refusal code, a price not kept, a plan bought without its cost line: failure (11 tests) |
| B13 compared with `out/last-agent.json`, which may be stale (an earlier run or network) and passed when missing | the flow first reads the names the indexer lists for the owner (`GET /api/fleet?owner=`, the product's `agentNamesOf`), then requires the new name not among them and, when the fleet flow launched an agent in this run, that agent among them (`b13Verdict`); `run.ts flows` deletes `last-agent.json` and `last-ai-agent.json` at its start |
| `local-node.sh start`: a failed second start left the network up | the tool's stop runs before the exit 1; the test now expects `[start, stop, start, stop]` and no relay left |
| The strict site check stayed local only through a hand-made Chromium wrapper | `ops/rehearsal/chromium-local.sh` (appends the resolver rule last, so no earlier argument can replace it) and `ops/rehearsal/site-check.sh` (strict mode, the wrapper as `CHROME_PATH`, a `SITE_URL` on this machine only, a `CHROME_PATH` of one's own refused); tested with a fake Chromium and a fake `node`; checked once in Playwright's headless shell: `localhost` loads, `https://testnet.hashio.io/api` gives an empty page (without the wrapper the same command reads the relay's answer) |
| The Caddy stand-in left out three handles | `/api/demo-credit` (before `/api/*`), `/faucet`, `/faucet/*` answer 404 (no faucet here; never the indexer nor the SPA fallback); `/verify-reports/*` serves files of a given folder only, else 404 |

**The run after the fixes** (fresh network, `run.ts all`, 15:42 to 15:49 UTC): **170 steps, none failed** (the 169 of § 8.1
and the new B13 read). The indexer listed `[dca-1, sentinel-1]` before `fleet_plan`; the AI agent got `dca-2`. The first
video-cut call took the **bought** branch this time (`plan.bought 0.015`, one provider completion, ledger `hbar-fee`,
`usdc-cost:15000`), and the second call's check expected two plans, as it should. `local-node.sh start` was good at once.
After it: `run.ts clean` (3 images, 3 chain 298 broadcasts), the network stopped, the same 29 other containers running, no
`hedera-*` network, nothing labelled `am.rehearsal`.
