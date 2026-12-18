#!/bin/bash
# deploy-local.sh — sync the repo's plugin into the live install locations and restart.
# Fast path (default): rsync src/web/bin + shell files into the plugin cache and the
# unpacked desktop app, restart, verify health. Full rebuilds (npm run dist) are a
# separate, deliberate operation — this script is the everyday deploy.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
PLUGIN_SRC="$REPO/plugins/codex-token-meter"
VERSION="$(node -p "JSON.parse(require('fs').readFileSync('$PLUGIN_SRC/.codex-plugin/plugin.json','utf8')).version")"
CACHE="$HOME/.codex/plugins/cache/codex-token-meter/codex-token-meter/$VERSION"
APP="$HOME/.local/opt/Agent Token Meter"
METER="$APP/resources/meter"
SHELL_DIR="$APP/resources/app"

step() { printf '\033[36m==>\033[0m %s\n' "$*"; }

if [ "${1:-}" != "--skip-tests" ]; then
  step "tests"
  (cd "$REPO" && npm test --silent 2>&1 | grep -E '^ℹ (pass|fail)' || true)
  (cd "$REPO" && npm test --silent 2>&1 | grep -q '^ℹ fail 0') || { echo "tests failing — aborting"; exit 1; }
fi

step "sync plugin cache ($CACHE)"
mkdir -p "$CACHE"
rsync -a --delete "$PLUGIN_SRC/src" "$PLUGIN_SRC/web" "$PLUGIN_SRC/bin" "$CACHE/"
rsync -a "$PLUGIN_SRC/hooks.json" "$CACHE/" 2>/dev/null || true
rsync -a "$PLUGIN_SRC/.codex-plugin" "$CACHE/" 2>/dev/null || true

step "sync desktop meter ($METER)"
mkdir -p "$METER"
rsync -a --delete "$PLUGIN_SRC/src" "$PLUGIN_SRC/web" "$PLUGIN_SRC/bin" "$METER/"

if [ -d "$SHELL_DIR" ]; then
  step "sync desktop shell and preload bridges (desktop/ -> resources/app)"
  rsync -a "$REPO/desktop/" "$SHELL_DIR/" --include='*.mjs' --include='*.cjs' --include='*.html' --include='*.json' --exclude='*'
fi

# asar present means Electron loads the stale packaged shell instead of resources/app
if [ -f "$APP/resources/app.asar" ]; then
  step "archiving stale app.asar"
  mv -f "$APP/resources/app.asar" "$APP/resources/app.asar.bak"
fi

step "restart app"
for p in $(pgrep -f 'agent-token-meter-desktop' || true); do
  [ "$p" != "$$" ] && kill "$p" 2>/dev/null || true
done
sleep 2
env -u ELECTRON_RUN_AS_NODE setsid "$APP/agent-token-meter-desktop" >>/tmp/atm-app.log 2>&1 </dev/null &

step "health check"
ok=0
for i in $(seq 1 15); do
  sleep 1
  if curl -sf --max-time 2 http://127.0.0.1:4399/api/health | grep -q '"ok":true'; then ok=1; break; fi
done
if [ "$ok" = 1 ]; then
  sessions=$(curl -sf --max-time 3 'http://127.0.0.1:4399/api/state?limit=1' | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{console.log((JSON.parse(d).sessions||[]).length)}catch{console.log('?')}})" 2>/dev/null || echo '?')
  printf '\033[32m✓ deployed v%s — dashboard healthy, %s sessions visible\033[0m\n' "$VERSION" "$sessions"
else
  echo "✗ health check failed — see /tmp/atm-app.log" >&2
  exit 1
fi
