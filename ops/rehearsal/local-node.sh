#!/usr/bin/env bash
# Local Hedera network for the rehearsal: the official @hashgraph/hedera-local 2.40.2, installed in a
# throwaway folder (never globally), with two changes so it never collides with other projects of the
# machine: the mirror node's Postgres is published on REHEARSAL_DB_PORT (default 5434) instead of
# 5433, and the consensus node's bridge network uses REHEARSAL_SUBNET (default 10.227, i.e.
# 10.227.0.0/16) instead of 172.27.0.0/16. Nothing else is changed. The tool's own `stop` only runs `docker compose down -v` in its own
# compose project ("hedera-local") and removes networks named "hedera-*": it never touches other
# containers, volumes or images. This script lists the running containers before and after and fails
# if one of them disappeared.
#
#   ops/rehearsal/local-node.sh start | stop | status
#
# Settings: REHEARSAL_HOME (default: ops/rehearsal/.local, git-ignored: Docker Desktop shares /Users with
# its VM, not always the temporary folders), REHEARSAL_DB_PORT (default 5434), REHEARSAL_SUBNET,
# REHEARSAL_RELAY_WAIT_SECONDS (default 120: how long a start waits for the relay to answer chain 298).
set -euo pipefail

VERSION="2.40.2"
HERE="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="${REHEARSAL_HOME:-$HERE/.local}"
DB_PORT="${REHEARSAL_DB_PORT:-5434}"
SUBNET="${REHEARSAL_SUBNET:-10.227}"
PKG="$HOME_DIR/tool/node_modules/@hashgraph/hedera-local"
WORKDIR="$HOME_DIR/work"
RELAY_WAIT="${REHEARSAL_RELAY_WAIT_SECONDS:-120}"
# Always this machine's relay: a start is good only when it answers the local chain id (298 = 0x12a).
RELAY_URL="http://127.0.0.1:7546"
cmd="${1:-status}"

case "$DB_PORT" in (*[!0-9]*|'') echo "REHEARSAL_DB_PORT must be a port number" >&2; exit 2;; esac
case "$RELAY_WAIT" in (*[!0-9]*|'') echo "REHEARSAL_RELAY_WAIT_SECONDS must be a number of seconds" >&2; exit 2;; esac
if ! [[ "$SUBNET" =~ ^[0-9]{1,3}\.[0-9]{1,3}$ ]]; then echo "REHEARSAL_SUBNET must be two octets, like 10.227" >&2; exit 2; fi

install_tool() {
  if [ ! -f "$PKG/package.json" ] || ! grep -q "\"version\": \"$VERSION\"" "$PKG/package.json"; then
    mkdir -p "$HOME_DIR/tool"
    (cd "$HOME_DIR/tool" && npm init -y >/dev/null && npm install --no-audit --no-fund "@hashgraph/hedera-local@$VERSION" >/dev/null)
  fi
  # The one change: the mirror node's database port (docker-compose.yml and the tool's port check).
  sed -i.orig -E "s/\"5433:5432\"/\"$DB_PORT:5432\"/" "$PKG/docker-compose.yml"
  sed -i.orig -E "s/(NECESSARY_PORTS = \[[0-9, ]*)5433/\1$DB_PORT/" "$PKG/build/constants.js"
  grep -q "\"$DB_PORT:5432\"" "$PKG/docker-compose.yml"
  for f in docker-compose.yml compose-network/grafana/datasources/grafana_ds.yml compose-network/prometheus/prometheus.yml; do
    sed -i.orig -E "s/172\.27\./$SUBNET./g" "$PKG/$f"
  done
  if docker network ls --format '{{.Name}}' | grep -qv '^hedera-'; then
    for id in $(docker network ls -q); do
      if docker network inspect "$id" --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}' | grep -q "^$SUBNET\.\| $SUBNET\."; then
        name="$(docker network inspect "$id" --format '{{.Name}}')"
        case "$name" in hedera-*) ;; *) echo "REHEARSAL_SUBNET $SUBNET.0.0/16 is used by the network $name: choose another" >&2; exit 2;; esac
      fi
    done
  fi
}

# The tool's compose project: the containers it creates carry this label (docker compose runs in its
# package folder, named hedera-local). Only these are left out of the before/after comparison.
TOOL_PROJECT="hedera-local"

running() { docker ps --format '{{.Names}}' | sort; }

# The running containers that are NOT the tool's (by compose project label, never by name: a container
# of the user named "grafana" or "minio" is still checked).
running_others() {
  docker ps --format '{{.Names}}	{{.Label "com.docker.compose.project"}}' | awk -F '\t' -v p="$TOOL_PROJECT" '$2 != p { print $1 }' | sort
}

check_others_kept() {
  local before="$1" after
  after="$(running)"
  local missing
  missing="$(comm -23 <(echo "$before" | grep -v '^$' || true) <(echo "$after"))"
  if [ -n "$missing" ]; then
    echo "ERROR: containers that were running before are gone: $missing" >&2
    return 1
  fi
}

# The relay answers eth_chainId with 298 (0x12a): the network is really up.
relay_answers_298() {
  curl -s -m 3 -X POST -H 'content-type: application/json' \
    --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "$RELAY_URL" 2>/dev/null | grep -q '"result":"0x12a"'
}

# Asks the relay every 2 s until it answers 298 or REHEARSAL_RELAY_WAIT_SECONDS have passed (bounded).
wait_for_relay() {
  local deadline=$(( $(date +%s) + RELAY_WAIT ))
  while ! relay_answers_298; do
    if [ "$(date +%s)" -ge "$deadline" ]; then return 1; fi
    sleep 2
  done
}

# One start of the tool, good only if the tool exits 0 AND the relay then answers chain 298.
start_once() {
  (cd "$PKG" && set -o pipefail && node build/index.js start --workdir "$WORKDIR" --verbose "${REHEARSAL_VERBOSE:-info}" | tee "$HOME_DIR/start.log") || return 1
  wait_for_relay
}

# The Docker engine must already be running: this script never starts it (starting Docker Desktop
# brings back the containers of other projects, a side effect on them that nobody asked for).
require_engine() {
  if ! docker info >/dev/null 2>&1; then
    echo "The Docker engine is not running. Start it yourself if you accept that it restarts the containers of other projects; this script never starts it." >&2
    exit 3
  fi
}

case "$cmd" in
  start)
    require_engine
    before="$(running_others)"
    install_tool
    mkdir -p "$WORKDIR"
    # The tool's first start on a fresh install, and often right after a stop, ends with "docker's misconfiguration"
    # or "trying to connect to port 5600": Docker Desktop could not mount a file inside another bind mount yet
    # ("error mounting … genesis-network.json", docs/rehearsal.md B18 and § 7). The tool's own stop, then one more
    # start, has always worked: done once here, never more.
    # The tool's exit code is not enough: on a first start it printed "TERMINATED due to docker's misconfiguration"
    # and exited 0 (docs/rehearsal.md § 6.5). A start counts as good only when the relay answers chain 298 within
    # REHEARSAL_RELAY_WAIT_SECONDS.
    if ! start_once; then
      echo "local-node.sh: the first start failed (or the relay on 127.0.0.1:7546 did not answer chain 298 within ${RELAY_WAIT} s); the tool's stop, then one more start" >&2
      (cd "$PKG" && node build/index.js stop --workdir "$WORKDIR") || true
      if ! start_once; then
        echo "local-node.sh: the second start failed too (or its relay never answered chain 298); the tool's stop (no third start)" >&2
        # leave nothing up after a failure: whatever this second start brought up is stopped here
        (cd "$PKG" && node build/index.js stop --workdir "$WORKDIR") || true
        check_others_kept "$before" || true
        exit 1
      fi
    fi
    echo "local-node.sh: the relay answers chain 298 on $RELAY_URL"
    check_others_kept "$before"
    ;;
  stop)
    if ! docker info >/dev/null 2>&1; then echo "The Docker engine is not running: nothing to stop (it is not started)."; exit 0; fi
    before="$(running_others)"
    if [ -f "$PKG/package.json" ]; then
      (cd "$PKG" && node build/index.js stop --workdir "$WORKDIR")
    fi
    check_others_kept "$before"
    ;;
  status)
    curl -s -X POST -H 'content-type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' http://127.0.0.1:7546 || echo "relay: down"
    echo
    curl -s "http://127.0.0.1:5551/api/v1/network/nodes?limit=1" | head -c 300 || echo "mirror: down"
    echo
    ;;
  *) echo "usage: $0 start|stop|status" >&2; exit 2;;
esac
