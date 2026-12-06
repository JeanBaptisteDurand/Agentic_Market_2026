# `ops/vps/`: the demo's server side

The site (static: Florent's front `front/dist` and the explorer `web/dist`, one origin), the indexer (`services/api`), the fake attacker, the faucet and the
demo runner on our VPS, in Docker, behind our own small Caddy ("edge"). The VPS already runs
another project's Caddy in a container, which owns ports 80 and 443: **we never edit its files**.
The team adds one site block there, by hand, after review (`Caddyfile.front`).

```
visitor ──https──> front Caddy (the other project's container, certificates)
                     │ reverse_proxy host.docker.internal:18780
                     ▼
                   edge (ours, plain HTTP, Caddyfile.sealcell) ──> api, attacker, faucet, demo-runner
                     │                                              (our compose network only)
                     └─ static: front/dist (/, /chat, /technology, /publish, /proofs, /assets/, …), web/dist (the explorer),
                               /.well-known/, /verify-reports/
```

| File | What |
|---|---|
| `compose.yaml` | the five services, hardened (below); the edge mounts `web/dist` and `front/dist` read-only |
| `services.Dockerfile` | one image for the four Node services (same image, another command) |
| `Caddyfile.sealcell` | the edge's routes: the front's `/`, `/chat` (and its old address `/market`), `/technology`, `/publish`, the Proofs page (`/proofs` and its tabs) and its files (`/install.sh` too), `/api/`, `/attacker/`, `/collect/`, `/demo-runner/`, `/faucet`, `/verify-reports/`, `/.well-known/` (`ucp` as `application/json`), the explorer with its SPA fallback `try_files {path} /index.html` |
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
| `/`, `/chat`, `/market` (the Chat's old address), `/technology`, `/publish`, and the Proofs page at the explorer's old URLs (`/proofs`, `/skills`, `/skills/<id>`, `/agents`, `/agents/<name>`, `/templates`, `/data-seller`, `/inference`, `/trapped`, `/measurement`), each with or without a final `/` | Florent's front: `front/dist/index.html` (mounted at `/srv/front`; it picks the page and the tab from the path) | static, site CSP |
| `/assets/*`, `/seal/*`, `/phoque.glb`, `/water-still.png`, `/install.sh`, `/measurement/results.json` | the front's files, `front/dist` (the last one: the published measurement, read by the Proofs page's Measurement tab); a missing one is a 404 | static, site CSP |
| anything else | the explorer, `web/dist`: its files (`/app-assets/*`, `/favicon.svg`) and every other path answered with its `index.html` (SPA fallback) | static, site CSP |

The site's Content-Security-Policy (`web/csp.ts`, word for word) is written once, in the
`(site_csp)` snippet, and imported by the three static blocks of the two apps only: never by the
services' blocks (the attacker's page sends its own policy), the discovery files or the reports.
`web/test/csp.test.ts` checks it. `-Server`, `nosniff` and the `Referrer-Policy` are on every
answer, Caddy's own error answers included (a missing front file, a `POST` to a static page, a
service that is down): the top-level `header` block is applied late and Caddy's error answers skip
it, so `handle_errors` sets the same three and answers the status (`404 Not Found`). Caddy matches
and serves the canonical path (decoded, `//` merged, `..` resolved): `/chat//` is the front,
`/%61ssets/x.js` the front's file, `/.well-known/..%2findex.html` the explorer under the site's CSP.

The same routes, locally, for the filming and the browser check: `pnpm --filter @am/web site`
(`web/scripts/serve-site.ts`, routed on the same canonical path; `web/test/serveSite.test.ts` checks
its table against this Caddyfile; `web/README.md` "One site"). To compare the two answer by answer
(status, body, CSP, `nosniff`, `Server`), with this image already on the machine (never pulled; a
throwaway container, `--network none`, read-only mounts, removed after):

```sh
SITE_EDGE_PARITY=1 pnpm --filter @am/web exec vitest run test/edgeParity.test.ts
```

Check the Caddyfile after any change, with the image tag of `compose.yaml` (read-only, nothing else
touched):

```sh
docker run --rm -v "$PWD/ops/vps/Caddyfile.sealcell:/etc/caddy/Caddyfile:ro" \
  caddy:2-alpine@sha256:78bd35025c7ba85961dd149ae670315129954e77abe2383ac47c89106b35ade9 \
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile      # "Valid configuration"
```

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
- **The demo runner's AI chat** (`/demo-runner/ai/*`, the chat of the front's Chat page) reads, in
  `env/demo-runner.env`: `DEMO_RUNNER_GATEWAY_URL` (the gateway machine's public URL; without it
  `/ai/credit` answers 503) and, optional, `DEMO_RUNNER_AI_MODEL`, `DEMO_RUNNER_AI_DAILY_USDC`
  (0.75), `DEMO_RUNNER_AI_PER_CLIENT` (8), `DEMO_RUNNER_AI_PER_HOUR` (40). Its day's spending is in
  `ai-budget.json`, in the same volume as `budget.json`. The relay holds a request up to 100 s
  (the gateway's own limit is 90 s): the edge and the front Caddy have no shorter response timeout.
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
pnpm --filter @am/front build                                     # front/dist: the landing, the Chat, Publish, Technology, Proofs
pnpm --filter @am/web build                                       # web/dist: the explorer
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
curl -s http://127.0.0.1:18789/ai/health            # the AI chat: configured true, the gateway's address
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18787/   # the attacker page: 200
curl -s -H 'Host: x' http://<edge bind>:18780/api/health            # through the edge
```

Then the front Caddy (`Caddyfile.front`, by hand, after review), and from outside:

```sh
curl -sI https://<site domain>/ | head -1                          # 200, the front's landing
curl -sI https://<site domain>/chat | grep -i content-security-policy     # the site's CSP, the front's Chat page
curl -sI https://<site domain>/publish | head -1                   # 200, the front's Publish page
curl -sI https://<site domain>/technology | head -1                # 200, the front's Technology page
curl -s https://<site domain>/proofs | grep -o '/assets/index-[^"]*\.js'   # the front's Proofs page
curl -s https://<site domain>/api/health
curl -sI https://<site domain>/.well-known/ucp | grep -i content-type   # application/json
curl -sI https://<site domain>/anything/else | head -1            # 200 (the explorer's SPA fallback)
```

After a change of `deployments/hedera-testnet.json` (mounted read-only): `docker compose … restart
api demo-runner`. After a change of the code: `… up -d --build`. After a new build of either app
(`front/dist`, `web/dist`): nothing to restart, the edge reads the mounted folders on each request
(the discovery files must be copied into `web/dist/.well-known/` again after each `web` build).
