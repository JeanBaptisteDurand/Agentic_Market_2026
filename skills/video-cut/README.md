# video-cut, a sealed skill

Cuts a short promo from video clips: 30 s by default, 1280x720 (854x480 in the light version), 30 fps, H.264 and AAC, a fade on each segment, optional captions and burned-in subtitles. Spec: [`docs/specs/S5-competences-et-boutique.md`](../../docs/specs/S5-competences-et-boutique.md) § 4. Price: 0.05 USDC per call ([`manifest.json`](manifest.json)).

It has two halves:

| | Where | Network | What it does |
|---|---|---|---|
| **Worker** | `src/worker/`, the [`Dockerfile`](Dockerfile) image | none (`network_mode: none`, rule I3) | reads `/in/job.json` and the clips in `/in`, writes `/out` only |
| **Plan maker** | `src/plan/`, imported by the gate from `@am/skill-video-cut` | the gate's | builds the edit-plan prompt, reads the model's answer strictly, falls back to a plan from the scene list |

## The tool, as the manifest declares it

[`manifest.json`](manifest.json) follows `SkillManifestSchema` from `@am/sdk` (the store's validator, spec S5 § 1; `test/manifest.test.ts` parses it with that schema). Its tool `cut_promo` takes:

| Input | Type | Limit | Becomes |
|---|---|---|---|
| `clips` | files: MP4, QuickTime, M4V, Matroska, WebM | 5 files, 30 MiB in total | the files in `/in`, listed in `job.clips` |
| `instruction` | text | 300 characters | the plan maker's request (never written into `/in`) |
| `subtitles` | files: one `.srt` (`application/x-subrip`) | 16 KiB | its UTF-8 text, in `job.subtitles` |
| `seconds` | text | 2 characters | `job.targetSeconds`, through `parseSecondsInput` (5 to 60, 30 when absent) |

It returns `promo` (`promo.mp4`) and `report` (`report.json`). `permissions.maxInputBytes` is 30 MiB plus 64 KiB for everything else. The `image` is the worker image the verifier built, pinned by sha256, and the `creator` is the team's skill creator account (`0.0.11735545`) with its address: both were filled at publication on Hedera testnet, and the file's exact bytes are the manifest hash on `SkillRegistry`.

## One paid call, seen from the gate

1. Check the inputs (`parseSecondsInput`, then `validateJob` on the job below), decrypt the clips into `/in` and write `/in/job.json` without a plan:
   `{ "clips": ["a.mp4", "b.mov"], "targetSeconds": 30, "subtitles": "<SRT text>", "resolution": "720p" }` (only `clips` is required).
2. Run the worker in `analyze` mode. It writes `/out/analysis.json`: per clip, the duration, size, frame rate, audio or not, scene changes and the loudness of each second. Read it with `readAnalysis(json, clips)`: the worker is the creator's code, so the gate checks its output.
3. `makePlan(client, { clips: metadata, instruction, targetSeconds })` builds the request (`buildPlanPrompt`, `max_tokens` 6,000 since 1.0.1: room for the model's reasoning), calls `client.complete` **once** (the gate's x402 call to the gateway, 0.015 USDC), and reads the answer (`parsePlanAnswer`). An unusable answer gives the deterministic `fallbackPlan`, with the reason; either way the plan passes the worker's checks (`checkPlan`). Before paying, `makePlan` refuses a target outside 5 to 60 s and clips all too short for a segment (`PlanParseError` `BAD_TARGET` or `NO_USABLE_CLIP`): no plan could come of them.
4. Add `"plan": { "segments": [{ "clip": "a.mp4", "from": 1.5, "to": 6, "caption": "Day one" }] }` to `/in/job.json` and run the worker in `render` mode. It writes `/out/promo.mp4` and `/out/report.json` (segments used, measured duration, `sha256` and size of the promo, hashes of the inputs).

On a refusal or a failure, the worker writes `report.json` (or `analysis.json`) with `"ok": false` and an error code, and no promo. Error messages name fields, never the content of a file or of the instruction.

## Running the worker

```sh
node src/worker/main.ts [render|analyze] [--in DIR] [--out DIR]   # exit 0 done, 2 refused, 1 failed
docker build -t video-cut-worker skills/video-cut
docker run --rm --network none --read-only -v "$PWD/in:/in:ro" -v "$PWD/out:/out" video-cut-worker [analyze]
```

The image runs as user 10001, with Node 24 and Debian's ffmpeg; it holds the worker's files only. In the compose, `/out` must be writable by user 10001.

## What the worker guarantees

- **Confined names:** a clip is a plain file name directly inside `/in` (no folder, no `..`, no absolute path, no symbolic link), with a video extension, and its first bytes must be MP4/QuickTime or Matroska/WebM.
- **No demuxer guessing:** ffmpeg and ffprobe run with the demuxer forced from those bytes and `-protocol_whitelist file`, so a file disguised as a video (a playlist, a concat list) cannot make ffmpeg read anything else.
- **Bounded decoders:** every decoder runs with one thread and `-max_pixels` (4096x4096). A stream whose frames grow past that after its header (a new H.264 SPS) is refused with `INPUT_TOO_LARGE`, in the analysis and in the render.
- **No shell:** ffmpeg and ffprobe are started with argument arrays, a minimal environment, a deadline (65 s per run, under the supervisor's 75 s) and capped output.
- **Limits:** 5 clips, 30 MB and 180 s in total, frames up to 4096x4096 and 120 fps, 20 segments, 60 subtitle cues, 16 KB of SRT, promo of 5 to 60 s and 36 MB at most (`src/limits.ts`).
- **Decode budget:** the render opens one decoder per segment, so the segments' frame sizes add up to at most twenty 1080p frames (20 cuts of 1080p clips, 5 of 4K UHD, 2 of 4096x4096). The plan maker asks the model for that many segments at most (`MAX_SEGMENTS`), its fallback keeps to it, and the worker refuses more (`INPUT_TOO_LARGE`). The worker peaks at about 1.1 GiB at this budget (measured in the image).
- **Exact length:** the plan is fitted to the target in whole frames (segments shortened or lengthened in proportion; the last frame is held if the clips run out); the promo's measured duration must be within 0.5 s of the target.
- **Deterministic:** the same inputs give the same bytes on the same image (fixed thread counts, bit-exact flags, no metadata copied, no clock in the report). Text is drawn with the skill's own bitmap font, so burned text does not depend on fonts, libass or freetype.

## Tests

`pnpm --filter @am/skill-video-cut test`: offline; the clips are made with ffmpeg's `testsrc` and `sine`. The ffmpeg tests are skipped only when ffmpeg or ffprobe is missing.
