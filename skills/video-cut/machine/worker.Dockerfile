# DOCUMENTATION of the verifier's recipe for video-cut's worker image; the image that runs is NOT
# built from this file. `services/verifier` builds it from source (I13), in one build: the skill's
# checked Dockerfile (skills/video-cut/Dockerfile, unchanged), then its own wrapper stage (USER 0:0,
# /ctl, the skill base's supervisor as entry point, these commands per mode from
# services/verifier/plans/video-cut.json), pushes it, measures it, and the compose pins that digest
# (runbook step 8; its live run reuses that image: `--worker-image`).
#
# This file shows the same result by hand, for reading and for local tests: its
# SKILL_WORKER_COMMANDS are kept equal to the verifier's plan (services/verifier/test/i13.test.ts).
# By hand, from the repository root:
#
#   docker buildx build -t <registry>/video-cut-worker-base:<v> skills/video-cut
#   docker buildx build -f skills/video-cut/machine/worker.Dockerfile \
#     --build-arg WORKER_BASE=<registry>/video-cut-worker-base@sha256:<digest of step 1> .
#
# It runs with no network (I3), /in read-only, /out writable, the creator's command as user 10001
# (the supervisor as root with three capabilities).
ARG WORKER_BASE
FROM ${WORKER_BASE}
USER 0:0
RUN mkdir -p /ctl
COPY --chown=0:0 --chmod=0555 enclave/skill-base/worker/supervisor.ts /skill-base/supervisor.ts
ENV SKILL_WORKER_COMMANDS='{"analyze":["node","/app/src/worker/main.ts","analyze","--in","/in","--out","/out"],"render":["node","/app/src/worker/main.ts","render","--in","/in","--out","/out"]}'
# The supervisor starts as root (the compose keeps only KILL, SETUID and SETGID) and runs each
# command as 10001 with no capability; /ctl, its own, is the one folder the command cannot write.
ENTRYPOINT ["node", "/skill-base/supervisor.ts"]
CMD []
