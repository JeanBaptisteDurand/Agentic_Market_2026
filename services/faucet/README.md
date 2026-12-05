# `@am/faucet`: the demo credit

Spec S4 § 3 and § 2, invariant I12. A person who runs `init` (from a clone, `node packages/cli/src/cli.ts init`: the npm package is not published) gets about **1 HBAR** (the
fees; the first transfer creates their hollow account) and **0.50 test USDC** (Circle's,
`0.0.429274`), so they can try a sealed skill at once. The CLI already calls it
(`packages/cli/src/init/funding.ts`); this service answers exactly that.

| Route | Answer |
|---|---|
| `POST /` `{"address": "0x…"}` (optional `"device"` or header `x-device-id`, 8 to 64 of `[A-Za-z0-9_-]`) | `200 {account?, funder, hbar, usdc, transaction, note}`; `429` already served to this client, address or device in the last 24 h (`Retry-After`); `503` today's global cap reached, or the faucet not configured; `400` bad input; `502` the transfer did not go through (refused before consensus: ask again; failed at consensus for the receiving account, e.g. no free token association slot: the faucet paid the fee, so that client, address and device keep their place for 24 h) |
| `GET /served` | the served list: `{funder, count, served: [{address, account, hbar, usdc, usdcBaseUnits, txId, at}]}` |
| `GET /health` | `{ok, configured, funder, grant}` |

## Rules

- **Once per client, address and device per 24 h.** The client is the socket's address, or, only
  with `FAUCET_TRUST_PROXY=1` behind our reverse proxy, the last `X-Forwarded-For` entry (the one
  the proxy wrote): a forged header changes nothing otherwise. IPv6 clients count by their /64.
- **A few grants per network per 24 h** (`FAUCET_PER_NETWORK`, 3): an IPv4 /24 or an IPv6 /48. A
  free IPv6 tunnel broker gives anyone a /48, i.e. 65 536 /64s: without this limit, one laptop could
  take the whole day's credit (red team F1, `docs/security-review.md`).
- **A global cap per UTC day**: grants and USDC (`FAUCET_DAILY_GRANTS`, `FAUCET_DAILY_USDC`).
- **Checked and reserved one at a time** under the limits, before the transfer: three fast
  requests give one grant. Reserved grants are then sent side by side, 8 at most
  (`MAX_PARALLEL_TRANSFERS`). A transfer that surely failed gives its own reservation back; an
  unknown outcome keeps it.
- **Every grant is written** to `served.jsonl` (address, account, amounts, transaction): the source
  of truth for I12 (an address we served never counts as external revenue, up to what it was
  given). It holds no IP and no device id. The limits are kept in `limits.json`, with the client,
  address and device hashed with a random salt of this faucet; they survive a restart.
- **The grant is one public Hedera transfer from the faucet's own account** (HBAR and USDC in the
  same transaction, memo "demo credit (funded by us)"): anyone can redo the classification from the
  mirror node.
- **The key** (`FAUCET_PRIVATE_KEY`) is read once by the transfer module: never in a response, a
  log or an error. The service prints its start-up line only.

## Settings (environment)

| Variable | Default | Meaning |
|---|---|---|
| `FAUCET_HOST` | `127.0.0.1` | listen address (reach it through the reverse proxy) |
| `FAUCET_PORT` | `8790` | listen port |
| `FAUCET_TRUST_PROXY` | `0` | `1` behind our reverse proxy (required there, or every visitor is one client) |
| `FAUCET_STATE_DIR` | `data/faucet` | `served.jsonl`, `limits.json`, `salt` |
| `FAUCET_HBAR` | `1` | HBAR per grant (5 at most) |
| `FAUCET_USDC` | `0.50` | USDC per grant (2 at most) |
| `FAUCET_DAILY_GRANTS` | `40` | grants per UTC day |
| `FAUCET_DAILY_USDC` | `20` | USDC per UTC day |
| `FAUCET_WINDOW_HOURS` | `24` | one grant per client, address and device in this window |
| `FAUCET_PER_NETWORK` | `3` | grants per IPv4 /24 or IPv6 /48 in the same window |
| `MIRROR_NODE_URL` | public testnet | to read the new account's `0.0.x` |
| `FAUCET_ACCOUNT_ID` | none | **secret-free**: the faucet's account (`0.0.x`); list it in `services/api/config/accounts.hedera-testnet.json` under `faucet` |
| `FAUCET_PRIVATE_KEY` | none | **secret**: its ECDSA key in hex, in the server's `.env` only |

Without the account and key the service runs and `POST /` answers `503`.

## Run, test

```sh
pnpm --filter @am/faucet start
pnpm --filter @am/faucet test      # offline: the Hedera transfer is a fake
```
