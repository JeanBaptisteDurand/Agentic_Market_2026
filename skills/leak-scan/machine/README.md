# `leak-scan` on the skill base

The glue that runs leak-scan (made from the template) in a sealed skill machine (`enclave/skill-base`,
[`docs/contracts/skill-machine.md`](../../../docs/contracts/skill-machine.md)), on the model of
`skills/trapped-demo/machine/`.

- `gate.json`: driver `single` (one command, mode `run`), output `report` in `report.json`
  (2 MiB at most), 30 s per command, 120 s per call, 4 calls waiting at most, net split: the
  template's times (a scan of 8 MB takes under 2 s of CPU, measured: [README](../README.md#the-machine)).
- The machine's size (`compose.example.json`, `limits`): 512 MB of memory (252 MB measured at
  most, on 315 000 findings), half a CPU, 64 processes, `/in` of 16 MB (the inputs take 8 MB at
  most, plus the job), `/out` of 8 MB.
- `compose.example.json`: the operator's settings. We copy it to `compose.json` and fill the
  TODOs (the registries from `deployments/hedera-testnet.json`, the gate image, and the worker
  image the verifier built), then build the compose:
  `node enclave/skill-base/src/cli/compose.ts --skill <id> --config skills/<id>/machine/compose.json --out out/<id>`.
- **The worker image** is not described here: the verifier builds it from the package's own
  `Dockerfile` (checked and regenerated), then adds its wrapper stage (the skill base's supervisor
  as entry point, `USER 0:0`, `/ctl`), with the command of mode `run` = the Dockerfile's
  `ENTRYPOINT` + `CMD` (`node /app/src/cli.ts --in /in --out /out`). That pinned image is the one
  the compose names and the manifest's `image` gives (I13).

Neither file is in the worker image (the verifier removes `manifest.json` and `machine/` from the
build context).
