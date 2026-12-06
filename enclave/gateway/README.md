# `@am/gateway`: the private inference gateway (role `inference`)

A sealed machine on the enclave kit that sells AI calls. The local bridge (`sealcell up`) and the
agents send it requests sealed to its admitted HPKE key. It forwards them to RedPill on a pinned
channel, only while the provider's GPU attestation is verified. Spec S2 § 2, flows F2 and F3.

- **Entry points:** `src/main.ts` (the machine, `node enclave/gateway/src/main.ts`; settings at its
  top) and `src/index.ts` (`installGateway`, models and prices in `models.ts`, the provider guard in
  `provider.ts`, credits in `credits.ts`, the daily budget in `budget.ts`).
- **Routes:**
  - in the clear: `GET /v1/models`, `GET /model-attestation`, `POST /v1/credits` (x402), and the
    kit's `/attestation`, `/health` and `/.well-known/agent-registration.json`;
  - sealed (`POST /sealed/v1`, inner paths): `/v1/chat/completions` (OpenAI format) and
    `/v1/messages` (Anthropic format), paid by a credit token or by one x402 payment per call.
- **Image:** `enclave/deploy/docker/machine.Dockerfile` with `PACKAGE=@am/gateway`; its compose
  comes from `enclave/deploy` (`compose.ts --role inference`).

## What it guarantees

- Nothing is forwarded to a provider whose GPU check failed or expired: the gateway answers 503 (I2).
- Each call is priced by the size of the sealed body the machine actually reads, never by a header.
  The 402 asks for that exact amount.
- Each paid call gets a receipt signed by the admitted key, carrying `gpuCheckHash`, and one ledger line (I9).
- A credit pack bought with `{"proof": "v2"}` (the site's chat) is spent by single-use proofs only:
  each names its sealed message's `enc` and units, the kit serves one message per `enc`, and the
  pack itself remembers the `enc`s it spent, even once the kit's replay guard has forgotten them. A
  pack bought without it keeps the v1 proof (the bridge) exactly as before (`credits.ts`, `test/creditProofV2.test.ts`).
- No prompt or answer is logged. Past the daily provider budget, it answers 503 before forwarding.
- The gateway sends no EVM transaction of its own. The kit's boot writes (`setOperator`, ERC-8004)
  use `estimateGasLimit` (B2; checked by `test/evmWrites.test.ts`).

## Test

```sh
pnpm --filter @am/gateway typecheck
pnpm --filter @am/gateway test    # offline: fake provider, facilitator and chain
```

## Docs

[`docs/contracts/enclave-api.md`](../../docs/contracts/enclave-api.md) (the gateway's routes, credit
tokens, `/model-attestation`, price by size), [`receipts.md`](../../docs/contracts/receipts.md),
spec [`S2-enclaves.md`](../../docs/specs/S2-enclaves.md) § 2.
