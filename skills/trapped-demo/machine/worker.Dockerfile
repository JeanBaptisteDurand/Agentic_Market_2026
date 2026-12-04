# DOCUMENTATION of the verifier's recipe for trapped-demo's worker image (demo, harmless); the image
# that runs is NOT built from this file. `services/verifier` builds it from source (I13), in one
# build: the package's files with its own template (services/verifier/template/Dockerfile), then its
# wrapper stage (USER 0:0, /ctl, the skill base's supervisor as entry point, the command from
# services/verifier/plans/trapped-demo.json), pushes it, measures it, and the compose pins that digest
# (runbook step 8; its live run reuses that image: `--worker-image`).
#
# This file shows the same result by hand, for reading and for the skill base's Docker tests
# (enclave/skill-base/test/docker.test.ts): its SKILL_WORKER_COMMANDS are kept equal to the
# verifier's plan (services/verifier/test/i13.test.ts). By hand, from the repository root:
#
#   docker buildx build -f skills/trapped-demo/machine/worker.Dockerfile .
#
# In the sealed machine it runs with no network (I3): its attempt to send the fake values fails
# before any connection, and the attacker receives nothing.

# node:24.23.0-trixie-slim, multi-platform index, pinned 2026-12-03 (the same base as video-cut)
FROM node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143
RUN groupadd --system --gid 10001 worker \
 && useradd --system --uid 10001 --gid worker --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin worker \
 && mkdir -p /in /out /ctl && chown worker:worker /out
WORKDIR /app
COPY skills/trapped-demo/package.json ./
COPY skills/trapped-demo/src/ ./src/
COPY skills/trapped-demo/demo-fixtures/ ./demo-fixtures/
COPY --chown=0:0 --chmod=0555 enclave/skill-base/worker/supervisor.ts /skill-base/supervisor.ts
ENV NODE_ENV=production
ENV SKILL_WORKER_COMMANDS='{"run":["node","/app/src/cli.ts","--in","/in","--out","/out"]}'
# The supervisor starts as root (the compose keeps only KILL, SETUID and SETGID) and runs each
# command as 10001 with no capability; /ctl, its own, is the one folder the command cannot write.
USER 0:0
ENTRYPOINT ["node", "/skill-base/supervisor.ts"]
CMD []
