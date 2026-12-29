#!/usr/bin/env bash
# Paradev setup: makes a fresh workspace runnable. Runs when a workspace is
# created or restored, and is safe to run again by hand at any time.
set -euo pipefail

# shellcheck source=lib/common.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
cd "$WORKSPACE_DIR"

log "Setting up workspace ${SUPERSET_WORKSPACE_NAME:-$(basename "$WORKSPACE_DIR")}"

copy_untracked_env_files

log "Installing dependencies"
pnpm install --frozen-lockfile --prefer-offline

ensure_env_file
configure_ports

if is_db_managed; then
  ensure_postgres
  ensure_workspace_database
  log "Applying database migrations"
  migrate_database
else
  log "Keeping the DATABASE_URL of the env file copied from the main checkout (no database created)"
fi

log "Workspace ready"
log "  web        http://localhost:$WEB_PORT"
log "  ws-server  http://localhost:$WS_PORT"
if is_db_managed; then
  log "  database   $(workspace_db_name) on localhost:$PG_HOST_PORT"
fi
log "Start the dev servers with the Run button, or ./.paradev/run.sh"
