# Local development in containers

Runs the web app and a full local database. Nothing here connects to a hosted Supabase project.

- **Web app:** `compose.yml`, Node 22, with hot reload.
- **Database:** the Supabase CLI's own Docker stack, configured by `supabase/config.toml` and built from `supabase/migrations`.

## Requirements

- Docker with Compose 2.24 or later and **at least 4 GB of memory** (Docker Desktop > Settings > Resources). With 2 GB the web app can be killed while compiling.
- Node 22, to install the Supabase CLI.
- Ports 3000 and 54320-54322 free.

## Start

```bash
npm ci --legacy-peer-deps   # first time only
docker/dev.sh up
```

The first start downloads images, applies every migration, and loads the seed data.

| Address | What |
|---|---|
| http://localhost:3000 | Landing page |
| http://littlecafe.localhost:3000 | Little Cafe tenant |
| http://bigcafe.localhost:3000 | Big Cafe tenant |
| http://littlecafe.localhost:3000/admin/login | Admin sign-in |

If your browser does not resolve `*.localhost`, add the names to `/etc/hosts`.

## Accounts

The password for every account is `TestPassword123!`. They skip MFA and exist only in the local database.

| Email | Tenant | Role |
|---|---|---|
| `test-owner@cafe-pulse.test` | Little Cafe | owner |
| `test-admin@cafe-pulse.test` | Little Cafe | admin |
| `test-staff@cafe-pulse.test` | Little Cafe | staff |
| `bigcafe-admin@cafe-pulse.test` | Big Cafe | admin |

## Commands

| Command | What it does |
|---|---|
| `docker/dev.sh up` | Start everything |
| `docker/dev.sh down` | Stop everything and keep the data |
| `docker/dev.sh reset` | **Delete local data**, then re-run migrations and seed |
| `docker/dev.sh logs` | Follow the web app logs |
| `docker/dev.sh status` | Show what is running |
| `docker/dev.sh test` | Run the integration tests against the local database |
| `docker/dev.sh sh` | Open a shell in the web container |

For database logs, run `docker logs -f supabase_db_website`.

## Square, OpenAI and email

These are optional. Copy `docker/env.example` to `docker/.env` and fill in what you need. Use Square **sandbox** credentials only. Your `.env.local` is not used in the container.

## Good to know

- Changes under `src/`, `public/`, `scripts/` and `tests/` apply immediately. After changing dependencies or root config files, run `docker/dev.sh up` again to rebuild.
- Supabase Studio and the email inbox are off to save memory. To run every Supabase service: `docker/dev.sh down`, then `SUPABASE_EXCLUDE="" docker/dev.sh up`.
- Seed data is in `supabase/seed.sql`. It refuses to run on a hosted project.
- The `invoice-pipeline` edge function does not run here yet (MOK-236).
- If the web container exits with "Couldn't find any `pages` or `app` directory", Docker cannot see this folder. Add it in Docker Desktop > Settings > Resources > File sharing.
