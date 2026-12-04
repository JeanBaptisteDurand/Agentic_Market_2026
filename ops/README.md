# `@am/ops`: going live on Hedera testnet

The scripts between "the team's `.env` is filled" and "the demo runs", and the VPS files. The
order, with a check after each step, is [`docs/runbook-testnet.md`](../docs/runbook-testnet.md).

| Command (from the repository root) | What it does | Dry run |
|---|---|---|
| `node ops/scripts/preflight.ts [--only <groups>]` | every setting set (names only), relays answer 296, the mirror node is testnet's, each account exists, its key matches, HBAR and Circle USDC, the USDC association of the accounts that receive a split or a grant, the deployments file's shape. Exit 1 on a blocker | read-only |
| `node ops/scripts/addresses.ts` | the EVM address of each key (for `MACHINE_VERIFIER_ADDRESS`, `SKILL_VERIFIER_ADDRESS`, `MACHINE_OPERATOR`, a manifest's creator) | read-only |
| `node ops/scripts/associate-usdc.ts [--only <groups>]` | associates Circle USDC with the accounts that must hold it, each signed by its own key | `--dry-run` |
| `node ops/scripts/create-topics.ts` | creates the `machines`, `skills`, `verify` topics (spec S1 § 5 keys) and writes their ids in `topics` of `deployments/hedera-testnet.json`, nothing else | `--dry-run` |
| `node ops/scripts/publish-skill.ts <skill> --report <verifier report>` | `SkillRegistry.publish` from the manifest's exact bytes, then the HCS-2 `register` message; `--no-register`: the creator's run, which stops after the publication and prints the team's command; `--publish-tx <tx> --image-id <id>`: the team's run, which posts the `register` message without the creator's key; `--update` posts the status the verifier set | `--dry-run`, `--offline` |
| `node ops/scripts/vps-env.ts --dotenv <server .env> --out ops/vps` | one env file per VPS service, with its own settings only (0600), and `compose.env` | `--dry-run` |

Before anything is deployed, without a `.env` (measured December 4, 2026, on a fresh clone):
`preflight.ts` reads the public relays and the mirror node, lists every missing setting as a
blocker and exits 1; `addresses.ts` prints `not set` for each key; `associate-usdc.ts --dry-run`
skips every account; `create-topics.ts --dry-run` and `publish-skill.ts … --dry-run` stop at
`not deployed yet` (they need `deployments/hedera-testnet.json`); `vps-env.ts --dotenv .env.example
--out <a temporary folder> --dry-run` lists each service's file and the settings still missing.
None of them writes or sends anything. Their full dry runs, on a temporary deployments file, are
in `pnpm --filter @am/ops test`.

Settings come from the environment, or from a file with `--dotenv <file>` (the file wins). (Not
`--env-file`: Node itself reads that flag, even after the script's name.)

## Rules

- **Hedera testnet only.** Every script refuses `HEDERA_NETWORK` other than `testnet`, a mainnet
  mirror node, a deployments file not for chain 296, and a relay that does not answer 296; the
  Hedera SDK client is always `Client.forTestnet()`.
- **Keys from the environment only**, never on a command line; never printed, logged or put in an
  error (the Hedera SDK quotes its input in its errors: they are never passed on). Every line a
  script prints goes through a redactor that would replace any secret value of the environment.
  The output is safe to paste in a chat.
- **Checks first, then one step, then its check.** Every script reads what it needs and refuses
  before paying any fee.

## VPS

[`vps/README.md`](vps/README.md): the compose file, our Caddy routes, and the one block the team
adds to the front Caddy.

## Tests

`pnpm --filter @am/ops test`: offline, fake keys only (a repeated byte), fake Hedera behind the
scripts' interfaces. Each script's dry run runs on a temporary deployments file; `docker compose
config` and `caddy validate` run when Docker (and, for Caddy, the pinned image) is there, else
they are skipped.
