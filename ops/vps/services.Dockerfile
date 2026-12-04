# syntax=docker/dockerfile:1.7
#
# One image for the VPS services (indexer, fake attacker, faucet, demo runner), built from the
# repository root by ops/vps/compose.yaml (`docker compose build`). Each service is the same image
# with another command. Node runs the TypeScript sources directly (type stripping); the workspace
# packages stay where pnpm links them (outside node_modules), where Node strips types.
# No secret is ever copied in: settings come from env files at run time (ops/vps/README.md).

ARG NODE_IMAGE=node:24.23.0-slim

FROM ${NODE_IMAGE} AS build
ENV CI=true
RUN corepack enable && corepack prepare pnpm@10.26.2 --activate
WORKDIR /app
COPY . .
# Production dependencies of the four services only. The demo runner imports packages/cli by path
# (lane journal, services), so the CLI's dependencies come too.
RUN pnpm install --frozen-lockfile --prod \
      --filter "@am/api..." --filter "@am/attacker..." --filter "@am/faucet..." --filter "@am/demo-runner..." --filter "@am/cli..." \
 && rm -rf .git .github .claude .claude-plugin docs web enclave ops demo \
 && find contracts -mindepth 1 -maxdepth 1 ! -name abi -exec rm -rf {} + \
 && mkdir -p data/faucet data/demo-runner && chown -R 1000:1000 data

FROM ${NODE_IMAGE}
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=root:root /app /app
COPY --from=build --chown=1000:1000 /app/data /app/data
USER node
