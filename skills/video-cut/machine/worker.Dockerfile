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
# /out writable, the creator's command as user 10001 (the supervisor as root with three capabilities).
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
