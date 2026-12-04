# syntax=docker/dockerfile:1.7
#
# One image per machine role, built from the repository root, for example the gateway:
#
#   docker build -f enclave/deploy/docker/machine.Dockerfile \
#     --build-arg PACKAGE=@am/gateway --build-arg ENTRY=enclave/gateway/src/main.ts \
#     -t <registry>/sealcell-gateway:<version> .
#
# Node 24 runs the TypeScript sources directly (type stripping, erasable syntax only). The
# workspace packages stay where pnpm links them (outside node_modules), where Node strips types.
# The image runs as the non-root user `node`; its compose pins it by digest.

ARG NODE_IMAGE=node:24.23.0-slim

FROM ${NODE_IMAGE} AS build
ARG PACKAGE
ENV CI=true
RUN corepack enable && corepack prepare pnpm@10.26.2 --activate
WORKDIR /app
COPY . .
# Only the role's package and what it depends on, production dependencies only. The workspace
# packages the role does not need at run time are removed (prune-workspace.ts: the run-time
# closure of PACKAGE); those it needs stay, for example skills/video-cut in video-cut's gate.
RUN test -n "${PACKAGE}" && pnpm install --frozen-lockfile --prod --filter "${PACKAGE}..." \
 && node enclave/deploy/src/cli/prune-workspace.ts "${PACKAGE}" \
 && rm -rf .git .github .claude .claude-plugin contracts docs

FROM ${NODE_IMAGE}
ARG ENTRY
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=root:root /app /app
RUN test -n "${ENTRY}" && test -f "/app/${ENTRY}" \
 && printf '#!/bin/sh\nexec node "/app/%s"\n' "${ENTRY}" > /usr/local/bin/machine \
 && chmod 0555 /usr/local/bin/machine
USER node
EXPOSE 8080
CMD ["/usr/local/bin/machine"]
