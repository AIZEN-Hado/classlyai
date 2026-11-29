#!/usr/bin/env bash
# Publishes this checkout through Tailscale Funnel: scripts/public.sh start | stop | status
# Needs tailscale and tailscaled (TAILSCALE_BIN_DIR if they are not on PATH). tailscaled runs in userspace mode, so no root.
# The public copy uses its own empty database, never the one with demo accounts: put its DATABASE_URL and DATABASE_URL_DIRECT in server/.env.public (git-ignored).
# First time only: scripts/public.sh migrate, scripts/public.sh login, open the link it prints, then enable Funnel when `start` says so.
set -euo pipefail
cd "$(dirname "$0")/.."
STATE="${CLASSLYAI_TAILSCALE_DIR:-$HOME/.local/state/classlyai-tailscale}"
PORT="${CLASSLYAI_PORT:-5001}"
ENVFILE="${CLASSLYAI_ENV_FILE:-server/.env.public}"
[ -f "$ENVFILE" ] || { echo "Missing $ENVFILE. Create an empty Neon database and put its DATABASE_URL and DATABASE_URL_DIRECT there." >&2; exit 1; }
BIN="${TAILSCALE_BIN_DIR:+$TAILSCALE_BIN_DIR/}"
ts() { "${BIN}tailscale" --socket="$STATE/tailscaled.sock" "$@"; }
mkdir -p "$STATE"

daemon() {
  [ -S "$STATE/tailscaled.sock" ] && ts version >/dev/null 2>&1 && return
  nohup "${BIN}tailscaled" --tun=userspace-networking --socket="$STATE/tailscaled.sock" --statedir="$STATE" >"$STATE/tailscaled.log" 2>&1 &
  echo $! >"$STATE/tailscaled.pid"; sleep 3
}
# The public name, such as classlyai.tail1234.ts.net, once this machine is signed in.
host() { ts status --json | node -e "const s=JSON.parse(require('fs').readFileSync(0,'utf8'));if(s.BackendState!=='Running')process.exit(1);console.log(s.Self.DNSName.replace(/\.$/,''))"; }

case "${1:-}" in
  migrate) node --env-file="$ENVFILE" server/db/migrate.js ;;
  login) daemon; ts up --hostname=classlyai ;;
  start)
    daemon
    NAME=$(host) || { echo "Not signed in. Run: scripts/public.sh login" >&2; exit 1; }
    ts funnel --bg "$PORT" || { echo "Funnel is not enabled for this tailnet. Open the link above, enable it, then run start again." >&2; exit 1; }
    npm run build --prefix client >/dev/null
    : >"$STATE/app.log"
    NODE_ENV=production CLASSLYAI_ORIGIN="https://$NAME" CLASSLYAI_HOST=127.0.0.1 CLASSLYAI_TRUST_PROXY=1 CLASSLYAI_RUN_WORKER=1 \
      CLASSLYAI_DRAFTING="${CLASSLYAI_DRAFTING:-off}" nohup node --env-file="$ENVFILE" server/classlyai/index.js >"$STATE/app.log" 2>&1 &
    echo $! >"$STATE/app.pid"
    for _ in $(seq 30); do curl -fs "http://127.0.0.1:$PORT/api/health" >/dev/null && break; sleep 1; done
    curl -fs "http://127.0.0.1:$PORT/api/health" >/dev/null || { echo "The app did not start. See $STATE/app.log" >&2; exit 1; }
    echo "Live at https://$NAME (drafting: ${CLASSLYAI_DRAFTING:-off}). Logs: $STATE/app.log" ;;
  stop)
    [ -f "$STATE/app.pid" ] && kill "$(cat "$STATE/app.pid")" 2>/dev/null || true
    ts funnel reset 2>/dev/null || true
    echo "Stopped. The address is no longer public. tailscaled keeps running; its pid is in $STATE/tailscaled.pid." ;;
  status) ts status 2>&1 | head -5; ts funnel status 2>&1 | head -5 ;;
  *) echo "Usage: scripts/public.sh migrate | login | start | stop | status" >&2; exit 2 ;;
esac
