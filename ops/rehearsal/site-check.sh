#!/usr/bin/env bash
# The strict site check of the local rehearsal (docs/rehearsal.md § 8), with the browser that cannot
# leave this machine: `web/scripts/check-site.ts` in strict mode against the site served by
# `node ops/rehearsal/src/run.ts site` (127.0.0.1:18150), its Chromium being ops/rehearsal/chromium-local.sh.
#
#   SITE_CHECK_TOOLS=<folder with playwright-core and axe-core> ops/rehearsal/site-check.sh <screenshots folder>
#
# Settings: SITE_URL (default http://127.0.0.1:18150; only 127.0.0.1 or localhost is accepted),
# REHEARSAL_CHROMIUM (the real Chromium; default: playwright-core's own, from SITE_CHECK_TOOLS), ONLY.
# A CHROME_PATH already set is refused: the browser is always the wrapper.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
out="${1:-}"
[ -n "$out" ] || { echo "usage: $0 <screenshots folder, outside the repository>" >&2; exit 2; }
[ -n "${SITE_CHECK_TOOLS:-}" ] || { echo "site-check.sh: SITE_CHECK_TOOLS must name the folder with playwright-core and axe-core" >&2; exit 2; }
if [ -n "${CHROME_PATH:-}" ]; then
  echo "site-check.sh: CHROME_PATH is set ('$CHROME_PATH'): the local check always uses ops/rehearsal/chromium-local.sh; unset it" >&2
  exit 2
fi
site="${SITE_URL:-http://127.0.0.1:18150}"
case "$site" in
  http://127.0.0.1:*|http://localhost:*) ;;
  *) echo "site-check.sh: SITE_URL must be on this machine (http://127.0.0.1:<port> or http://localhost:<port>), got '$site'" >&2; exit 2;;
esac
if [ -z "${REHEARSAL_CHROMIUM:-}" ]; then
  REHEARSAL_CHROMIUM="$(cd "$SITE_CHECK_TOOLS" && node -e 'process.stdout.write(require(require.resolve("playwright-core", { paths: [process.cwd()] })).chromium.executablePath())')"
fi
export REHEARSAL_CHROMIUM
exec env SITE_URL="$site" STRICT=1 CHROME_PATH="$HERE/chromium-local.sh" node "$REPO/web/scripts/check-site.ts" "$out"
