# syntax=docker/dockerfile:1.7
#
# The worker image of video-cut's sealed machine: the skill's own image (skills/video-cut/Dockerfile,
# unchanged) plus the skill base's supervisor as its entry point. Built by the verifier (I13), in
# two steps, from the repository root:
#
#   docker buildx build -t <registry>/video-cut-worker-base:<v> --push skills/video-cut
#   docker buildx build -f skills/video-cut/machine/worker.Dockerfile \
#     --build-arg WORKER_BASE=<registry>/video-cut-worker-base@sha256:<digest of step 1> \
#     -t <registry>/video-cut-worker:<v> --push .
#
# The compose pins the second image by its digest. It runs with no network (I3), /in read-only,
# /out writable, as user 10001.
ARG WORKER_BASE
FROM ${WORKER_BASE}
COPY --chown=0:0 --chmod=0444 enclave/skill-base/worker/supervisor.ts /skill-base/supervisor.ts
ENV SKILL_WORKER_COMMANDS='{"analyze":["node","/app/src/worker/main.ts","analyze","--in","/in","--out","/out"],"render":["node","/app/src/worker/main.ts","render","--in","/in","--out","/out"]}'
USER 10001:10001
ENTRYPOINT ["node", "/skill-base/supervisor.ts"]
CMD []
