# One image for the VPS services (indexer, fake attacker, faucet, demo runner), built from the
# repository root by ops/vps/compose.yaml (`docker compose build`). Each service is the same image
# with another command. Node runs the TypeScript sources directly (type stripping); the workspace
# packages stay where pnpm links them (outside node_modules), where Node strips types.
# No secret is ever copied in: settings come from env files at run time (ops/vps/README.md).

# node:24.23.0-trixie-slim by its multi-platform digest (linux/amd64 and linux/arm64), the base the
# verifier already pins (services/verifier/template/Dockerfile): a tag can be pushed again, a digest
# cannot. No `# syntax=` line either: the builder's own Dockerfile parser, not an image pulled by tag
# (red team goal 8, S8-4; test ops/test/supplyChain.test.ts).
ARG NODE_IMAGE=node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143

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
 && mkdir -p data/faucet data/demo-runner data/attacker && chown -R 1000:1000 data

FROM ${NODE_IMAGE}
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=root:root /app /app
COPY --from=build --chown=1000:1000 /app/data /app/data
USER node
