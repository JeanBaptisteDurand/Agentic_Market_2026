# syntax=docker/dockerfile:1.7
#
# The fleet host's image (role fleet-host), built from the repository root:
#
#   docker buildx build -f enclave/fleet-host/deploy/fleet-host.Dockerfile \
#     -t <registry>/sealcell-fleet-host:<version> --push .
#
# The same recipe as enclave/deploy/docker/machine.Dockerfile (Node 24 slim, type stripping,
# non-root, production dependencies of the role's package only), with two differences:
# - packages/cli stays: the agents' AI decision reuses the workstation's gateway client
#   (`@am/cli/gateway-client`: the I1 check, the I16 payer, the sealed format, the receipt check);
# - deployments/hedera-testnet.json must be in the build context: the host reads it at boot
#   (absent: "not deployed yet", the process stops). It is measured with the image.

ARG NODE_IMAGE=node:24.23.0-slim

FROM ${NODE_IMAGE} AS build
ENV CI=true
RUN corepack enable && corepack prepare pnpm@10.26.2 --activate
WORKDIR /app
COPY . .
RUN test -f deployments/hedera-testnet.json \
 && pnpm install --frozen-lockfile --prod --filter "@am/fleet-host..." \
 && rm -rf .git .github .claude .claude-plugin contracts docs web services skills packages/claude-plugin \
           enclave/gateway enclave/deploy

FROM ${NODE_IMAGE}
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=root:root /app /app
RUN test -f /app/enclave/fleet-host/src/main.ts \
 && printf '#!/bin/sh\nexec node /app/enclave/fleet-host/src/main.ts\n' > /usr/local/bin/machine \
 && chmod 0555 /usr/local/bin/machine
USER node
EXPOSE 8080
CMD ["/usr/local/bin/machine"]
