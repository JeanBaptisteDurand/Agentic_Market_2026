# video-cut on the skill base

The glue that runs `video-cut` in a sealed skill machine (`enclave/skill-base`,
[`docs/contracts/skill-machine.md`](../../../docs/contracts/skill-machine.md)). The skill's code is
unchanged.

- `gate.json`: driver `video-cut` (analyze, the plan bought by the gate for 0.015 USDC, render),
  outputs `promo.mp4` and `report.json`, 300 s per call, the split on the net.
- `worker.Dockerfile`: the skill's own image (`skills/video-cut/Dockerfile`) plus the supervisor as
  entry point, modes `analyze` and `render`. Built by the verifier in two steps (see the file); the
  compose pins the result by digest (I13).
- `compose.example.json`: copy to `compose.json`, fill the `TODO`s, then
  `node enclave/skill-base/src/cli/compose.ts --skill video-cut --config skills/video-cut/machine/compose.json --out out/video-cut`.
