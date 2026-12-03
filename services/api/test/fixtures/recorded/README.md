# Recorded mirror-node responses

Responses of the public Hedera testnet mirror node (`https://testnet.mirrornode.hedera.com`),
recorded read-only on 2026-12-03, used as the shapes of the fake mirror node in `../../fakeMirror.ts`:

| File | Request |
|---|---|
| `account.json` | `GET /api/v1/accounts/0.0.11699063?transactions=false` |
| `allowances.json` | `GET /api/v1/accounts/0.0.11699063/allowances/tokens?limit=2` |
| `contract.json` | `GET /api/v1/contracts/0x0000000000000000000000000000000000159398` (SaucerSwap SwapRouter V2) |
| `contract-logs.json` | `GET /api/v1/contracts/0.0.1414040/results/logs?limit=1&order=desc` |
| `token.json` | `GET /api/v1/tokens/0.0.429274` (Circle USDC) |
| `topic-messages.json` | `GET /api/v1/topics/0.0.11717879/messages?limit=1&order=asc` |
| `transactions-consensuscreatetopic.json` | `GET /api/v1/transactions?account.id=0.0.11699063&transactiontype=CONSENSUSCREATETOPIC&result=success&order=asc&limit=2&timestamp=gte:…` |

Third-party contents are replaced by neutral values (message bodies, memos, an alias, public
keys, hashes, the bytecode); field names, nesting, types and ids are as recorded.
