#!/bin/sh
# The browser and the Next.js server must use the same Supabase URL: auth cookie
# names and signed storage URLs are derived from it. That URL is 127.0.0.1:54321,
# which inside this container is the container itself, so forward it to the host,
# where the Supabase CLI publishes the API.
set -e

SUPABASE_PORT="${SUPABASE_PORT:-54321}"
socat "TCP-LISTEN:${SUPABASE_PORT},bind=127.0.0.1,fork,reuseaddr" \
  "TCP:host.docker.internal:${SUPABASE_PORT}" &

exec "$@"
