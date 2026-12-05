# deployments/

- `hedera-testnet.json`: **written by the deploy scripts** (`contracts/script/deploy.sh` and
  `record-deployment.mjs` for the contracts; `ops/scripts/create-topics.ts` for `topics`, and
  nothing else), read by every package. Commit it on `main` after each of those steps. It does not exist until the contracts are
  deployed: every reader then answers "not deployed yet" (the CLI's fleet tools `not-supported`,
  the bridge `not-deployed`, the site API `503 not-deployed`, the admission script and the fleet
  host refuse to start).
- `hedera-testnet.example.json`: the format (COMMON.md, docs/contracts/deployments.md) with
  placeholder addresses for our contracts (`0x…e1` to `0x…e4`, no `0.0.x` id, empty topics) and the
  public testnet constants (Circle USDC, SaucerSwap, ERC-8004, oracles). Never copy it to
  `hedera-testnet.json`: our contracts are not at those addresses.
- `template-creators.hedera-testnet.json`: **written by hand, reviewed by our admins**: the creator account of each agent template the fleet host ships (`docs/tokenomics.md`, rule v2 of the creators' pool). Read by `ops/scripts/rewards-epoch.ts`; an epoch records the keccak256 of its bytes.
- `vault-<owner 0.0.x>.json`: one per owner, written by `contracts/script/deploy.sh vault` (`record-deployment.mjs vault`). The fleet tools write none: `fleet_launch` keeps each vault in the owner's `agents.json` (`~/.config/sealcell/`).

Public data only: no key, no account of a person, no host name.
