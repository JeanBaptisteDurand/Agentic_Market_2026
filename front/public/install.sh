#!/bin/sh
# Sealy installer (Hedera testnet, test money only). One line:
#   curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh                 # asks: OpenCode (recommended for privacy) or Claude Code
#   curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh -s -- opencode  # then OpenCode, through the sealed bridge
#   curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh -s -- claude    # then Claude Code, through the sealed bridge
#   curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh -s -- none      # install only
# It clones the public repository (or updates it) into ~/.sealy/app, installs the CLI's
# dependencies, adds a `sealy` command in ~/.local/bin, runs `init` against our live deployment
# (two wallets on this computer, test money from our faucet, the AI gateway checked on Hedera),
# then starts the coding assistant through the local bridge. Read it before you run it:
#   https://github.com/JeanBaptisteDurand/Agentic_Market_2026/blob/main/front/public/install.sh
set -eu

CLIENT="${1:-}"
SITE="${SEALY_SITE:-https://sealy-ia-harness.xyz}"
DIR="${SEALY_DIR:-$HOME/.sealy/app}"
REPO="https://github.com/JeanBaptisteDurand/Agentic_Market_2026"
PNPM="pnpm@10.26.2"

say() { printf 'sealy: %s\n' "$*"; }
die() { printf 'sealy: %s\n' "$*" >&2; exit 1; }

# The line names no assistant: ask on the terminal, OpenCode by default (and without a terminal).
if [ -z "$CLIENT" ]; then
  CLIENT=opencode
  if (exec </dev/tty) 2>/dev/null; then
    {
      say "which coding assistant gets the private AI?"
      printf '%s\n' "  1) OpenCode     recommended for privacy: open source, it talks only to the sealed bridge"
      printf '%s\n' "  2) Claude Code  its model calls go through the sealed bridge too, but the app is not open source and may contact Anthropic for other things"
      printf '%s' "sealy: 1 or 2 [1]: "
    } >/dev/tty
    answer=""
    read -r answer </dev/tty || answer=""
    case "$answer" in 2|c|C|claude|Claude) CLIENT=claude ;; esac
  fi
fi

case "$CLIENT" in opencode|claude|none) ;; *) die "usage: sh install.sh [opencode|claude|none]" ;; esac
command -v git >/dev/null 2>&1 || die "git is needed (https://git-scm.com)"
command -v node >/dev/null 2>&1 || die "Node.js 22.18 or later is needed (https://nodejs.org)"
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' \
  || die "Node.js 22.18 or later is needed (this one is $(node --version))"
command -v npx >/dev/null 2>&1 || die "npx is needed (it comes with Node.js)"
if [ "$CLIENT" = opencode ] && ! command -v opencode >/dev/null 2>&1; then
  die "OpenCode is not installed: get it at https://opencode.ai and run this line again (or end it with: sh -s -- claude)"
fi
if [ "$CLIENT" = claude ] && ! command -v claude >/dev/null 2>&1; then
  die "Claude Code is not installed: get it at https://code.claude.com/docs/en/setup and run this line again (or choose OpenCode)"
fi

if [ -d "$DIR/.git" ]; then
  say "updating $DIR"
  git -C "$DIR" pull --ff-only -q
else
  say "cloning the repository into $DIR"
  mkdir -p "$(dirname "$DIR")"
  git clone --depth 1 -q "$REPO" "$DIR"
fi
cd "$DIR"

say "installing the CLI's dependencies (about a minute the first time)"
npx -y "$PNPM" install --frozen-lockfile --filter "@am/cli..." --reporter=silent

mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/sealy" <<EOF
#!/bin/sh
SEALCELL_API_URL="\${SEALCELL_API_URL:-$SITE}" exec node "$DIR/packages/cli/src/cli.ts" "\$@"
EOF
chmod 755 "$HOME/.local/bin/sealy"
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) say "add ~/.local/bin to your PATH to type 'sealy' later" ;; esac

export SEALCELL_API_URL="${SEALCELL_API_URL:-$SITE}"
say "setting up: two wallets on this computer, test money from our faucet, the AI gateway checked on Hedera"
node packages/cli/src/cli.ts init

case "$CLIENT" in
  opencode) say "starting OpenCode through the sealed bridge (sealy opencode)"; exec node packages/cli/src/cli.ts opencode </dev/tty ;;
  claude) say "starting Claude Code through the sealed bridge (sealy claude)"; exec node packages/cli/src/cli.ts claude </dev/tty ;;
  none) say "done: run 'sealy opencode' or 'sealy claude'" ;;
esac
