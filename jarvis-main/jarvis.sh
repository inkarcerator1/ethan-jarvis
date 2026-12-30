#!/usr/bin/env bash
# jarvis.sh: set up, refresh and launch JARVIS on this Mac, in one command.
#
#   ./jarvis.sh            install or update everything, then start JARVIS
#   ./jarvis.sh --relogin  also mint a fresh Claude subscription token first
#
# Costs nothing to run. The brain uses your Claude subscription (no API key),
# and the voice is macOS's built-in `say` (no Fish Audio key needed).
# The only thing you may be asked to do is click "Authorize" in your browser
# the first time, so JARVIS gets a year-long subscription login.

set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
LOGS="$ROOT/.jarvis-logs"
TOOLS="$HOME/.jarvis-tools"
mkdir -p "$LOGS"

say_step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
note()     { printf '    %s\n' "$*"; }
die()      { printf '\n\033[1;31mxx %s\033[0m\n' "$*" >&2; exit 1; }
# Never stop silently: name the line that failed, and how to resume.
trap 'printf "\n\033[1;31mxx Stopped at line %s: %s\033[0m\n    Run ./jarvis.sh again to carry on from here.\n" "$LINENO" "$BASH_COMMAND" >&2' ERR

RELOGIN=0
for arg in "$@"; do
  case "$arg" in
    --relogin) RELOGIN=1 ;;
    -h|--help) sed -n 2,11p "$0"; exit 0 ;;
    *) die "unknown option: $arg" ;;
  esac
done

[ "$(uname -s)" = "Darwin" ] || die "JARVIS needs macOS (AppleScript, the Mac voice, notifications)."
export PATH="$HOME/.local/bin:$TOOLS/node/bin:$PATH"

# ---------------------------------------------------------------- Claude Code
say_step "Claude Code: native build, latest version"
if ! command -v claude >/dev/null 2>&1; then
  note "Not installed; installing the native build."
  curl -fsSL https://claude.ai/install.sh | bash
else
  real="$(python3 -c 'import os,shutil;print(os.path.realpath(shutil.which("claude")))' 2>/dev/null || true)"
  case "$real" in
    *"/.local/share/claude/"*) claude update || note "update check failed; carrying on with $(claude --version)" ;;
    *) note "Found a non-native install ($real); switching to the native build."
       claude install latest || note "native install reported a problem; carrying on" ;;
  esac
fi
hash -r
# The native build lives in ~/.local/bin, ahead of any Homebrew copy.
export PATH="$HOME/.local/bin:$PATH"
command -v claude >/dev/null 2>&1 || die "claude is not on PATH after installing. Open a new Terminal and run ./jarvis.sh again."
note "$(claude --version)"

# --------------------------------------------------------------------- Python
say_step "Python 3.11+"
PY=""
for cand in python3.13 python3.12 python3.11 python3; do
  if command -v "$cand" >/dev/null 2>&1 &&
     "$cand" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then
    PY="$(command -v "$cand")"; break
  fi
done
if [ -z "$PY" ]; then
  note "No Python 3.11+ found; fetching one with uv (free, no admin rights needed)."
  command -v uv >/dev/null 2>&1 || curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
  uv python install 3.12
  PY="$(uv python find 3.12)"
fi
note "$("$PY" --version)"

if [ ! -x .venv/bin/python ] || ! .venv/bin/python -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then
  rm -rf .venv
  "$PY" -m venv .venv
fi
VPY="$ROOT/.venv/bin/python"
"$VPY" -m pip install -q --upgrade pip
"$VPY" -m pip install -q -r requirements.txt
"$VPY" -m playwright install chromium >/dev/null

# ----------------------------------------------------------------------- Node
say_step "Node.js 18+"
node_ok() { command -v node >/dev/null 2>&1 && node -e 'process.exit(+process.versions.node.split(".")[0] >= 18 ? 0 : 1)'; }
if ! node_ok; then
  note "No Node 18+ found; downloading the official LTS build into $TOOLS."
  arch="$(uname -m)"; [ "$arch" = "x86_64" ] && arch="x64"
  ver="$(curl -fsSL https://nodejs.org/dist/index.json | "$VPY" -c 'import json,sys; print(next(r["version"] for r in json.load(sys.stdin) if r["lts"]))')"
  mkdir -p "$TOOLS"
  curl -fsSL "https://nodejs.org/dist/$ver/node-$ver-darwin-$arch.tar.gz" | tar -xz -C "$TOOLS"
  rm -rf "$TOOLS/node"; mv "$TOOLS/node-$ver-darwin-$arch" "$TOOLS/node"
fi
note "node $(node --version)"
(cd frontend && npm install --silent --no-audit --no-fund)

# ------------------------------------------------------------- config + certs
say_step "Config and local HTTPS certificate"
[ -f .env ] || cp .env.example .env
chmod 600 .env
if [ ! -f cert.pem ] || [ ! -f key.pem ]; then
  openssl req -x509 -newkey rsa:2048 -keyout key.pem -out cert.pem -days 825 -nodes \
    -subj '/CN=localhost' >/dev/null 2>&1
  note "Made cert.pem / key.pem."
fi

# ----------------------------------------------------- subscription login
# The ordinary `claude` login's refresh token expires, which is the
# "OAuth session expired and could not be refreshed" error. `claude
# setup-token` mints a year-long token for the same subscription instead.
say_step "Claude subscription login (no API key, no extra cost)"
env_get() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- || true; }
env_set() {
  local key="$1" val="$2" tmp
  tmp="$(mktemp)"
  grep -vE "^$key=" .env > "$tmp" || true
  printf '%s=%s\n' "$key" "$val" >> "$tmp"
  mv "$tmp" .env; chmod 600 .env
}
# `claude auth status` calls any token "logged in", so ask for one real word
# instead. It runs on the subscription with no inherited API key in reach.
token_works() {
  [ -n "$1" ] || return 1
  env -i HOME="$HOME" PATH="$PATH" USER="${USER:-}" CLAUDE_CODE_OAUTH_TOKEN="$1" \
    claude -p --model haiku "Reply with the single word OK" >/dev/null 2>&1
}

TOKEN="$(env_get JARVIS_CLAUDE_OAUTH_TOKEN)"
if [ "$RELOGIN" = 1 ] || ! token_works "$TOKEN"; then
  note "Opening your browser to approve a long-lived login for JARVIS."
  note "Click Authorize there; this window picks the token up by itself."
  cap="$(mktemp)"
  script -q "$cap" claude setup-token || true
  # Line by line: the token is printed on its own line, and joining lines
  # would glue it to the words after it ("Store this token...").
  TOKEN="$(LC_ALL=C sed -E 's/\x1b\[[0-9;?]*[A-Za-z]//g' "$cap" | tr -d '\r' |
           grep -oE 'sk-ant-oat01-[A-Za-z0-9_-]{20,}' | tail -1 || true)"
  rm -f "$cap"
  if ! token_works "$TOKEN"; then
    note "Couldn't read the token automatically. Paste the sk-ant-oat01-... line shown above:"
    read -r -s TOKEN; echo
  fi
  token_works "$TOKEN" || die "That token was not accepted. Run ./jarvis.sh --relogin to try again."
  env_set JARVIS_CLAUDE_OAUTH_TOKEN "$TOKEN"
  note "Saved to .env (readable only by you)."
else
  note "Existing token is valid."
fi

# ---------------------------------------------------------------------- start
say_step "Starting JARVIS"
pkill -f "$ROOT/server.py" 2>/dev/null || true
pkill -f "$ROOT/frontend/node_modules/.bin/vite" 2>/dev/null || true

"$VPY" "$ROOT/server.py" --host 127.0.0.1 > "$LOGS/server.log" 2>&1 &
SERVER_PID=$!
(cd frontend && exec "$ROOT/frontend/node_modules/.bin/vite" --host 127.0.0.1) > "$LOGS/frontend.log" 2>&1 &
VITE_PID=$!
trap 'echo; echo "Stopping JARVIS."; kill $SERVER_PID $VITE_PID 2>/dev/null; exit 0' INT TERM

for _ in $(seq 1 60); do
  curl -fsk https://127.0.0.1:8340/api/health >/dev/null 2>&1 &&
  curl -fs  http://127.0.0.1:5173/api/health >/dev/null 2>&1 && break
  kill -0 $SERVER_PID 2>/dev/null || { tail -30 "$LOGS/server.log"; die "The server stopped. Log above."; }
  sleep 1
done

open -a "Google Chrome" "http://localhost:5173" 2>/dev/null ||
  note "Chrome not found. Install Google Chrome; the microphone only works there."

cat <<'EOF'

    JARVIS is running.

      Talk to him   http://localhost:5173   (Chrome. Click once, allow the mic.)
      Dashboard     http://localhost:5173/dashboard
      Logs          .jarvis-logs/server.log, .jarvis-logs/frontend.log

    Try: "Good evening, Jarvis."  "Which of my sessions need me?"
         "Let's build a small to-do app."  "How much of my usage is left?"

    Press Ctrl-C here to stop him.
EOF
wait $SERVER_PID
