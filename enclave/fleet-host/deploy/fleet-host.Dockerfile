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
# a clear reason in the build log (runbook step 4: the fleet host is built after step 2 is committed)
RUN { test -f deployments/hedera-testnet.json || { echo "deployments/hedera-testnet.json is missing: build the fleet host image after runbook steps 2 and 3 are committed" >&2; exit 1; }; } \
 && pnpm install --frozen-lockfile --prod --filter "@am/fleet-host..." \
 && rm -rf .git .github .claude .claude-plugin contracts docs web front services skills packages/claude-plugin \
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
