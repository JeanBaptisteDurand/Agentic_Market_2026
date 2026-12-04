# `@am/enclave-kit`: what every sealed machine shares

The base of every machine that runs in an Intel TDX enclave on Phala (dstack 0.6.6): the inference
gateway, the fleet host, the data seller and each sealed skill. Spec S2 § 1, flow F1.

- **Entry points:**
  - `src/index.ts`: `Machine`, `createMachineFromEnv`, `readMachineEnv` and `serveMachine`
    (`machine.ts`, `runtime.ts`); keys (`keys.ts`); REPORTDATA and the Intel proof (`reportData.ts`,
    `attestation/`); the sealed HTTP endpoint (`sealed.ts`); the x402 server (`x402.ts`); receipts
    and the HCS ledger (`receipts.ts`, `ledger.ts`); admission and ERC-8004 (`admission.ts`,
    `erc8004.ts`); gas limits (`gas.ts`: `estimateGasLimit`, `gasWithMargin`); `HostKit` for the
    fleet host (`hostKit.ts`).
  - `@am/enclave-kit/testing`: test doubles for every network edge (x402 facilitator, payer,
    Hedera, a fake JSON-RPC relay). Nothing in it talks to a network.

## What it guarantees

- Keys are born in memory and never leave it; REPORTDATA = `sha256(address ‖ hpkeKey ‖ role)`
  binds them to the Intel quote.
- No paid call before `EnclaveRegistry.isAdmitted(address, role)`: before that, 503.
- Every paid call follows the same order: payment, work, settlement, a signed receipt, then one
  ledger line (I9).
- Logs hold sizes, durations and codes, never content.
- Every EVM write sets `gas` from `estimateGasLimit`: twice the relay's estimate, within
  100 000 to 14 M. The relay estimates on the mirror node's state, which lags (B2,
  `docs/rehearsal.md`).
- `TEE=mock` runs without a TEE; such a machine can never be admitted.

The boot order and the settings (`PORT`, `PUBLIC_URL`, `ENCLAVE_REGISTRY`, `MACHINE_OPERATOR`,
relays, facilitators) are listed at the top of `src/machine.ts` and `src/runtime.ts`.

## Test

```sh
pnpm --filter @am/enclave-kit typecheck
pnpm --filter @am/enclave-kit test    # offline
```

## Docs

[`docs/contracts/enclave-api.md`](../../docs/contracts/enclave-api.md) (routes, the sealed format,
`/attestation`), [`receipts.md`](../../docs/contracts/receipts.md),
[`hcs-messages.md`](../../docs/contracts/hcs-messages.md), [`contracts/README.md`](../../contracts/README.md)
(REPORTDATA, the receipt type), spec [`S2-enclaves.md`](../../docs/specs/S2-enclaves.md).
