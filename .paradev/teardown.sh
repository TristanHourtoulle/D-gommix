#!/usr/bin/env bash
# Paradev teardown: undoes what setup.sh and run.sh created outside the
# worktree. Runs when a workspace is archived or deleted. Every step is
# best-effort so a failure never blocks the deletion.
set -uo pipefail

# shellcheck source=lib/common.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
cd "$WORKSPACE_DIR"

stop_previous_run

drop_workspace_database() {
  local name remaining container
  is_db_managed || return 0
  name="$(env_get "$STATE_FILE" DB_NAME)"
  # Only ever drop a database these scripts created.
  case "$name" in "$DB_PREFIX"?*) ;; *) return 0 ;; esac
  command -v docker >/dev/null 2>&1 || return 0
  container="$(pg_container)"
  if [ -z "$container" ]; then
    warn "Postgres is not running: database $name was left in place"
    return 0
  fi
  if pg_query "DROP DATABASE IF EXISTS \"$name\" WITH (FORCE)" >/dev/null; then
    log "Dropped database $name"
  else
    warn "Could not drop database $name"
    return 0
  fi

  # Stop the container only if setup started it and no workspace uses it anymore.
  [ "$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$container" 2>/dev/null)" = "$PG_COMPOSE_PROJECT" ] || return 0
  remaining="$(pg_query "SELECT count(*) FROM pg_database WHERE datname LIKE '${DB_PREFIX//_/\\_}%'")" || return 0
  if [ "$remaining" = "0" ]; then
    log "No workspace database left: stopping the shared Postgres container"
    docker stop "$container" >/dev/null || warn "Could not stop the Postgres container"
  fi
}

drop_workspace_database

if node "$LIB_DIR/ports.mjs" release "$WORKSPACE_DIR"; then
  log "Released the port reservation"
else
  warn "Could not release the port reservation"
fi

exit 0
