# Deployments files

Written by the deploy scripts, read by every lane. Format fixed by the lead (COMMON.md).
Schemas: `DeploymentsSchema`, `VaultDeploymentSchema` (`@am/sdk`).

## `deployments/hedera-testnet.json`

Owner: lane A (JB). One file for the network.

| Field | Type | Meaning |
|---|---|---|
| `network` | `"hedera-testnet"` | the only network we use |
| `chainId` | `296` | Hedera testnet EVM chain id |
| `updatedAt` | ISO date-time | last write |
| `contracts.<Name>` | object | one deployed contract: `address` (EVM), `contractId` (`0.0.x`), `deployTx` (EVM hash of the deploy transaction, 32 bytes) |
| `contracts.EnclaveRegistry`, `SkillRegistry`, `ReceiptVotes` | object, optional each | our three contracts; other names are allowed: the contracts lane adds `AgentVaultFactory` |
| `external.usdc` | object | Circle USDC: `tokenId` `0.0.429274`, its long-zero `address`, `decimals` 6. All payments. |
| `external.saucerUsdc` | object | SaucerSwap test USDC `0.0.5449`: only for the night agent's swaps |
| `external.erc8004` | object | the three ERC-8004 registries (identity, reputation, validation) |
| `external.saucerswap` | object | `swapRouterV2`, `quoterV2`, `routerV1`: `contractId` and `address` |
| `external.oracles` | object | `chainlinkHbarUsd`, `supraPush` |
| `external.daimoP256Verifier` | address | the P-256 verifier already on testnet |
| `topics.machines`, `topics.skills`, `topics.verify` | `0.0.x`, optional each | our three platform topics (hcs-messages.md) |

Each contract and topic is optional so that a partly deployed file still parses; a topic is
`""` until it is created, and a `contractId` is `""` while the mirror node does not know it
(as `contracts/script/record-deployment.mjs` writes them). Read one with
`requireContract(deployments, "EnclaveRegistry")`, `requireContractId(…)` or
`requireTopic(deployments, "machines")`: they throw a `MissingDeploymentError` that names what is
missing.

The `external` block is also exported as the constant `HEDERA_TESTNET_EXTERNAL`; a test checks
that every token and SaucerSwap id matches its long-zero address
(`0x` + the entity number in hex, padded to 40 digits: `toLongZeroAddress("0.0.429274")` →
`0x0000000000000000000000000000000000068cda`), and that every mixed-case address has a valid
checksum.

<!-- schema: DeploymentsSchema -->
```json
{
  "network": "hedera-testnet",
  "chainId": 296,
  "updatedAt": "2026-12-04T10:00:00Z",
  "contracts": {
    "EnclaveRegistry": {
      "address": "0x00000000000000000000000000000000006b1a01",
      "contractId": "0.0.7019009",
      "deployTx": "0x0000000000000000000000000000000000000000000000000000000000000001"
    },
    "SkillRegistry": {
      "address": "0x00000000000000000000000000000000006b1a02",
      "contractId": "0.0.7019010",
      "deployTx": "0x0000000000000000000000000000000000000000000000000000000000000002"
    },
    "ReceiptVotes": {
      "address": "0x00000000000000000000000000000000006b1a03",
      "contractId": "0.0.7019011",
      "deployTx": "0x0000000000000000000000000000000000000000000000000000000000000003"
    }
  },
  "external": {
    "usdc": { "tokenId": "0.0.429274", "address": "0x0000000000000000000000000000000000068cda", "decimals": 6 },
    "saucerUsdc": { "tokenId": "0.0.5449", "address": "0x0000000000000000000000000000000000001549", "decimals": 6 },
    "erc8004": {
      "identity": "0x8004A818BFB912233c491871b3d84c89A494BD9e",
      "reputation": "0x8004B663056A597Dffe9eCcC1965A193B7388713",
      "validation": "0x8004Cb1BF31DAf7788923b405b754f57acEB4272"
    },
    "saucerswap": {
      "swapRouterV2": { "contractId": "0.0.1414040", "address": "0x0000000000000000000000000000000000159398" },
      "quoterV2": { "contractId": "0.0.1390002", "address": "0x00000000000000000000000000000000001535b2" },
      "routerV1": { "contractId": "0.0.19264", "address": "0x0000000000000000000000000000000000004b40" }
    },
    "oracles": {
      "chainlinkHbarUsd": "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a",
      "supraPush": "0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917"
    },
    "daimoP256Verifier": "0xc2b78104907F722DABAc4C69f826a522B2754De4"
  },
  "topics": { "machines": "0.0.7019020", "skills": "0.0.7019021", "verify": "0.0.7019022" }
}
```

## `deployments/vault-<owner 0.0.x>.json`

Owner: lane C (and the night agent N2-A). One file per owner.

| Field | Type | Meaning |
|---|---|---|
| `owner` | `0.0.x` | the owner account (the vault's owner) |
| `vault` | object | `address`, `contractId`, `deployTx`, as for a contract above |
| `rulesHash` | `0x` + 64 lowercase hex | keccak256 of the exact bytes of the rules JSON text (canonical when we write it); equals the vault's `policyOf()` (hcs-messages.md § rules) |
| `updatedAt` | ISO date-time | last write |

<!-- schema: VaultDeploymentSchema -->
```json
{
  "owner": "0.0.7019100",
  "vault": {
    "address": "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4",
    "contractId": "0.0.7019502",
    "deployTx": "0x0000000000000000000000000000000000000000000000000000000000000009"
  },
  "rulesHash": "0x84dbe720533a2bbeb14259414747f32023ed52fa10201837d07c0e7729ad809c",
  "updatedAt": "2026-12-04T23:10:00Z"
}
```

## Relays and the mirror node

Not in the file, but every reader needs them (`HEDERA_TESTNET`, `PUBLIC_RELAYS`, `serverRelays`):

- mirror node: `https://testnet.mirrornode.hedera.com` (no key);
- JSON-RPC, in this order: Hashio `https://testnet.hashio.io/api`, then the keyed backup relay
  (server side only, from the server's `.env`), then `https://296.rpc.thirdweb.com`;
- code that runs on a user's machine (bridge, MCP, panel) never gets a keyed URL:
  `createJsonRpcClient({ relays: PUBLIC_RELAYS })`.
