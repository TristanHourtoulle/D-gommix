#!/usr/bin/env bash
# Paradev run: starts the Next.js app and the ws-server on this workspace's own
# ports. Running it again restarts them.
set -euo pipefail

# shellcheck source=lib/common.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
cd "$WORKSPACE_DIR"

[ -d node_modules ] || die "Dependencies are missing: run ./.paradev/setup.sh first"

stop_previous_run
ensure_env_file
# Re-validates the reservation: if something else took the ports since setup,
# a new pair is reserved and the env file follows.
configure_ports

if is_db_managed; then
  ensure_postgres
  ensure_workspace_database
  migrate_database || warn "Database migrations failed: the dev servers start on the current schema"
fi

env_export_file "$ENV_FILE"

CHILD_PIDS=""
stop_children() {
  local pid
  trap - EXIT INT TERM HUP
  for pid in $CHILD_PIDS; do
    kill_tree "$pid" TERM
  done
  wait 2>/dev/null || true
  rm -f "$PID_FILE"
}
trap stop_children EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

mkdir -p "$STATE_DIR"
echo $$ >"$PID_FILE"

log "web        http://localhost:$WEB_PORT"
log "ws-server  http://localhost:$WS_PORT"

PORT="$WS_PORT" pnpm --filter @degommix/ws-server dev &
CHILD_PIDS="$CHILD_PIDS $!"
PORT="$WEB_PORT" pnpm --filter @degommix/web dev &
CHILD_PIDS="$CHILD_PIDS $!"

# Both servers live and die together: when one exits, stop the other.
while :; do
  for pid in $CHILD_PIDS; do
    if ! kill -0 "$pid" 2>/dev/null; then
      warn "A dev server exited: stopping the other one"
      exit 1
    fi
  done
  sleep 1
done
