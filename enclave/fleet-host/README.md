# `@am/fleet-host`: where online agents are born and run (role `fleet-host`)

A sealed machine on the enclave kit. It holds up to 5 agents. Each agent's key is born in the
machine, and the host signs its birth certificate with its admitted key, citing the owner's
`AgentVault`. Each agent runs its recipe turn by turn. Spec S6, flow F7.

- **Entry points:**
  - `src/main.ts` (the machine; boot in `src/boot.ts`) and `src/index.ts`;
  - the host: `createFleetHost` in `host/fleetHost.ts`, the executor in `host/executor.ts`, the
    agent's AI bought from the gateway in `host/gatewayAi.ts`;
  - the chain: SaucerSwap V1/V2, the oracles and the vault in `chain/`;
  - the API: `server.ts` and `api.ts`.
- **Recipes** (`@am/fleet-host/recipes`): Smart DCA+, the Sentinel, the threshold order.
- **Routes:** `GET /health` and `GET /agents/<address>` in the clear; `POST /agents` (launch) and
  `POST /agents/<address>/activate` are sealed; plus the kit's routes.
- **Image:** `deploy/fleet-host.Dockerfile`. `deployments/hedera-testnet.json` must be in the build
  context. Without `EnclaveRegistry`, the host stops at boot with "not deployed yet".

## What it guarantees

- The owner's money never sits in the host: it stays on the owner's account, behind two HIP-336
  allowances and the vault's caps.
- The vault accepts an agent key only with a birth certificate signed by an admitted fleet host for
  that vault (I6).
- Before every action, the executor checks the recipe's allowed functions and the vault's state.
  The vault refuses anything outside its rules (I7).
- The owner can always stop the agent without the host (I8). The Sentinel can only pause (I17).
  Above the soft limit, nothing runs without the owner's approval (I18).
- The agents' EVM writes use fixed gas limits (`GAS` in `host/executor.ts`, `REGISTER_GAS` 3 M),
  never the relay's estimate, which lags (B2). Plan each agent's HBAR at about 2 HBAR per swap: on testnet, `dca-5`'s
  swaps cost 1.85 to 1.95 HBAR each (December 5; 0.67 was the local network's figure, `docs/guarantees.md`).

## Test

```sh
pnpm --filter @am/fleet-host typecheck
pnpm --filter @am/fleet-host test    # offline; test/e2e.test.ts runs the MCP side and the host together
```

## Docs

[`docs/contracts/fleet-host-api.md`](../../docs/contracts/fleet-host-api.md),
[`fleet-api.md`](../../docs/contracts/fleet-api.md), [`fleet-tools.md`](../../docs/contracts/fleet-tools.md),
[`receipts.md`](../../docs/contracts/receipts.md) (birth certificates), spec
[`S6-flotte.md`](../../docs/specs/S6-flotte.md).
