# The verifier's template for a Node worker (spec S5 § 3, § 8): used when a skill package
# brings no Dockerfile of its own. The worker runs with no network (network_mode: none), reads
# /in (read-only) and writes /out only, as a non-root user.
# - Node 24 runs the TypeScript sources directly (type stripping); no dependency is installed.
# - The package's files are copied as they are (the verifier's .dockerignore drops tests,
#   node_modules and git); the entry point is src/cli.ts with --in /in --out /out.

# node:24.23.0-trixie-slim, multi-platform index (linux/amd64 and linux/arm64), pinned 2026-12-03
FROM node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143

RUN groupadd --system --gid 10001 worker \
 && useradd --system --uid 10001 --gid worker --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin worker \
 && mkdir -p /in /out \
 && chown worker:worker /out

WORKDIR /app
COPY . ./

USER 10001:10001
ENV NODE_ENV=production
ENTRYPOINT ["node", "/app/src/cli.ts"]
CMD ["--in", "/in", "--out", "/out"]
