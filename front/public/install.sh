#!/bin/sh
# Sealy installer (Hedera testnet, test money only). One line:
#   curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh                 # asks: OpenCode (recommended for privacy) or Claude Code
#                                                                           # (with no terminal, as in CI or an agent's shell: install only)
#   curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh -s -- opencode  # then OpenCode, through the sealed bridge
#   curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh -s -- claude    # then Claude Code, through the sealed bridge
#   curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh -s -- none      # install only
# It clones the public repository (or updates it) into ~/.sealy/app, installs the CLI's
# dependencies, adds a `sealy` command in ~/.local/bin (and `sealcell`, the same launcher under the name
# the CLI prints in its hints), runs `init` against our live deployment
# (two wallets on this computer, test money from our faucet, the AI gateway checked on Hedera),
# then starts the coding assistant through the local bridge. macOS, Linux and WSL; on Windows, use WSL.
# Read it before you run it:
#   https://github.com/JeanBaptisteDurand/Agentic_Market_2026/blob/main/front/public/install.sh
set -eu

# Sealy says hello (the team's art, sealy.ascii), with the shell's own read and printf only.
while IFS= read -r line; do printf '%s\n' "$line"; done <<'SEALY_ART'
               ▄▄▄▄
         ▄▄████████████▄▄
       ▄██████████████████▄
      ████▀▀██████████▀▀████            ▄▄▄▄   ▄▄▄▄▄▄   ▄▄▄▄   ▄▄      ▄▄  ▄▄
     ████ ▀  ████████ ▀  ████          ██  ▀▀  ██      ██  ██  ██      ██  ██
    ▄████▄  ▄████████▄  ▄████▄          ▀▀█▄▄  ██▀▀▀   ██▄▄██  ██       ▀██▀
     ██████████▀▀▀▀██████████          ▄▄  ██  ██      ██  ██  ██        ██
▀▀▀▀▀▀████▀█████▄▄█████▀████▀▀▀▀▀▀      ▀▀▀▀   ▀▀▀▀▀▀  ▀▀  ▀▀  ▀▀▀▀▀▀    ▀▀
▀▀▀▀▀ ▀█▄██▀██▄▀▄▄▀▄██▀██▄█▀ ▀▀▀▀▀
 ▀▀▀▀▀   ▀██████████████▀   ▀▀▀▀▀
             ▀▀▀▀▀▀▀▀
SEALY_ART
echo

CLIENT="${1:-}"
HERE="$(pwd)"
SITE="${SEALY_SITE:-https://sealy-ia-harness.xyz}"
DIR="${SEALY_DIR:-$HOME/.sealy/app}"
REPO="https://github.com/JeanBaptisteDurand/Agentic_Market_2026"
PNPM="pnpm@10.26.2"
OPENCODE_PKG="opencode-ai@1.18.35"
OPENCODE_DIR="$HOME/.sealy/opencode"
BIN="$HOME/.local/bin"

# npm's "new version available" notice is not ours to print in the middle of a quiet install (installer-3, 6/12)
NPM_CONFIG_UPDATE_NOTIFIER=false; export NPM_CONFIG_UPDATE_NOTIFIER
say() { printf 'sealy: %s\n' "$*"; }
die() { printf 'sealy: %s\n' "$*" >&2; exit 1; }

# The system: macOS, Linux and WSL (Linux on Windows) run this script; native Windows shells do not.
case "$(uname -s 2>/dev/null)" in
  Darwin) SYSTEM=macOS ;;
  Linux) if grep -qi microsoft /proc/version 2>/dev/null; then SYSTEM="WSL (Linux on Windows)"; else SYSTEM=Linux; fi ;;
  MINGW*|MSYS*|CYGWIN*) die "on Windows, run this line in WSL, the Linux inside Windows (https://learn.microsoft.com/windows/wsl/install), with Node.js and the assistant installed there" ;;
  *) SYSTEM="$(uname -s 2>/dev/null || echo unknown) (untested: it may work with git, Node.js 22.18+ and the assistant)" ;;
esac

# A terminal? `curl … | sh` typed in one keeps it (/dev/tty opens). A coding agent's shell, CI,
# `docker run` without -t or `ssh host '…'` have none, and no assistant can start there.
TTY=
if (exec </dev/tty) 2>/dev/null; then TTY=1; fi

# The line names no assistant: ask on the terminal, OpenCode by default; without a terminal, install only.
if [ -z "$CLIENT" ]; then
  if [ -n "$TTY" ]; then
    CLIENT=opencode
    {
      say "which coding assistant gets the private AI?"
      printf '%s\n' "  1) OpenCode     recommended for privacy: open source; its model calls go only to the sealed bridge"
      printf '%s\n' "  2) Claude Code  its model calls go through the sealed bridge too, but the app is not open source and may contact Anthropic for other things"
      printf '%s' "sealy: 1 or 2 [1]: "
    } >/dev/tty
    answer=""
    read -r answer </dev/tty || answer=""
    case "$answer" in 2|c|C|claude|Claude) CLIENT=claude ;; esac
  else
    CLIENT=none
    say "no terminal here, so no assistant can start: installing only"
  fi
fi

case "$CLIENT" in opencode|claude|none) ;; *) die "usage: sh install.sh [opencode|claude|none]" ;; esac
command -v git >/dev/null 2>&1 || die "git is needed (https://git-scm.com)"
# Node.js runs the CLI's .ts files directly: type stripping is on by default from 22.18 (and 23.6 in the 23 line).
NEED_NODE="Node.js 22.18 or later (23.6 or later in the 23 line) is needed (https://nodejs.org)"
command -v node >/dev/null 2>&1 || die "$NEED_NODE"
node_ok() {
  v=${1#v}; major=${v%%.*}; rest=${v#*.}; minor=${rest%%.*}
  case "$major" in ''|*[!0-9]*) return 1 ;; esac
  case "$minor" in ''|*[!0-9]*) return 1 ;; esac
  [ "$major" -gt 23 ] || { [ "$major" -eq 23 ] && [ "$minor" -ge 6 ]; } || { [ "$major" -eq 22 ] && [ "$minor" -ge 18 ]; }
}
NODE_VERSION="$(node --version 2>/dev/null </dev/null)" || NODE_VERSION=unknown
node_ok "$NODE_VERSION" || die "$NEED_NODE; this one is $NODE_VERSION"
NODE_BIN="$(command -v node)"
command -v npx >/dev/null 2>&1 || die "npx is needed (it comes with Node.js)"
# OpenCode missing: install it for this user only (no sudo, no change to the shell's files), in ~/.sealy/opencode.
if [ "$CLIENT" = opencode ] && ! command -v opencode >/dev/null 2>&1; then
  if [ ! -x "$OPENCODE_DIR/node_modules/.bin/opencode" ]; then
    command -v npm >/dev/null 2>&1 \
      || die "OpenCode is not installed and npm is missing: get OpenCode at https://opencode.ai and run this line again (or end it with: sh -s -- claude)"
    say "OpenCode is not installed: installing $OPENCODE_PKG for you, in ~/.sealy/opencode (no sudo)"
    npm install --prefix "$OPENCODE_DIR" --no-fund --no-audit --loglevel=error "$OPENCODE_PKG" >/dev/null </dev/null \
      || die "OpenCode could not be installed (see above): get it at https://opencode.ai and run this line again"
  fi
  PATH="$OPENCODE_DIR/node_modules/.bin:$PATH"; export PATH
  command -v opencode >/dev/null 2>&1 || die "OpenCode could not be installed: get it at https://opencode.ai and run this line again"
fi
if [ "$CLIENT" = claude ] && ! command -v claude >/dev/null 2>&1; then
  die "Claude Code is not installed: get it at https://code.claude.com/docs/en/setup and run this line again (or choose OpenCode)"
fi

# Runs a command for at most $1 seconds and returns its status (or that of its stop): a timer stops it, itself
# stopped when the command ends first (each waited for in silence: sh would otherwise print "Terminated" for it).
at_most() {
  limit_s=$1; shift
  "$@" &
  limit_pid=$!
  ( sleep "$limit_s"; kill "$limit_pid" ) >/dev/null 2>&1 </dev/null &
  limit_timer=$!
  limit_status=0
  wait "$limit_pid" 2>/dev/null || limit_status=$?
  kill "$limit_timer" 2>/dev/null || :
  wait "$limit_timer" 2>/dev/null || :
  return "$limit_status"
}

# When it starts, OpenCode 1.x (seen on 1.18.35, the version installed above) installs its own plugin package
# (@opencode-ai/plugin, of its own version) into its config folder, in the background, and on a fresh folder its
# sessions wait for that install: from 43 s to 8 minutes measured on 6/12. So put the package there now with npm
# (a few seconds), as OpenCode lays it out (exact version, no install scripts; package.json, package-lock.json,
# node_modules): OpenCode then skips its own install. OpenCode 2.x installs nothing there (seen on 2.4.4). Best
# effort: OpenCode gets 30 s to give its version and npm 90 s; a plugin package already there is left as it is,
# and a failure only prints one line.
opencode_plugin() {
  config="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
  plugin="$config/node_modules/@opencode-ai/plugin"
  if [ -e "$plugin" ] || [ -L "$plugin" ]; then return 0; fi
  itself="OpenCode may install it itself at its first start, and that session may wait up to several minutes for it"
  version="$(at_most 30 opencode --version 2>/dev/null </dev/null)" || version=
  # 1.x prints its bare version (1.18.35); 2.x prints "opencode v2.4.4" and needs nothing here
  case "$version" in 1.[0-9]*.[0-9]*) ;; '') say "OpenCode's version could not be read: $itself"; return 0 ;; *) return 0 ;; esac
  case "$version" in *[!0-9A-Za-z.+-]*) say "OpenCode's version could not be read: $itself"; return 0 ;; esac
  command -v npm >/dev/null 2>&1 || { say "npm is missing: $itself"; return 0; }
  say "installing OpenCode's own plugin package (@opencode-ai/plugin@$version) into $config, so that its first session does not wait for it"
  at_most 90 npm install --prefix "$config" --save-exact --ignore-scripts --no-fund --no-audit --loglevel=error "@opencode-ai/plugin@$version" >/dev/null 2>&1 </dev/null \
    || say "OpenCode's plugin package could not be installed now (npm failed or took over 90 s): $itself"
}
if [ "$CLIENT" = opencode ]; then opencode_plugin; fi

# The children never read the script: under `curl | sh` their input would be the rest of this file.
if [ -d "$DIR/.git" ]; then
  say "updating $DIR"
  git -C "$DIR" pull --ff-only -q </dev/null || die "could not update $DIR (see above): move it away and run this line again"
else
  say "cloning the repository into $DIR"
  mkdir -p "$(dirname "$DIR")"
  git clone --depth 1 -q "$REPO" "$DIR" </dev/null || die "could not clone $REPO (see above): check the network and run this line again"
fi
cd "$DIR"

say "installing the CLI's dependencies (about a minute the first time)"
# Quiet, but fatal errors stay on screen; no question before replacing an old node_modules (no terminal on its input).
npx -y "$PNPM" install --frozen-lockfile --filter "@am/cli..." --loglevel=error --config.confirm-modules-purge=false </dev/null \
  || die "installing the dependencies failed (see above): run this line again"

# Two names for the same launcher: `sealy`, and `sealcell`, the name the CLI prints in its own hints.
# It runs the CLI with the Node.js checked above ($NODE_VERSION), or the one on PATH if that one is gone.
mkdir -p "$BIN"
cat > "$BIN/sealy" <<EOF
#!/bin/sh
# Written by the Sealy installer: the CLI in $DIR, with Node.js $NODE_VERSION.
if [ -d "$OPENCODE_DIR/node_modules/.bin" ]; then PATH="$OPENCODE_DIR/node_modules/.bin:\$PATH"; export PATH; fi
NODE_BIN="$NODE_BIN"; [ -x "\$NODE_BIN" ] || NODE_BIN=node
SEALCELL_API_URL="\${SEALCELL_API_URL:-$SITE}" exec "\$NODE_BIN" "$DIR/packages/cli/src/cli.ts" "\$@"
EOF
cp "$BIN/sealy" "$BIN/sealcell"
chmod 755 "$BIN/sealy" "$BIN/sealcell"
case ":$PATH:" in
  *":$BIN:"*) SEALY=sealy ;;
  *) SEALY="$BIN/sealy"
     say "$BIN is not on your PATH: type '$SEALY', or add this line to ~/.zshrc or ~/.bashrc to type 'sealy' and 'sealcell':"
     printf '%s\n' "  export PATH=\"\$HOME/.local/bin:\$PATH\"" ;;
esac

export SEALCELL_API_URL="${SEALCELL_API_URL:-$SITE}"
say "on $SYSTEM; setting up: two wallets on this computer, test money from our faucet, the AI gateway checked on Hedera"
# init's closing "Next" lines name the launcher as it can be typed here (the full path when ~/.local/bin is not on PATH)
SEALCELL_LAUNCHER="$SEALY" node packages/cli/src/cli.ts init </dev/null \
  || die "your Hedera account is not ready yet (see above): get HBAR as shown, then run this same line again; nothing is lost"

case "$CLIENT" in
  opencode) NAME=OpenCode ;;
  claude) NAME="Claude Code" ;;
  none) say "done: run '$SEALY opencode' or '$SEALY claude' in a terminal"; exit 0 ;;
esac
no_terminal() { say "done, but no terminal here, so $NAME cannot start: run '$SEALY $CLIENT' in a terminal"; exit 0; }
[ -n "$TTY" ] || [ -t 0 ] || no_terminal
say "starting $NAME through the sealed bridge ($SEALY $CLIENT), in $HERE"
set -- "$NODE_BIN" "$DIR/packages/cli/src/cli.ts" "$CLIENT"
# The assistant works in the folder the line was run from, not in our copy of the repository.
cd "$HERE"
if [ -t 0 ]; then exec "$@"; fi
# The assistant needs the terminal as its input. Under `curl | sh` the input is the pipe, so hand it the
# terminal's own device (/dev/ttys004, /dev/pts/3): both assistants are built with Bun, which cannot
# watch /dev/tty itself on macOS (its kqueue answers EINVAL and the assistant exits at once).
# The device: from stderr, else from stdout (fd 3: inside $(…) fd 1 is a pipe), else this shell's terminal.
term=
exec 3>&1
if [ -t 2 ]; then term=$(tty <&2 2>/dev/null) || term=
elif [ -t 3 ]; then term=$(tty <&3 2>/dev/null) || term=
else term=/dev/$(ps -o tty= -p $$ 2>/dev/null | tr -d ' ')
fi
exec 3>&-
case "$term" in /dev/tty[a-z0-9]*|/dev/pts/*) ;; *) term=/dev/tty ;; esac
# A device that does not open for reading (after `su`, the terminal is still the first user's): /dev/tty.
(exec <"$term") 2>/dev/null || term=/dev/tty
(exec <"$term") 2>/dev/null || no_terminal
exec "$@" <"$term"
