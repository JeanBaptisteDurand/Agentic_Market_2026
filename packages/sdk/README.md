# `@am/sdk`: the shared contracts and small libraries

The formats every lane exchanges, as zod schemas with their TypeScript types (`XxxSchema` and
`Xxx`), and the small libraries they all need. Every other package imports from `@am/sdk`; none
redefines its types. The product's names are `BRAND` (`name`: `sealcell`, the technical name; `displayName`: Sealy, shown on screen), never hard-coded.

- **Entry point:** `src/index.ts` (the only export, `"."`).
  - `src/contracts/`: the data contracts: deployments, skill manifest, receipt, ledger line, birth
    certificate, vault rules, agent state, HCS messages, fleet API and tools, bridge status,
    ERC-8004, measurement, and primitives such as `publicMachineUrl`.
  - Hashing and signing: `canonicalJson`, `eip712`, `receipts`, `birthCertificate`, `rules`
    (`buildVaultRules`, `canonicalRulesJson`, `rulesHash`), `quoteKey`, `ledger`, `hpke`
    (`sealRequest` and the reply's `sealResponse`, RFC 9458 style).
  - Hedera: `ids` (`0.0.x` and long-zero addresses), `hashscan`, `amounts`, `hcs`, `mirrorNode`,
    `jsonRpc` (several relays, falls back to the next).
  - Safety rules: `caps` (I11), `aiPricing`, `payTo` (I16), `textFilter` (I4), `agentState`.

## What it guarantees

- One canonical JSON (`canonicalJson`): what is hashed or signed has a single byte form.
- `rulesHash` is the keccak256 of the exact `set-rules` text, which is what the vault's `policyOf` returns.
- Receipts and birth certificates are EIP-712 typed data that the contracts check with `ecrecover`.
- `publicMachineUrl` accepts only a public https host name: no http, IP address, user, query,
  fragment or special-use host (`localhost`, `.internal`, `.test`, `.example`…).
- It reaches the network only through its mirror node and JSON-RPC clients, at the URLs you give them.

## Test

```sh
pnpm --filter @am/sdk typecheck
pnpm --filter @am/sdk test                     # offline
SDK_LIVE_TESTS=1 pnpm --filter @am/sdk test    # adds read-only testnet checks
```

Every JSON example in `docs/contracts/` is parsed by its schema (`test/docsExamples.test.ts`).

## Docs

The formats in prose: [`docs/contracts/`](../../docs/contracts/README.md), for example
`deployments.md`, `hcs-messages.md`, `receipts.md`, `fleet-api.md` and `fleet-tools.md`. The
specs (in French): [`docs/specs/`](../../docs/specs/00-index-fr.md); the invariants I1 to I18:
[`ARCHITECTURE.md` § 4](../../docs/specs/plans/ARCHITECTURE.md).
