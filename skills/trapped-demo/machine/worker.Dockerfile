# The worker image of trapped-demo's sealed machine (demo, harmless): the skill's own files, unchanged,
# and the skill base's supervisor as its entry point. Built by the verifier (I13) from the repository
# root, then pinned by digest in the compose:
#
#   docker buildx build -f skills/trapped-demo/machine/worker.Dockerfile -t <registry>/trapped-demo-worker:<v> --push .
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
