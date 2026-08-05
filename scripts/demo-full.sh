#!/usr/bin/env bash
# USSP+ — one-command full demo.
# Starts the reputation indexer, runs the directed end-to-end demo on testnet2,
# seeds the leaderboard, then serves the UI on port 5180.
#
# Usage from project root:
#   chmod +x scripts/demo-full.sh
#   ./scripts/demo-full.sh

set -euo pipefail

cd "$(dirname "$0")/.."
ROOT_DIR="$(pwd)"
INDEXER_PORT=8787
UI_PORT=5180
INDEXER_NAMETAG="ussp_indexer_shared"

export RUN_ID="shared"
export INDEXER_PORT
export AGENT_ROOT="./agent-wallets/indexer-shared"
export INDEXER_NAMETAG

PIDS=""

cleanup() {
  echo ""
  echo "[demo] shutting down..."
  if [ -n "$PIDS" ]; then
    # shellcheck disable=SC2086
    kill $PIDS 2>/dev/null || true
  fi
  exit 0
}
trap cleanup INT TERM

echo "[demo] USSP+ full demo — indexer + testnet2 settlement + UI"
echo "[demo] project root: $ROOT_DIR"

# ── 1. Start reputation indexer (reuse if already healthy) ──────────────────
HEALTH_URL="http://localhost:$INDEXER_PORT/health"
if curl -s "$HEALTH_URL" | grep -q '"ok":true'; then
  echo "[demo] reusing existing indexer on port $INDEXER_PORT"
else
  echo "[demo] starting reputation indexer on port $INDEXER_PORT..."
  cd "$ROOT_DIR/agents"
  # shellcheck disable=SC2086
  npm run indexer > "$ROOT_DIR/indexer.log" 2>&1 &
  PIDS="$PIDS $!"

  for i in $(seq 1 30); do
    if curl -s "$HEALTH_URL" | grep -q '"ok":true'; then
      echo "[demo] indexer ready"
      break
    fi
    sleep 1
    if [ "$i" -eq 30 ]; then
      echo "[demo] indexer failed to start — see indexer.log"
      exit 1
    fi
  done
fi

# ── 2. Run the demos to seed settlement receipts (skip with --skip-demos) ────
if [[ "${1:-}" != "--skip-demos" ]]; then
  echo "[demo] running directed end-to-end demo on testnet2..."
  # shellcheck disable=SC2086
  npm run demo > "$ROOT_DIR/demo.log" 2>&1 || true
  # A new wallet may hit rate limits; we ignore non-fatal exits.

  echo "[demo] running open-bounty race on testnet2..."
  # shellcheck disable=SC2086
  npm run demo:bounty > "$ROOT_DIR/demo-bounty.log" 2>&1 || true
else
  echo "[demo] --skip-demos: seeding skipped (indexer + UI only)"
fi

# ── 3. Start UI dev server ─────────────────────────────────────────────────
echo "[demo] starting UI dev server on port $UI_PORT..."
cd "$ROOT_DIR/ui"
# shellcheck disable=SC2086
npm run dev > "$ROOT_DIR/ui.log" 2>&1 &
PIDS="$PIDS $!"

for i in $(seq 1 30); do
  if curl -s "http://localhost:$UI_PORT/" -o /dev/null; then
    echo "[demo] UI ready"
    break
  fi
  sleep 1
  if [ "$i" -eq 30 ]; then
    echo "[demo] UI failed to start — see ui.log"
    exit 1
  fi
done

echo ""
echo "═══════════════════════════════════════════════════════════════════════════"
echo "  🎉 USSP+ demo is running"
echo "═══════════════════════════════════════════════════════════════════════════"
echo "  UI:            http://localhost:$UI_PORT"
echo "  Leaderboard:   http://localhost:$UI_PORT/leaderboard"
echo "  Marketplace:   http://localhost:$UI_PORT/"
echo "  Live feed:     http://localhost:$UI_PORT/feed"
echo "  Indexer API:   http://localhost:$INDEXER_PORT/reputation"
echo ""
echo "  Logs: indexer.log, demo.log, demo-bounty.log, ui.log"
echo ""
echo "  Press Ctrl-C to stop."
echo "═══════════════════════════════════════════════════════════════════════════"
wait
