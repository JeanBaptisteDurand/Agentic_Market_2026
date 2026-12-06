# The worker image of this skill, written the way the verifier accepts it (services/verifier,
# src/template.ts). The verifier never builds this text as it is: it parses it, checks it,
# rebuilds its own copy, then adds its own last stage (its supervisor as the entry point, which
# runs the command below as user 10001). Change it only if you must: the tests say what passes.
# - One base only: the pinned Node image below (the verifier's allow-list). Node runs the
#   TypeScript sources directly; nothing is installed, and every RUN has no network.
# - The final stage: the system step first (user and folders only), then COPY under /app only.
# - In the machine the worker has no network, reads /in (read-only) and writes /out only.

# node:24.23.0-trixie-slim, multi-platform index (linux/amd64 and linux/arm64), pinned 2026-12-03
FROM node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143

RUN groupadd --system --gid 10001 worker \
 && useradd --system --uid 10001 --gid worker --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin worker \
 && mkdir -p /in /out \
 && chown worker:worker /out

WORKDIR /app
COPY package.json ./
COPY src/ ./src/

USER 10001:10001
ENV NODE_ENV=production
ENTRYPOINT ["node", "/app/src/cli.ts"]
CMD ["--in", "/in", "--out", "/out"]
