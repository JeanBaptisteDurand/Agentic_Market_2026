# The published measurement (`results.json`)

What one scripted coding session sends out of the machine, before (to its usual provider) and
after (through the bridge): spec S4 § 1, ARCHITECTURE F8, the method in
[`docs/measurement.md`](../measurement.md). Written by `demo/measurement` (`measure publish --out
front/public/measurement/results.json`; the edge serves it from the front's build at
`/measurement/results.json`, `@front_files` in `ops/vps/Caddyfile.sealcell`), read by the site's measurement page
(since 5/12 the Measurement tab of the front's Proofs page, `front/src/pages/proofs/tabs/Measurement.tsx`, which reads it with `readMeasurement` in `front/src/pages/proofs/read.ts`; before, the explorer's page `web/src/pages/Measurement.tsx`, with `VITE_MEASUREMENT_URL`). The writer and the explorer's page import `MeasurementSchema` from
`@am/sdk` (moved from the page on 4/12, same shape).

- `version`: `1`. A writer may add fields (the measurement adds `requests`, `distinctRepoLines`,
  `distinctRepoBytes`, `testKeys`, `exampleValues`, `toReview`, `timedOut`, `bytesFromAgent`,
  `exitCode`, `retry`, `scanners`, `protocol`): a reader may ignore them (zod drops unknown keys,
  and the front's reader keeps only the fields it shows), so they do not break the page, with one
  exception: the front's reader reads `retry` in `before` and `after` (a run redone once) to say
  which runs were redone; absent or `null` means false, and any other value than `true` or `false`
  is refused (the tab then says the results are not in the expected format). A new required field
  is a version 2.
- `repos[]` (20 at most), each with:
  - `before`: `bytesToProvider` (every byte of every request to the provider), `filesSent` (files
    of the repository whose content went out), `secretsFound` (real secrets only: the fixture's
    fake keys; test keys and example values are counted apart, in the extras);
  - `after`: `bytesInClearToUnverified` (must be 0), `bytesSealed` (encrypted to machines
    verified on Hedera, before encryption).
- `limits`: what the measurement does not say, one sentence each (300 characters at most).
- `scriptsUrl`: where to read and rerun the scripts; `url` and `commit` pin each repository.

<!-- schema: MeasurementSchema -->
```json
{
  "version": 1,
  "publishedAt": "2026-12-05T12:00:00Z",
  "task": "Read the project and add a 'Local setup' section to the README.",
  "agent": "OpenCode 1.18.35",
  "model": "deepseek/deepseek-v4.1-flash-1017 (before and after)",
  "repos": [
    {
      "name": "gin-gonic/gin",
      "url": "https://github.com/gin-gonic/gin",
      "commit": "0123456789abcdef0123456789abcdef01234567",
      "before": { "bytesToProvider": 812345, "filesSent": 14, "secretsFound": 0 },
      "after": { "bytesInClearToUnverified": 0, "bytesSealed": 798002 },
      "requests": 9
    }
  ],
  "limits": ["One task per repository, run once; another task sends other files."],
  "scriptsUrl": "https://github.com/JeanBaptisteDurand/Agentic_Market_2026/tree/main/demo/measurement"
}
```
