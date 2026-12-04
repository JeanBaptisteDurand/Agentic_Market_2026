# `ops/vps/`: the demo's server side

The site (static `web/dist`), the indexer (`services/api`), the fake attacker, the faucet and the
demo runner on our VPS, in Docker, behind our own small Caddy ("edge"). The VPS already runs
another project's Caddy in a container, which owns ports 80 and 443: **we never edit its files**.
The team adds one site block there, by hand, after review (`Caddyfile.front`).

```
visitor ──https──> front Caddy (the other project's container, certificates)
                     │ reverse_proxy host.docker.internal:18780
                     ▼
                   edge (ours, plain HTTP, Caddyfile.sealcell) ──> api, attacker, faucet, demo-runner
                     │                                              (our compose network only)
                     └─ static: web/dist, /.well-known/, /verify-reports/
```

| File | What |
|---|---|
| `compose.yaml` | the five services, hardened (below) |
| `services.Dockerfile` | one image for the four Node services (same image, another command) |
| `Caddyfile.sealcell` | the edge's routes: `/`, `/api/`, `/attacker/`, `/collect/`, `/demo-runner/`, `/faucet`, `/verify-reports/`, `/.well-known/` (`ucp` as `application/json`), SPA fallback `try_files {path} /index.html` |
| `Caddyfile.front` | the block the team adds to the front Caddy (the only change there) |
| `compose.env.example` | the compose variables (no secret) |
| `env/`, `compose.env`, `data/` | written on the server, git-ignored |

## Routes (from the services' docs)

| Path | Service | Prefix |
|---|---|---|
| `/api/demo-credit` | faucet `faucet:8790` | rewritten to `/`: the CLI's default `faucetUrl` is `<apiBaseUrl>/api/demo-credit` |
| `/api/*` | indexer `api:8788` | kept (it serves `/api/...`) |
| `/attacker/*` (`/attacker` redirects to `/attacker/`) | fake attacker `attacker:8787` | stripped |
| `/collect/*` | fake attacker | kept: the trapped skill posts to `<attacker origin>/collect/<run>`, and an attacker origin must be bare (no path), so it is the site's origin |
| `/demo-runner/*` | demo runner `demo-runner:8789` | stripped |
| `/faucet` (POST), `/faucet/*` | faucet `faucet:8790` | stripped (`/faucet` → `/`) |
| `/verify-reports/*` | the verifier's reports (`SEALCELL_VERIFY_REPORTS_DIR`) | static |
| `/.well-known/*` | the discovery files, copied into `web/dist/.well-known/` by `web/scripts/well-known.ts`; `ucp` as `application/json`, `SKILL.md` as `text/markdown`; a missing file is a 404 (no SPA fallback) | static |
| anything else | `web/dist`, unknown paths answered with `index.html` | static |

## Safety

- **Ports:** every service is published on `127.0.0.1` only (for checks from the VPS shell); the
  edge on `SEALCELL_EDGE_BIND`, `127.0.0.1` by default. When the front Caddy runs in a container,
  it cannot reach the host's `127.0.0.1`: set `SEALCELL_EDGE_BIND` to the docker bridge gateway
  (`docker network inspect bridge -f '{{(index .IPAM.Config 0).Gateway}}'`). `vps-env.ts` accepts
  only `127.0.0.1` or the gateway of one of this host's docker bridge networks (it asks docker), and
  refuses `0.0.0.0`, public addresses and any other private address: on a VPS whose private network
  (VPC, LAN) is shared, a neighbour reaching the edge directly could choose its own
  `X-Forwarded-For` (the edge trusts private addresses as proxies) and its own per-client limits.
- **No Docker socket** in any service, no `privileged`, no host network, PID or IPC, `cap_drop:
  ALL`, `no-new-privileges`, read-only root filesystem, user 1000, memory, CPU and process limits,
  `restart: unless-stopped`, rotated logs.
- **Settings:** each service gets only its own names (`env/<service>.env`, written by
  `node ops/scripts/vps-env.ts --dotenv <server .env> --out ops/vps`, mode 0600): the fake
  attacker, which anyone can post to, never holds a key. The fixed settings (listen address, ports,
  `*_TRUST_PROXY=1`, state folders, the deployments file) are in `compose.yaml` and override the
  env files.
- **Client addresses:** the front Caddy replaces any `X-Forwarded-For` a visitor sends with the
  visitor's address; the edge trusts only private addresses as proxies (`trusted_proxies_strict`),
  and sends each service exactly one `X-Forwarded-For` entry, the client, and nothing else a
  service would trust (`X-Real-IP` and `Forwarded` are removed). The faucet, the demo runner and
  the attacker run with `*_TRUST_PROXY=1` and take the last entry; the indexer reads no client
  address.
- The faucet's and the demo runner's state (`served.jsonl`, the budget) are in named volumes:
  they survive a rebuild. Never delete them during the demo (the I12 source of truth). The
  indexer reads the faucet's `served.jsonl` read-only (`API_FAUCET_SERVED_FILE`), and our public
  accounts from `services/api/config/accounts.hedera-testnet.json` (mounted read-only: after
  filling it, commit it and restart `api`).

## Run (from the repository root, on the VPS)

```sh
git pull && pnpm install --frozen-lockfile
pnpm --filter @am/web build                                       # web/dist
node services/well-known/src/cli.ts --out /tmp/well-known …        # runbook step 13
node web/scripts/well-known.ts /tmp/well-known                     # → web/dist/.well-known/
node ops/scripts/vps-env.ts --dotenv <server .env> --out ops/vps   # names only are printed
docker compose --env-file ops/vps/compose.env -f ops/vps/compose.yaml up -d --build
docker compose --env-file ops/vps/compose.env -f ops/vps/compose.yaml ps   # 5 services, running
```

Checks from the VPS shell (ports from `compose.env`):

```sh
curl -s http://127.0.0.1:18790/api/health          # the indexer, deployment read
curl -s http://127.0.0.1:18788/health               # the faucet: configured true (host port 18788 → its 8790)
curl -s http://127.0.0.1:18789/health               # the demo runner: configured true, cap 2
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18787/   # the attacker page: 200
curl -s -H 'Host: x' http://<edge bind>:18780/api/health            # through the edge
```

Then the front Caddy (`Caddyfile.front`, by hand, after review), and from outside:

```sh
curl -sI https://<site domain>/ | head -1                          # 200
curl -s https://<site domain>/api/health
curl -sI https://<site domain>/.well-known/ucp | grep -i content-type   # application/json
curl -sI https://<site domain>/agents/anything | head -1           # 200 (SPA fallback)
```

After a change of `deployments/hedera-testnet.json` (mounted read-only): `docker compose … restart
api demo-runner`. After a change of the code: `… up -d --build`.
