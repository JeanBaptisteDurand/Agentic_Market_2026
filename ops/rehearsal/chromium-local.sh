#!/usr/bin/env bash
# A Chromium that cannot resolve any name but this machine's, for the strict site check of the local
# rehearsal (docs/rehearsal.md § 8). The site's Content-Security-Policy allows the Proofs page to call
# the public Hedera testnet relays (`connect-src https://testnet.hashio.io https://296.rpc.thirdweb.com`):
# without this wrapper, a run documented as local would reach them. Every other name fails with
# ERR_NAME_NOT_RESOLVED.
#
#   REHEARSAL_CHROMIUM=<a Chromium binary> ops/rehearsal/chromium-local.sh <Chromium arguments>
#
# Used as CHROME_PATH by ops/rehearsal/site-check.sh. The rule is appended last: Chromium keeps the
# last value of a repeated switch, so no argument given before it can replace it.
set -euo pipefail
real="${REHEARSAL_CHROMIUM:-}"
if [ -z "$real" ] || [ ! -x "$real" ]; then
  echo "chromium-local.sh: REHEARSAL_CHROMIUM must name an executable Chromium (got '${real}')" >&2
  exit 2
fi
exec "$real" "$@" "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1"
