#!/usr/bin/env bash
# Shared helpers for the Paradev lifecycle scripts (setup.sh, run.sh, teardown.sh).
# Sourced, never executed. Must stay compatible with macOS's stock bash 3.2.

WORKSPACE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
LIB_DIR="$WORKSPACE_DIR/.paradev/lib"
STATE_DIR="$WORKSPACE_DIR/.paradev/local"
STATE_FILE="$STATE_DIR/state.env"
PID_FILE="$STATE_DIR/run.pid"
PORT_LABELS_FILE="$WORKSPACE_DIR/.paradev/ports.json"

# The one env file of a workspace. Next.js loads it by itself; run.sh exports it
# to the ws-server, which reads nothing but its process environment.
ENV_FILE="$WORKSPACE_DIR/apps/web/.env.local"
ENV_TEMPLATE="$WORKSPACE_DIR/.env.example"

# Local Postgres: the container of docker-compose.test.yml, shared by every
# workspace. Each workspace gets its own database inside it.
PG_HOST_PORT=54329
PG_USER=degommix
PG_PASSWORD=degommix
PG_COMPOSE_FILE="$WORKSPACE_DIR/docker-compose.test.yml"
# Distinct from the project name a plain `docker compose up` derives from the
# folder, so teardown can tell a container started by setup from one you started.
PG_COMPOSE_PROJECT=degommix-paradev
DB_PREFIX=degommix_ws_

log() { printf '\033[1;34m[paradev]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[paradev]\033[0m %s\n' "$*" >&2; }
die() {
  printf '\033[1;31m[paradev]\033[0m %s\n' "$*" >&2
  exit 1
}

# --- paths -------------------------------------------------------------------

# Main checkout of the repository (where untracked files such as .env live).
resolve_root_dir() {
  local root="${SUPERSET_ROOT_PATH:-${PARADEV_ROOT_PATH:-}}"
  if [ -z "$root" ]; then
    root="$(git -C "$WORKSPACE_DIR" worktree list --porcelain | sed -n '1s/^worktree //p')"
  fi
  if [ -n "$root" ] && [ -d "$root" ]; then
    (cd "$root" && pwd -P)
  fi
}

# --- env files ---------------------------------------------------------------

# env_get <file> <key>: prints the value of KEY (last assignment wins, quotes stripped).
env_get() {
  [ -f "$1" ] || return 0
  sed -n -E "s/^[[:space:]]*(export[[:space:]]+)?$2=(.*)$/\2/p" "$1" |
    tail -n 1 |
    sed -E "s/^\"(.*)\"$/\1/; s/^'(.*)'$/\1/"
}

# env_set <file> <key> <value>: replaces KEY in place, or appends it.
env_set() {
  local file="$1" key="$2" value="$3" tmp
  mkdir -p "$(dirname "$file")"
  tmp="$(mktemp)"
  if [ -f "$file" ] && grep -q -E "^[[:space:]]*(export[[:space:]]+)?$key=" "$file"; then
    ENV_KEY="$key" ENV_VALUE="$value" awk '
      $0 ~ "^[[:space:]]*(export[[:space:]]+)?" ENVIRON["ENV_KEY"] "=" {
        if (!replaced) { print ENVIRON["ENV_KEY"] "=" ENVIRON["ENV_VALUE"]; replaced = 1 }
        next
      }
      { print }
    ' "$file" >"$tmp"
  else
    if [ -s "$file" ]; then
      cat "$file" >"$tmp"
      [ -z "$(tail -c 1 "$file")" ] || printf '\n' >>"$tmp"
    fi
    printf '%s=%s\n' "$key" "$value" >>"$tmp"
  fi
  mv "$tmp" "$file"
}

# env_export_file <file>: exports every KEY=VALUE line without evaluating it as shell.
env_export_file() {
  local line key value
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line#"${line%%[![:space:]]*}"}"
    case "$line" in '' | '#'*) continue ;; esac
    line="${line#export }"
    key="${line%%=*}"
    [ "$key" != "$line" ] || continue
    case "$key" in '' | *[!A-Za-z0-9_]*) continue ;; esac
    value="${line#*=}"
    case "$value" in
      \"*\") value="${value#\"}" && value="${value%\"}" ;;
      \'*\') value="${value#\'}" && value="${value%\'}" ;;
    esac
    export "$key=$value"
  done <"$1"
}

# Copies gitignored .env* files from the main checkout, keeping their relative
# path and never overwriting a file the workspace already has.
copy_untracked_env_files() {
  local root rel
  root="$(resolve_root_dir)"
  if [ -z "$root" ] || [ "$root" = "$WORKSPACE_DIR" ]; then
    return 0
  fi
  (cd "$root" && find . -maxdepth 3 -name node_modules -prune -o \
    -type f -name '.env*' ! -name '.env.example' -print) |
    while IFS= read -r rel; do
      rel="${rel#./}"
      if git -C "$root" ls-files --error-unmatch -- "$rel" >/dev/null 2>&1; then
        continue
      fi
      [ ! -e "$WORKSPACE_DIR/$rel" ] || continue
      mkdir -p "$(dirname "$WORKSPACE_DIR/$rel")"
      cp -p "$root/$rel" "$WORKSPACE_DIR/$rel"
      log "Copied $rel from the main checkout"
    done
}

# Makes sure the workspace env file exists. A file copied from the main checkout
# keeps its own DATABASE_URL and secret; one generated from .env.example gets a
# database managed by these scripts (DB_MANAGED=1).
ensure_env_file() {
  mkdir -p "$STATE_DIR"
  if [ -f "$ENV_FILE" ]; then
    [ -n "$(env_get "$STATE_FILE" DB_MANAGED)" ] || env_set "$STATE_FILE" DB_MANAGED 0
    return 0
  fi
  [ -f "$ENV_TEMPLATE" ] || die "Missing $ENV_TEMPLATE: cannot generate ${ENV_FILE#"$WORKSPACE_DIR"/}"
  mkdir -p "$(dirname "$ENV_FILE")"
  cp "$ENV_TEMPLATE" "$ENV_FILE"
  env_set "$ENV_FILE" BETTER_AUTH_SECRET \
    "$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")"
  env_set "$STATE_FILE" DB_MANAGED 1
  log "Generated ${ENV_FILE#"$WORKSPACE_DIR"/} from .env.example"
}

# --- ports -------------------------------------------------------------------

# Reserves (or re-validates) this workspace's ports and points the env file at
# them. Sets WEB_PORT and WS_PORT.
configure_ports() {
  local base
  base="$(node "$LIB_DIR/ports.mjs" allocate "$WORKSPACE_DIR")" || die "Could not reserve ports"
  WEB_PORT="$base"
  WS_PORT="$((base + 1))"

  env_set "$STATE_FILE" WEB_PORT "$WEB_PORT"
  env_set "$STATE_FILE" WS_PORT "$WS_PORT"

  env_set "$ENV_FILE" BETTER_AUTH_URL "http://localhost:$WEB_PORT"
  env_set "$ENV_FILE" WEB_ORIGIN "http://localhost:$WEB_PORT"
  env_set "$ENV_FILE" NEXT_PUBLIC_WS_URL "http://localhost:$WS_PORT"
  env_set "$ENV_FILE" PORT "$WS_PORT"

  cat >"$PORT_LABELS_FILE" <<JSON
{
  "ports": [
    { "port": $WEB_PORT, "label": "Web (Next.js)" },
    { "port": $WS_PORT, "label": "WS server (Socket.IO)" },
    { "port": $PG_HOST_PORT, "label": "Postgres (Docker, shared)" }
  ]
}
JSON
}

# --- database ----------------------------------------------------------------

is_db_managed() { [ "$(env_get "$STATE_FILE" DB_MANAGED)" = "1" ]; }

# Database name of this workspace: stored once so it survives a folder rename.
workspace_db_name() {
  local name slug
  name="$(env_get "$STATE_FILE" DB_NAME)"
  if [ -z "$name" ]; then
    slug="$(basename "$WORKSPACE_DIR" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/_/g; s/^_+//; s/_+$//' | cut -c 1-48)"
    name="$DB_PREFIX${slug:-workspace}"
    env_set "$STATE_FILE" DB_NAME "$name"
  fi
  printf '%s' "$name"
}

pg_container() { docker ps -q --filter "publish=$PG_HOST_PORT" 2>/dev/null | head -n 1; }

pg_query() {
  docker exec -i "$(pg_container)" psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 -tA -c "$1"
}

# Starts the shared Postgres container when nothing serves its port yet, then
# waits until it accepts TCP connections (the image restarts once after initdb).
ensure_postgres() {
  local attempt
  command -v docker >/dev/null 2>&1 || die "Docker is required for the local Postgres (see README)"
  docker info >/dev/null 2>&1 || die "Docker is not running: start it, then run ./.paradev/setup.sh again"
  if [ -z "$(pg_container)" ]; then
    log "Starting the shared Postgres container on port $PG_HOST_PORT"
    docker compose -p "$PG_COMPOSE_PROJECT" -f "$PG_COMPOSE_FILE" up -d ||
      die "Could not start Postgres (is port $PG_HOST_PORT taken by something else?)"
  fi
  for attempt in $(seq 1 60); do
    if docker exec "$(pg_container)" pg_isready -q -h 127.0.0.1 -U "$PG_USER" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  die "Postgres on port $PG_HOST_PORT did not become ready within 60s"
}

# Creates this workspace's database if needed and points DATABASE_URL at it.
ensure_workspace_database() {
  local name
  name="$(workspace_db_name)"
  if [ "$(pg_query "SELECT 1 FROM pg_database WHERE datname = '$name'")" != "1" ]; then
    pg_query "CREATE DATABASE \"$name\"" >/dev/null
    log "Created database $name"
  fi
  env_set "$ENV_FILE" DATABASE_URL "postgres://$PG_USER:$PG_PASSWORD@localhost:$PG_HOST_PORT/$name"
}

migrate_database() {
  (
    env_export_file "$ENV_FILE"
    cd "$WORKSPACE_DIR" && pnpm --filter @degommix/db db:migrate
  )
}

# --- processes ---------------------------------------------------------------

# kill_tree <pid> [signal]: signals a process and all of its descendants.
kill_tree() {
  local pid="$1" signal="${2:-TERM}" child
  for child in $(pgrep -P "$pid" 2>/dev/null); do
    kill_tree "$child" "$signal"
  done
  kill "-$signal" "$pid" 2>/dev/null || true
}

# Stops the dev servers a previous run.sh of this workspace left running.
stop_previous_run() {
  local pid attempt
  [ -f "$PID_FILE" ] || return 0
  pid="$(cat "$PID_FILE")"
  rm -f "$PID_FILE"
  case "$pid" in '' | *[!0-9]*) return 0 ;; esac
  # Guard against a recycled pid: only touch a process that is really run.sh.
  case "$(ps -o command= -p "$pid" 2>/dev/null)" in
    *.paradev/run.sh*) ;;
    *) return 0 ;;
  esac
  log "Stopping the dev servers already running for this workspace (pid $pid)"
  kill_tree "$pid" TERM
  for attempt in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.5
  done
  kill_tree "$pid" KILL
}
