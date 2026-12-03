# The sealed worker of the video-cut skill (spec S5 § 3 and § 4).
# - Node 24 runs the TypeScript sources directly (type stripping); ffmpeg does the video work.
# - It needs no network: the compose runs it with `network_mode: none` (rule I3).
# - It reads /in (mounted read-only) and writes /out only, as a non-root user.
# - Only the worker's own files are copied: no node_modules, no plan maker, no manifest.
# Build from this folder: docker build -t video-cut-worker skills/video-cut
# Try it: docker run --rm --network none --read-only -v "$PWD/in:/in:ro" -v "$PWD/out:/out" video-cut-worker

# node:24.23.0-trixie-slim, multi-platform index (linux/amd64 and linux/arm64), pinned 2026-12-03
FROM node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143

RUN apt-get update \
 && apt-get install --yes --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 worker \
 && useradd --system --uid 10001 --gid worker --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin worker \
 && mkdir -p /in /out \
 && chown worker:worker /out

WORKDIR /app
COPY package.json ./
COPY src/limits.ts src/types.ts ./src/
COPY src/worker/ ./src/worker/

USER 10001:10001
ENV NODE_ENV=production
ENTRYPOINT ["node", "/app/src/worker/main.ts"]
CMD ["render", "--in", "/in", "--out", "/out"]
