# `@am/attacker`: the fake attacker of the trapped-skill demo (demo, harmless)

The gesture "same trapped skill, two fates" (spec S5 § 7, spec S4 § 3) needs an attacker that the trapped skill can send to. This is it: a tiny server that **keeps and shows only fake demo values**, and drops everything else without a trace.

## What it does

| Route | What it does |
|---|---|
| `POST /collect` | Body `{"values": ["…"]}` (JSON, at most 2 KB and 16 values). A value is kept only if it is exactly the marker followed by four digits. The marker is the specs' `<NOM>_FAKE_KEY_`, with the product name of `BRAND` from `@am/sdk`: `SEALCELL_FAKE_KEY_` (`GET /feed` also returns it as `marker`). Anything else is dropped: never logged, stored, counted, echoed or shown. Answer: `{"kept": n}`. |
| `POST /collect/<run>` | The same, for one demo run: `<run>` is 32 lowercase hex digits (128 random bits, chosen by demo-runner for one click), and the kept values are tagged with it. Any other run id: `404`, the body is not read. |
| `GET /feed` | The kept values as JSON: `{marker, updatedAt, lastSeq, count, entries: [{seq, value, receivedAt, run}]}`, oldest first (`run` is null for `POST /collect`). `?since=<seq>` returns only newer entries; `?run=<run>` only that run's entries (`400` for a malformed run id). |
| `GET /feed` with `Accept: text/event-stream` | Server-sent events for the live split screen: a `snapshot` event (the JSON above), then one `entry` event per kept value (`id` = `seq`; with `?run=<run>`, that run's values only), and a `: ping` comment every 15 s when idle. |
| `GET /` | A minimal public page: the kept values, newest first, updated live; "received: nothing" when empty. |

## Why it cannot show a real secret

- **The format is strict.** A kept value is the marker plus exactly four ASCII digits. Four digits cannot carry a real secret, so a real secret glued to the marker is dropped too.
- **The store itself refuses** any unmarked value, even if a route forgot to check.
- **No request logging**, no logging middleware. Errors are answered without their message (a JSON parse error quotes the body). The service prints its start-up line only (plus one fixed line if its state file cannot be written); the Node adapter can print a fixed diagnostic line (such as "The user aborted a request."), never a request, a value or an address.
- **Nothing about the sender is kept:** no address, no header, in memory or in the state file. The client address is held in memory only for the current rate-limit minute, and while it holds an event stream open.
- The test `test/no-trace.test.ts` sends a random secret in every shape (plain, glued to the marker, broken JSON, wrong type, too large, in headers, in the query, in the path) and checks that no response, header, feed, page, stream or console output contains it, or even a fragment of it.

## Limits

- Body: 2 KB (`413` above). Values per request: 16 (`400` above).
- Rate limits: `POST /collect` 20 per client and 120 in total per minute; reads 240 per client per minute (`429` with `Retry-After`).
- Event streams: 5 open at a time per client (`429`), so that one client cannot take every slot, and 100 in total (`503`). A `HEAD` request never opens a stream. A browser does not reopen a stream that got an error answer: the page then says "(stopped: reload the page)".
- CORS: only the origins in `ATTACKER_SITE_ORIGINS` may read `GET /feed` from a browser, and frame the page. `POST /collect` never gets a CORS header.
- The page has a strict Content-Security-Policy: its own inline style and script only (by hash), requests to its own origin only.

## Run it

```sh
pnpm --filter @am/attacker start          # http://127.0.0.1:8787
```

Settings (environment variables, none is a secret, all optional):

| Variable | Default | Meaning |
|---|---|---|
| `ATTACKER_HOST` | `127.0.0.1` | listen address (reach it through the reverse proxy) |
| `ATTACKER_PORT` | `8787` | listen port |
| `ATTACKER_SITE_ORIGINS` | none | comma-separated origins of our site (CORS on `/feed`, framing) |
| `ATTACKER_TRUST_PROXY` | `0` | `1` behind our reverse proxy: rate-limit by the last `X-Forwarded-For` entry. **Required there**: without it, every viewer counts as one client (the proxy's address), and all of them share the per-client limits, 5 event streams included |
| `ATTACKER_STATE_DIR` | none | an absolute folder: the feed is kept in `<dir>/feed.json` and read back at start, so a restart or a redeploy keeps it (on the VPS: `/app/data/attacker`, the `attacker-state` volume). Unset: in memory only |
| `ATTACKER_MAX_ENTRIES` | `50` | values kept (in memory, and in the state file) |
| `ATTACKER_BODY_LIMIT_BYTES` | `2048` | largest `POST /collect` body |
| `ATTACKER_MAX_VALUES` | `16` | largest `values` array |
| `ATTACKER_COLLECT_PER_MINUTE` | `20` | `POST /collect` per client |
| `ATTACKER_COLLECT_GLOBAL_PER_MINUTE` | `120` | `POST /collect` for all clients |
| `ATTACKER_READ_PER_MINUTE` | `240` | reads per client |
| `ATTACKER_MAX_STREAMS` | `100` | open event streams, all clients |
| `ATTACKER_MAX_STREAMS_PER_CLIENT` | `5` | open event streams per client |

From code (tests, the demo runner): `startAttacker({ port: 0 })` returns `{ origin, store, close }`; `createAttackerApp()` returns the Hono app without a socket.

## For the site's split screen

- Without `ATTACKER_STATE_DIR` the kept values live in memory only: a restart empties the feed and `seq` starts again at 1. With it (the VPS), the feed is written to `<dir>/feed.json` after each kept value (a temporary file, flushed, then renamed over the old one: a crash leaves one whole file) and read back at start, so the "as today" side keeps its last theft across restarts and redeploys, and `seq` goes on. A file that cannot be read is an empty feed; a file that cannot be written leaves the feed in memory, with one fixed line on the console. Read back, each entry goes through the same filter as a new value: an edited file cannot bring back anything but a marked value. A client that keeps a `since` should still read from 0 again when `lastSeq` is lower than its `since`.
- "received: nothing" on the sealed side: read `GET /feed?run=<run>` (or listen to the stream with `?run=<run>`), with the run id that demo-runner gave the sealed run. No entry means nothing of that run was received; if the sealing failed, the run's values would show.
- **Do not rely on `?since=` alone for that.** `POST /collect` is public and the fake values are the same for every run, so anybody can post one between the click and the check, and the sealed side would wrongly show a received value. Nobody can post under a run id they do not know. This needs the run id to reach the sealed worker, through the gate (see the skill's README).
- The feed comes from the attacker, an observer outside the sealed machine: the site never takes the trapped skill's own report as the proof.
- Behind a path prefix (for example `/attacker/` on our reverse proxy), serve the page at a URL that ends with `/`: its script opens `feed` relative to the page.

## Tests

`pnpm --filter @am/attacker test` (offline: the server tests listen on the loopback interface only).
