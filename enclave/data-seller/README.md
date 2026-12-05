# `@am/data-seller`: an agent that sells data and pays for its own AI (role `data-seller`)

A sealed machine on the enclave kit. It sells a signed Hedera DeFi snapshot over x402 (two oracles,
SaucerSwap V1 and V2 quotes; 0.02 USDC a call by default). From its earnings, it buys its own AI
summaries from the gateway. Spec S6 § 2 ter. Testnet only. Data, not advice.

- **Entry points:**
  - `src/main.ts` (the machine; settings in `src/env.ts`: prices, adaptive step and cap, balance
    check, gateway URL) and `src/index.ts`;
  - the routes in `seller.ts`, the snapshot in `snapshot.ts`, the adaptive price in `pricing.ts`,
    the checked AI summary in `summary.ts`;
  - `src/cli/compose.ts` (`pnpm --filter @am/data-seller compose`) builds its compose.
    The example config is `deploy/data-seller.example.json`.
- **Routes:**
  - `GET` or `POST /v1/snapshot`: x402 `exact`, Circle USDC `0.0.429274`; the receipt comes back in
    `x-receipt`;
  - the same snapshot sealed, through `POST /sealed/v1`, inner path `/v1/snapshot`;
  - `GET /v1/snapshot/status`, free.

## What it guarantees

- The machine rules: no SSH and only our exact compose (I14).
- When it buys a summary, it seals the request only to a gateway admitted now for `inference`, with
  the HPKE key read on chain (I1). It pays only if the `payTo` is admitted now and is the gateway's
  ERC-8004 `agentWallet` (I16).
  It refuses any summary price other than 0.015 USDC before signing.
- The AI summary states facts only: no advice words, and every number must be one of the facts sent
  to the model. Otherwise, it sells the plain numbers.
- A snapshot with no fact at all is not sold (503, nothing charged), and neither is one asked while
  the adaptive price has stopped sales.
- The admission publishes the machine's public URL in `machine-proof` (when it is a public https
  host). The indexer (`/api/machines`) and `well-known` read it from there; the site's
  `/data-seller` page (a tab of the front's Proofs page since December 5) shows it (`GET <url>/v1/snapshot`).

## Test

```sh
pnpm --filter @am/data-seller typecheck
pnpm --filter @am/data-seller test    # offline
```

## Docs

[`docs/contracts/data-seller.md`](../../docs/contracts/data-seller.md) (routes, the signed snapshot,
how to buy one), [`enclave-api.md`](../../docs/contracts/enclave-api.md), spec
[`S6-flotte.md`](../../docs/specs/S6-flotte.md) § 2 ter.
