# Local development in containers

Runs the web app and a full local database. Nothing here connects to a hosted Supabase project.

- **Web app:** `compose.yml`, Node 22, with hot reload.
- **Database:** the Supabase CLI's own Docker stack, configured by `supabase/config.toml` and built from `supabase/migrations`.

## Requirements

- Docker with Compose 2.24 or later, and **at least 4 GB of memory for Docker** (8 GB recommended). See [Docker memory](#docker-memory).
- Node 22, to run the Supabase CLI. The script downloads the version pinned in `package-lock.json`.
- Ports 3000 and 54320-54322 free.

## Docker memory

With 2 GB, which is Colima's default, the web app can be killed while compiling. `docker/dev.sh up` warns if Docker has less than 4 GB.

- **Colima:** set `cpu: 4` and `memory: 8` in `~/.colima/default/colima.yaml`, then restart it with `brew services restart colima`, or `colima stop && colima start` if it does not run as a Homebrew service. Check with `colima list`.
- **Docker Desktop:** Settings > Resources.

## Start

```bash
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
- Use `docker/dev.sh` rather than `npx supabase start`. Another CLI version can fail with "collation version mismatch". If the database will not start, run `docker/dev.sh reset`.
- Right after a start, the first sign-in may return you to the login page, because the dev server reloads the browser while compiling. Sign in again.
- If a page fails with "Cannot read properties of undefined (reading 'call')", the browser has an outdated script cached. In Chrome, open DevTools, then right-click the reload button and choose **Empty Cache and Hard Reload**.
- Seed data is in `supabase/seed.sql`. It refuses to run on a hosted project.
- The `invoice-pipeline` edge function does not run here yet (MOK-236).
- If the web container exits with "Couldn't find any `pages` or `app` directory", Docker cannot see this folder. Colima shares only your home folder by default, so keep the repo there or add the folder under `mounts` in `colima.yaml`. In Docker Desktop, add it in Settings > Resources > File sharing.
