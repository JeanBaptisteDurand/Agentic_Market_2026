# Contracts (Hedera testnet, EVM)

The Solidity contracts of [spec S1](../docs/specs/S1-contrats-hedera.md), built and tested with Foundry. Invariants are those of [`ARCHITECTURE.md` § 4](../docs/specs/plans/ARCHITECTURE.md); each one has named tests (`test_I7_…`, `test_I14_…`).

| Contract | What it does | Invariants |
|---|---|---|
| `EnclaveRegistry` | Admits a machine key for a role for 8 days, after Intel's proof: route A (on-chain DCAP with Automata's verifier) or route C (an admission signed by our verifier). Only dstack 0.6.6 production system images and exact compose hashes are allowed. Answers ERC-8004 validation requests (`tdx-dcap`). | I13 (at `allowImage`), I14, P1 verdict |
| `SkillRegistry` | Skills, versions, fingerprints, price, split, status (`pending`, `verified`, `flagged`, `rejected`, `revoked`). | I13 |
| `ReceiptVotes` | One vote per signed machine receipt, only by its payer, weighted by the amount paid. | I10 |
| `AgentVault` | The spending rules of one online agent, without custody: per-token 24 h caps and per-operation maximums, a `topUp` sub-cap, allowed recipients, both SaucerSwap routers, end date, pause, kill, a `guardian` that can only pause, the owner's approval above a soft limit. | I6, I7, I8, I17, I18 |
| `AgentVaultFactory` | Creates one vault per launch, owned by the caller. | |

ABIs for the TypeScript side: [`abi/`](abi/) (generated, committed; CI checks they are current).

## Build and test

Use the Foundry of `~/.foundry/bin` (1.5.1); another `forge` may be first in your `PATH`.

```sh
cd contracts
~/.foundry/bin/forge soldeer install     # once: forge-std 1.12.0 and OpenZeppelin 5.5.0, kept out of git
~/.foundry/bin/forge build --sizes       # fails if a contract is over 24 KB (Hedera's limit too)
~/.foundry/bin/forge test                # offline, no key, mocks for HTS tokens, DCAP, ERC-8004, routers
~/.foundry/bin/forge lint src
script/export-abi.sh                     # after changing a contract; commit abi/
```

## Hedera specifics

- Tokens are used through their ERC-20 facade at their long-zero address: Circle USDC `0.0.429274` = `0x…068cda`, SaucerSwap USDC `0.0.5449` = `0x…1549` (6 decimals). Allowances are HIP-336. **Hedera USDC has no `permit` and no EIP-3009**: no contract uses them. Token calls must return `true` (`TokenCalls`): an address without code fails instead of doing nothing.
- **HTS association** goes through the system contract at `0x167`, which does not exist in a local EVM. It is isolated in `AgentVault.associateTokens()` / `associate(token)` (owner only), called once after the vault is created, never by the factory, and never against the real system contract in local tests (one test puts a stand-in at `0x167`).
- 15 M gas per transaction; contracts under 24 KB (largest: `AgentVaultFactory`, 22.2 KB); no P-256 precompile (Automata's verifier uses daimo's, already on testnet). Only used gas is paid.
- Revert reasons are plain strings (for example `AgentVault: over daily cap`), so HashScan shows them on `CONTRACT_REVERT_EXECUTED` without a verified ABI.

## Deploy to Hedera testnet

Nothing here has been run on Hedera yet. Keys come from the environment only (`.env` is git-ignored); never put one on a command line.

```sh
cd contracts
set -a; . ../.env; set +a            # HEDERA_JSON_RPC_URL, PLATFORM_PRIVATE_KEY, VAULT_DEPLOYER_PRIVATE_KEY

# 1. Platform (JB, platform key): EnclaveRegistry, SkillRegistry, ReceiptVotes, wired together and to ERC-8004.
#    Optional env: DCAP_VERIFIER_ADDRESS (route A), MACHINE_VERIFIER_ADDRESS (route C), SKILL_VERIFIER_ADDRESS.
script/deploy.sh platform            # writes deployments/hedera-testnet.json

# 2. Vault factory (vault deployer key, never the platform key).
script/deploy.sh factory             # adds AgentVaultFactory to deployments/hedera-testnet.json

# 3. A vault (the VAULT_DEPLOYER_PRIVATE_KEY account becomes its owner), then its HTS association.
VAULT_RULES_FILE=script/vault-rules.example.json script/deploy.sh vault   # writes deployments/vault-<owner 0.0.x>.json
```

`deploy.sh` runs `forge script … --broadcast --slow`, then `node script/record-deployment.mjs`, which reads the broadcast file and the mirror node (contract id `0.0.x`) and merges the result into `deployments/` in the shared format. If the relay refuses EIP-1559 transactions, add `--legacy` in `deploy.sh`.

After test S3, allow the system image and each role's image (once per role and per VM size):

```sh
ROLE=inference MRTD=0x… RTMR0=0x… RTMR1=0x… RTMR2=0x… COMPOSE_HASH=0x… \
  ~/.foundry/bin/forge script script/AllowImage.s.sol:AllowImage --rpc-url "$HEDERA_JSON_RPC_URL" --broadcast --slow
```

Check the compose first: no `dev-box` (no service with `privileged`, `pid: host`, `network_mode: host` or `uts: host`), and `public_logs: false`, `public_sysinfo: false` (I14). For `skill:<id>`, the image must be the one the verifier built and set to `verified` or `flagged` in `SkillRegistry`, or `allowImage` reverts (I13).

Then, for the vault owner: give the vault one HIP-336 allowance per token (the total budget), and associate the owner with WHBAR `0.0.15058` to receive swap output.

## Formats other lanes sign or compute

All signatures are EIP-712 with the domain `EIP712Domain(string name,string version,uint256 chainId)`, `name = "sealcell"` (`src/libraries/Brand.sol`, equal to `BRAND.name` in `packages/sdk`), `version = "1"`, `chainId = 296`. There is no `verifyingContract`.

| What | Value |
|---|---|
| REPORTDATA[0:32] (enclave kit) | `sha256(address ‖ hpkePublicKey(32 bytes) ‖ utf8(role))`, see `EnclaveRegistry.reportDataFor` |
| `osId` | `keccak256(MRTD ‖ RTMR1 ‖ RTMR2)` (48 bytes each) |
| `imageId` | `keccak256(MRTD ‖ RTMR0 ‖ RTMR1 ‖ RTMR2 ‖ composeHash)`, `composeHash = sha256(app-compose.json)` |
| Route A compose hash | read in MRCONFIGID, as dstack writes it when its VMM sets `use_mrconfigid`: `0x01 ‖ composeHash ‖ 15 zero bytes` |
| Route C admission (verifier key) | `Admission(address key,string role,bytes32 hpkeKey,bytes32 imageId,bytes32 quoteHash,uint64 hcsTopic,uint64 hcsSequence,uint64 expiresAt,address registry)`; `registry` = the EnclaveRegistry address it is for; `quoteHash = keccak256(raw quote)`, a new quote for each admission (a quote admits once, either route); expiry at most 8 days ahead and never earlier than the key's current one; each signature is used once |
| Machine receipt (`ReceiptVotes`) | `Receipt(uint16 version,string role,string skillVersion,address payer,uint256 amount,string payment,bytes32 requestHash,bytes32 responseHash,bytes32 gpuCheckHash,uint64 timestamp,bytes32 nonce)`; the receipt hash (on HCS) is the EIP-712 digest |
| Birth certificate (fleet host) | `BirthCertificate(address agent,address owner,bytes32 templateHash,bytes32 rulesHash,address vault,uint64 bornAt)`; must cite the vault, its owner and its current `policyOf()` |
| Vault rules hash (`policyOf`) | opaque to the contract; `CreateVault.s.sol` uses `keccak256` of the rules JSON file's exact bytes, the bytes published as the first `set-rules` message |
| ERC-8004 verdict | `validationResponse(requestHash, 100, responseURI, admissionHash, "tdx-dcap")` (route A) or `"tdx-dcap-verifier"` (route C), only for a key admitted now that owns the identity and is its `agentWallet` |

## Gas (local, with mocks)

`createVault` ≈ 4.1 M (about 7 test HBAR, once per launch) · `registerAgent` ≈ 0.14 M · `pay` ≈ 0.15 M · `topUp` ≈ 0.19 M · `swap` ≈ 0.13 to 0.34 M with mock routers · `admitAttested` ≈ 0.21 M · `admit` ≈ 0.31 M plus Automata's verifier (≈ 7 M, to measure at test S2) · `answerValidation` ≈ 0.27 M · `vote` ≈ 0.17 M.
