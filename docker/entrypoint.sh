#!/bin/sh
# The browser and the Next.js server must use the same Supabase URL: auth cookie
# names and signed storage URLs are derived from it. That URL is 127.0.0.1:54321,
# which inside this container is the container itself, so forward it to the
# Supabase gateway over the shared Docker network.
set -e

socat TCP-LISTEN:54321,bind=127.0.0.1,fork,reuseaddr "TCP:${SUPABASE_GATEWAY}" &

exec "$@"
