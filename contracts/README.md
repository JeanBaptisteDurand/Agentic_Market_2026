# Contracts (Hedera testnet, EVM)

The Solidity contracts of [spec S1](../docs/specs/S1-contrats-hedera.md), built and tested with Foundry. Invariants are those of [`ARCHITECTURE.md` § 4](../docs/specs/plans/ARCHITECTURE.md); each one has named tests (`test_I7_…`, `test_I14_…`).

| Contract | What it does | Invariants |
|---|---|---|
| `EnclaveRegistry` | Admits a machine key for a role for 8 days, after Intel's proof: route A (on-chain DCAP with Automata's verifier) or route C (an admission signed by our verifier). Only dstack 0.6.6 production system images and exact compose hashes are allowed. Answers ERC-8004 validation requests (`tdx-dcap` by route A, `tdx-dcap-verifier` by route C, the tag of every verdict on testnet) and withdraws them once the key is no longer admitted. | I13 (at `allowImage` and live at every admission and read), I14, P1 verdict |
| `SkillRegistry` | Skills, versions, fingerprints, price, split, status (`pending`, `verified`, `flagged`, `rejected`, `revoked`). | I13 |
| `ReceiptVotes` | One vote per signed machine receipt, only by its payer, weighted by the amount paid; across redeployments too: each one names the one it replaces (`previous`, asked by `isUsed`), and its deployer then retires the old one (`retire(successor)`, once, only to a deployment that names it), which refuses every vote from then on while its reads keep working; the new one refuses every vote until then, so exactly one deployment takes votes at a time. | I10 |
| `AgentVault` | The spending rules of one online agent, without custody: per-token 24 h caps and per-operation maximums, a `topUp` sub-cap, allowed pay recipients, both SaucerSwap routers (never pay recipients), the exact swap routes the owner allows (venue + path, optional minimum rate, non-zero minimum output), end date, pause, kill, a `guardian` that can only pause, the owner's approval above a soft limit. | I6, I7, I8, I17, I18 |
| `AgentVaultFactory` | Creates one vault per launch, owned by the caller (`new AgentVault`, then `initialize(rules)`, in one transaction). | |

ABIs for the TypeScript side: [`abi/`](abi/) (generated, committed; CI checks they are current).

## Build and test

Use the Foundry of `~/.foundry/bin` (1.5.1); another `forge` may be first in your `PATH`.

```sh
cd contracts
~/.foundry/bin/forge soldeer install     # once: forge-std 1.12.0 and OpenZeppelin 5.5.0, kept out of git
~/.foundry/bin/forge build --sizes       # fails if a contract is over 24 KB (Hedera's limit too); via-IR: about 1 min
~/.foundry/bin/forge test                # offline, no key, mocks for HTS tokens, DCAP, ERC-8004, routers
~/.foundry/bin/forge lint src
script/export-abi.sh                     # after changing a contract; commit abi/
```

## Hedera specifics

- Tokens are used through their ERC-20 facade at their long-zero address: Circle USDC `0.0.429274` = `0x…068cda`, SaucerSwap USDC `0.0.5449` = `0x…1549` (6 decimals). Allowances are HIP-336. **Hedera USDC has no `permit` and no EIP-3009**: no contract uses them. Token calls must return `true` (`TokenCalls`): an address without code fails instead of doing nothing.
- **HTS association** goes through the system contract at `0x167`, which does not exist in a local EVM. It is isolated in `AgentVault.associateTokens()` / `associate(token)` (owner only), called once after the vault is created, never by the factory, and never against the real system contract in local tests (one test puts a stand-in at `0x167`).
- 15 M gas per transaction; contracts under 24 KB (largest: `AgentVaultFactory`, 24.1 KB, which holds the vault's creation code: it fits only with `via_ir = true` and the rules set in `initialize` rather than the constructor; any addition to `AgentVault` must be measured with `forge build --sizes`); no P-256 precompile (Automata's verifier uses daimo's, already on testnet). Only used gas is paid.
- Revert reasons are plain strings (for example `AgentVault: over daily cap`), so HashScan shows them on `CONTRACT_REVERT_EXECUTED` without a verified ABI.

## Deploy to Hedera testnet

Steps 1 and 2 below ran on Hedera testnet on December 4, 2026: the four contracts are in `deployments/hedera-testnet.json`. Keys come from the environment only (`.env` is git-ignored); never put one on a command line. Every script refuses any chain but Hedera testnet (296): `deploy.sh` checks the RPC's chain id first, each script checks `block.chainid`, and the recorder refuses a broadcast for another chain or older than the run.

```sh
cd contracts
set -a; . ../.env; set +a            # HEDERA_JSON_RPC_URL, PLATFORM_PRIVATE_KEY, VAULT_DEPLOYER_PRIVATE_KEY

# 1. Platform (JB, platform key): EnclaveRegistry, SkillRegistry, ReceiptVotes, wired together and to ERC-8004.
#    Optional env: DCAP_VERIFIER_ADDRESS (route A), MACHINE_VERIFIER_ADDRESS (route C), SKILL_VERIFIER_ADDRESS,
#    PREVIOUS_RECEIPT_VOTES_ADDRESS (on a redeploy: the ReceiptVotes it replaces, so no receipt votes twice; it
#    must have been deployed by the same platform key, which retires it right after, or the script stops).
#    The deploy and the retirement are two transactions: in between, the old one still takes votes and the new
#    one refuses them, so nothing is counted twice. The redeploy also makes a new EnclaveRegistry, and the new
#    ReceiptVotes checks signers there: a receipt not voted yet whose machine is not admitted again in the new
#    registry can no longer vote (the old deployment is retired). Admit the skill machines again first.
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

**Vault rules file** (`script/vault-rules.example.json`, its exact bytes are the rules hash): `recipients` lists the `pay` recipients only (the AI gateway); a SaucerSwap router there is refused (`AgentVault: a router is never a pay recipient`), the routers go in `routerV2` / `routerV1`. `swapRoutes` lists the only swaps the agent may make: `{ "venue": "V2" | "V1", "path": "0x…", "minRate": n }`, with the exact packed path (V2: token, 3-byte fee, token; V1: token, token) and `minRate` = least output per unit of input × 1e18, in the tokens' smallest units (0 = only a non-zero minimum; a JSON integer, or a decimal string above 2^53 − 1, as the sdk writes it: `parseJsonUint` reads both). The sdk builds this file (`buildVaultRules`, `canonicalRulesJson`): `test_createVault_readsTheSdkCanonicalRules` checks that the script reads its text and gets its hash. The example allows SaucerSwap USDC → WHBAR on the V2 pool at 0.3 % and on the V1 pair.

**Machine operators.** Sending an admission (`admit`, `admitAttested`) gives no right over the key: anyone may send a valid proof. The operator that may revoke a key (with the platform and the key itself) is named by `setOperator(key, operator)`, by the platform or by the key. Each quote admits once (either route), so a renewal needs a new quote. A quote is known by its `quoteKey` (`EnclaveRegistry.quoteKey`, `quoteKey` in `@am/sdk`): keccak256 of its signed part (header and TD report: the first 632 bytes of a v4 quote, `54 + body size` of a v5) followed by the `r` of its signature (the 32 bytes after the 4-byte auth data size). Appended bytes or a flipped `s`, which Automata's verifier accepts, do not make a new quote; an admission never replaces one that ends later. After `disallowImage` or `disallowOs`, allowing the image again does not bring old admissions back: the machines must be admitted again. Keys revoked in a registry stay revoked only there: a new registry needs its own `revoke` calls.

**Skills.** A `skill:<id>` machine is admitted only while a version of the skill with its image is `verified` or `flagged` in `SkillRegistry`: setting the version to `rejected` or `revoked` stops its machines at once (no `disallowImage` needed; a sibling version with the same image keeps them). Receipts already signed by such a machine still vote: they stand on real payments. The platform can give a squatted skill id to its real creator (`setCreator`).

## Formats other lanes sign or compute

All signatures are EIP-712 with the domain `EIP712Domain(string name,string version,uint256 chainId)`, `name = "sealcell"` (`src/libraries/Brand.sol`, equal to `BRAND.name` in `packages/sdk`), `version = "1"`, `chainId = 296`. There is no `verifyingContract`.

| What | Value |
|---|---|
| REPORTDATA[0:32] (enclave kit) | `sha256(address ‖ hpkePublicKey(32 bytes) ‖ utf8(role))`, see `EnclaveRegistry.reportDataFor` |
| `osId` | `keccak256(MRTD ‖ RTMR1 ‖ RTMR2)` (48 bytes each) |
| `imageId` | `keccak256(MRTD ‖ RTMR0 ‖ RTMR1 ‖ RTMR2 ‖ composeHash)`, `composeHash = sha256(app-compose.json)` |
| Route A compose hash | read in MRCONFIGID, as dstack writes it when its VMM sets `use_mrconfigid`: `0x01 ‖ composeHash ‖ 15 zero bytes`. Phala Cloud's machines carry version 3 (`0x03` and 32 other bytes, in all five of our machines' quotes on December 5), which route A refuses as written ([`docs/guarantees.md`](../docs/guarantees.md)) |
| Route C admission (verifier key) | `Admission(address key,string role,bytes32 hpkeKey,bytes32 imageId,bytes32 quoteHash,uint64 hcsTopic,uint64 hcsSequence,uint64 expiresAt,address registry)`; `registry` = the EnclaveRegistry address it is for; `quoteHash = quoteKey(raw quote)` (see "Machine operators"), a new quote for each admission (a quote admits once, either route); expiry at most 8 days ahead and never earlier than the key's current one; each signature is used once |
| Machine receipt (`ReceiptVotes`) | `Receipt(uint16 version,string role,string skillVersion,address payer,uint256 amount,string payment,bytes32 requestHash,bytes32 responseHash,bytes32 gpuCheckHash,uint64 timestamp,bytes32 nonce)`; the receipt hash (on HCS) is the EIP-712 digest |
| Birth certificate (fleet host) | `BirthCertificate(address agent,address owner,bytes32 templateHash,bytes32 rulesHash,address vault,uint64 bornAt)`; must cite the vault, its owner and its current `policyOf()`; the agent acts while its host is not revoked and the host's image and system image are allowed (`isAdmittedIgnoringExpiry(host, keccak256("fleet-host"))`), even after the host's 8 days |
| Large spend (I18, agent then owner) | `requestLarge(Pay or TopUp, token, to, amount)` or `requestLargeSwap(amountIn, amountOutMin, path, venue)` (event `LargeSwapRequested` shows the path and minimum to the owner); the owner calls `approve(id)` within 1 hour, only on the latest request of that action (`pendingRequestOf`) and only from the current agent; the same agent then has 30 minutes to make exactly that spend (same path and `amountOutMin` for a swap) |
| Vault rules hash (`policyOf`) | opaque to the contract; `CreateVault.s.sol` uses `keccak256` of the rules JSON file's exact bytes, the bytes published as the first `set-rules` message |
| ERC-8004 verdict | `validationResponse(requestHash, 100, responseURI, admissionHash, "tdx-dcap")` (route A) or `"tdx-dcap-verifier"` (route C), only for a key admitted now that owns the identity and is its `agentWallet`; the first answer fixes the key and role (`verdictOf`); `withdrawValidation(requestHash)` (anyone) writes response 0, same tag, once that key is no longer admitted |

## Gas (local, with mocks)

`createVault` ≈ 5.3 M with 2 or 3 swap routes (about 9 test HBAR, once per launch) · `registerAgent` ≈ 0.15 M · `pay` ≈ 0.16 M · `topUp` ≈ 0.21 M · `swap` ≈ 0.15 to 0.36 M with mock routers · `requestLargeSwap` ≈ 0.25 M · `admitAttested` ≈ 0.22 M · `admit` ≈ 0.32 M plus Automata's verifier (≈ 7 M, to measure at test S2) · `answerValidation` ≈ 0.32 M · `withdrawValidation` ≈ 0.07 M · `vote` ≈ 0.18 M · `retire` ≈ 0.05 M.
