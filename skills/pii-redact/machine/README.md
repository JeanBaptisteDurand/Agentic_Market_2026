# `pii-redact` on the skill base

The glue that runs this skill in a sealed skill machine (`enclave/skill-base`,
[`docs/contracts/skill-machine.md`](../../../docs/contracts/skill-machine.md)), on the model of
`skills/trapped-demo/machine/`, with the generic driver (`single`): no gate change.

- `gate.json`: driver `single` (one command, mode `run`); outputs `redacted` in `redacted.json`
  (16 MiB at most: the worker refuses a larger result itself, exit 2, not charged) and `report` in
  `report.json` (64 KB at most); 30 s per command, 120 s per call, net split.
- `compose.example.json`: the operator's settings. We copy it to `compose.json` and fill the
  TODOs (the registries from `deployments/hedera-testnet.json`, the gate image, and the worker
  image the verifier built), then build the compose:
  `node enclave/skill-base/src/cli/compose.ts --skill pii-redact --config skills/pii-redact/machine/compose.json --out out/pii-redact`.
  Its limits are the template's (256 MB, half a CPU, 64 processes) except `outSize` (24 MB, for
  the 16 MiB result and the report); `inSize` 8 MB holds the 4 MiB of documents and the job.
  Measured on 6/12/2026 in the pinned Node image with no network, 256 MB and half a CPU: 4 MiB in
  20 files with 160,839 values masked in 1.8 s (0.3 s of it the container start); one 4 MiB file
  of accented text with 141,695 names in 1.4 s; both still pass at 128 MB.
- **The worker image** is not described here: the verifier builds it from the package's own
  `Dockerfile` (checked and regenerated), then adds its wrapper stage (the skill base's supervisor
  as entry point, `USER 0:0`, `/ctl`), with the command of mode `run` = the Dockerfile's
  `ENTRYPOINT` + `CMD` (`node /app/src/cli.ts --in /in --out /out`). That pinned image is the one
  the compose names and the manifest's `image` gives (I13).

Neither file is in the worker image (the verifier removes `manifest.json` and `machine/` from the
build context).
