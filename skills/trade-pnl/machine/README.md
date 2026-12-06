# `trade-pnl` on the skill base

The glue that runs this skill (made from the template) in a sealed skill machine
(`enclave/skill-base`, [`docs/contracts/skill-machine.md`](../../../docs/contracts/skill-machine.md)),
on the model of `skills/trapped-demo/machine/`.

- `gate.json`: driver `single` (one command, mode `run`), output `report` in `report.json`
  (4 MiB at most), 30 s per command, 120 s per call, net split.
- `compose.example.json`: the operator's settings. We copy it to `compose.json` and fill the
  TODOs (the registries from `deployments/hedera-testnet.json`, the gate image, and the worker
  image the verifier built), then build the compose:
  `node enclave/skill-base/src/cli/compose.ts --skill <id> --config skills/<id>/machine/compose.json --out out/<id>`.
  The template's limits fit: 256 MB, half a CPU, 64 processes, 8 MB for `/in` (one file of 5 MB at
  most) and for `/out` (one report of 4 MiB at most). Measured: a 5 MB history of about 146,000
  trades takes 3.2 s and 140 MB at the peak in these limits.
- **The worker image** is not described here: the verifier builds it from the package's own
  `Dockerfile` (checked and regenerated), then adds its wrapper stage (the skill base's supervisor
  as entry point, `USER 0:0`, `/ctl`), with the command of mode `run` = the Dockerfile's
  `ENTRYPOINT` + `CMD` (`node /app/src/cli.ts --in /in --out /out`). That pinned image is the one
  the compose names and the manifest's `image` gives (I13).

Neither file is in the worker image (the verifier removes `manifest.json` and `machine/` from the
build context).
