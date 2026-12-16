#!/usr/bin/env bash
# Local development environment: Supabase (via its CLI) + web app (via compose).
set -euo pipefail

cd "$(dirname "$0")/.."

# Services the app does not use. Set SUPABASE_EXCLUDE="" to run everything.
SUPABASE_EXCLUDE="${SUPABASE_EXCLUDE-studio,postgres-meta,logflare,vector,imgproxy,edge-runtime,mailpit}"

usage() {
  cat <<'USAGE'
Usage: docker/dev.sh <command>

  up             Start the database and web app (builds the image if needed)
  down           Stop both; database data is kept
  reset          Delete local data and rebuild it from migrations and seed data
  logs           Follow the web app logs
  status         Show what is running
  test [args]    Run the integration tests against the local database
  sh             Open a shell in the web container
USAGE
}

# Always the CLI version in package-lock.json, however node_modules was installed.
# Other versions ship other Postgres builds, which may not open an existing database.
SUPABASE_VERSION="$(node -p "require('./package-lock.json').packages['node_modules/supabase'].version")"
supabase() { npx --yes "supabase@$SUPABASE_VERSION" "$@"; }

# The CLI names its containers and network after this.
SUPABASE_PROJECT="$(sed -n 's/^project_id = "\(.*\)"$/\1/p' supabase/config.toml)"
export SUPABASE_PROJECT

# Next.js compiles a page on first visit, and the first dashboard compile reloads
# the browser, which can cancel the redirect after the first sign-in.
warm_up() {
  for page in /admin/login /admin/dashboard; do
    curl --silent --output /dev/null --max-time 60 "http://littlecafe.localhost:3000$page" || true
  done
}

start_supabase() {
  if [ -n "$SUPABASE_EXCLUDE" ]; then
    supabase start --exclude "$SUPABASE_EXCLUDE" >/dev/null
  else
    supabase start >/dev/null
  fi
}

# Read the local stack's URL and keys so none are stored in the repo.
load_supabase_env() {
  local out
  if ! out="$(supabase status -o env 2>/dev/null)"; then
    echo "The local database is not running. Start it with: docker/dev.sh up" >&2
    exit 1
  fi
  value() { printf '%s\n' "$out" | sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}$/\1/p"; }
  SUPABASE_API_URL="$(value API_URL)"
  SUPABASE_PUBLISHABLE_KEY="$(value ANON_KEY)"
  SUPABASE_SERVICE_KEY="$(value SERVICE_ROLE_KEY)"
  export SUPABASE_API_URL SUPABASE_PUBLISHABLE_KEY SUPABASE_SERVICE_KEY
}

compose() { docker compose -f docker/compose.yml "$@"; }

# For commands that do not need real keys (stop, logs, ps).
compose_no_keys() {
  SUPABASE_API_URL=unused SUPABASE_PUBLISHABLE_KEY=unused SUPABASE_SERVICE_KEY=unused compose "$@"
}

warn_low_memory() {
  local bytes
  bytes="$(docker info --format '{{.MemTotal}}')"
  if [ "$bytes" -lt 4000000000 ]; then
    echo "Warning: Docker has $((bytes / 1024 / 1024)) MB of memory. With less than 4 GB the web app" >&2
    echo "may be killed while compiling pages. See \"Docker memory\" in docker/README.md." >&2
  fi
}

cmd="${1:-}"
[ $# -gt 0 ] && shift

case "$cmd" in
  up)
    warn_low_memory
    start_supabase
    load_supabase_env
    compose up --build --detach --wait
    warm_up
    echo
    echo "Web app:  http://localhost:3000  (tenants: http://littlecafe.localhost:3000, http://bigcafe.localhost:3000)"
    echo "Supabase: $SUPABASE_API_URL"
    echo "Sign-in accounts are listed in docker/README.md."
    ;;
  down)
    compose_no_keys down
    supabase stop
    ;;
  reset)
    # Recreates the database volume, so this also fixes a database that will not start.
    # The web container uses Supabase's network, so it has to be down meanwhile.
    was_running="$(compose_no_keys ps --quiet web)"
    compose_no_keys down
    supabase stop --no-backup
    start_supabase
    if [ -n "$was_running" ]; then
      load_supabase_env
      compose up --detach --wait
      warm_up
    fi
    ;;
  logs) compose_no_keys logs --follow web ;;
  status)
    compose_no_keys ps
    docker ps --filter "name=supabase_" --format 'table {{.Names}}\t{{.Status}}'
    ;;
  test)
    # In a container, so a hosted project in .env.local can never be used.
    load_supabase_env
    compose run --rm --build web npm run test:integration -- "$@"
    ;;
  sh) compose_no_keys exec web bash ;;
  *) usage; [ -z "$cmd" ] || [ "$cmd" = help ] || exit 1 ;;
esac
