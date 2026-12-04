# Local Hedera rehearsal (4/12/2026)

Before the team goes to testnet, the product's real code ran against a **local Hedera network**
(`@hashgraph/hedera-local` 2.40.2: consensus node 0.72.0, mirror node 0.151.0, JSON-RPC relay 0.75.0,
real HTS and HCS, EVM chain id 298). Every flow of the brief ran end to end; the bugs that only a real
network shows are listed in § 2 with their fix. How to run it: [`ops/rehearsal/README.md`](../ops/rehearsal/README.md).

**Result of the last full run** (§ 4, after the review fixes): 57 steps, none failed, the split checked as one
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
- **Only two scripts know this mode**, `create-topics` and `publish-skill` (`assertNetwork` in
  `ops/src/env.ts`; local relay only, no remote fallback; the Hedera SDK client is the local node through
  `networkClient`). Before either signs anything, `assertLocalNetworkLive` (`ops/src/localLive.ts`) asks the
  relay for its chain id (298 only: a localhost tunnel to testnet answers 296 and is refused) and the mirror
  node for its nodes (the local `0.0.3` must be listed). **Every other script refuses the mode outright**
  (`assertTestnet`): `associate-usdc` signs with a testnet client, so with the mode on it would have read the
  local mirror node and then sent a real testnet association (review, 4/12; now refused before any read).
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
