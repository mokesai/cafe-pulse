-- MOK-106: process Square webhooks in the background.
--
-- The webhook routes verify the request, save the event here and answer
-- Square straight away. A worker route (/api/internal/square-webhooks/process)
-- does the slow sync. It is started right after the response, and a pg_cron
-- job calls it every minute while jobs are due, which covers retries and jobs
-- whose worker died.
--
-- A job that keeps failing ends as status 'dead': that row is the dead-letter
-- record, with the payload and the last error kept.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.square_webhook_jobs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  event_id        text NOT NULL,
  event_type      text NOT NULL,
  payload         jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'processing', 'done', 'dead')),
  attempts        integer NOT NULL DEFAULT 0,
  max_attempts    integer NOT NULL DEFAULT 6,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_at       timestamptz,
  last_error      text,
  result          jsonb,
  received_at     timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT square_webhook_jobs_tenant_event_key UNIQUE (tenant_id, event_id)
);

CREATE INDEX IF NOT EXISTS square_webhook_jobs_open_idx
  ON public.square_webhook_jobs (tenant_id, received_at)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS square_webhook_jobs_dead_idx
  ON public.square_webhook_jobs (tenant_id, updated_at DESC)
  WHERE status = 'dead';

COMMENT ON TABLE public.square_webhook_jobs IS
  'MOK-106: Square webhook events waiting for, or finished with, background processing. status=dead is the dead-letter record.';

-- Service role only: the webhook routes and the worker write with it, and
-- nothing reads this table from the browser.
ALTER TABLE public.square_webhook_jobs ENABLE ROW LEVEL SECURITY;

-- Square event IDs are only promised unique per merchant, so duplicates are
-- detected per tenant.
ALTER TABLE public.webhook_events DROP CONSTRAINT IF EXISTS webhook_events_event_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS webhook_events_tenant_event_key
  ON public.webhook_events (tenant_id, event_id);

-- Claim the next jobs to run: at most one per tenant, always that tenant's
-- oldest open job, so a tenant's events are applied in the order received.
-- A tenant whose oldest job is waiting for a retry waits with it; other
-- tenants are not held up. A job left in 'processing' longer than
-- p_stale_after (its worker died) can be claimed again.
CREATE OR REPLACE FUNCTION public.claim_square_webhook_jobs(
  p_limit integer DEFAULT 5,
  p_stale_after interval DEFAULT interval '10 minutes',
  p_tenant_id uuid DEFAULT NULL
)
RETURNS SETOF public.square_webhook_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- One claimer at a time, so two workers never take jobs for the same tenant.
  PERFORM pg_advisory_xact_lock(hashtext('claim_square_webhook_jobs'));

  RETURN QUERY
  WITH oldest_open AS (
    SELECT DISTINCT ON (j.tenant_id) j.*
    FROM public.square_webhook_jobs j
    WHERE j.status IN ('pending', 'processing')
      AND (p_tenant_id IS NULL OR j.tenant_id = p_tenant_id)
    ORDER BY j.tenant_id, j.received_at, j.id
  ),
  due AS (
    SELECT o.id
    FROM oldest_open o
    WHERE (o.status = 'pending' AND o.next_attempt_at <= now())
       OR (o.status = 'processing' AND o.locked_at < now() - p_stale_after)
    ORDER BY o.received_at
    LIMIT greatest(p_limit, 0)
  )
  UPDATE public.square_webhook_jobs j
  SET status = 'processing',
      attempts = j.attempts + 1,
      locked_at = now(),
      updated_at = now()
  FROM due
  WHERE j.id = due.id
  RETURNING j.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_square_webhook_jobs(integer, interval, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_square_webhook_jobs(integer, interval, uuid) TO service_role;

-- Called by pg_cron every minute. Calls the worker only when a job is due, so
-- an idle queue costs nothing. Does nothing until both Vault secrets exist:
--   square_webhook_worker_url    e.g. https://cafepulse.org/api/internal/square-webhooks/process
--   square_webhook_worker_secret the same value as SQUARE_WEBHOOK_WORKER_SECRET in the web app
CREATE OR REPLACE FUNCTION public.kick_square_webhook_worker()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url text;
  v_secret text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.square_webhook_jobs
    WHERE (status = 'pending' AND next_attempt_at <= now())
       OR (status = 'processing' AND locked_at < now() - interval '10 minutes')
  ) THEN
    RETURN;
  END IF;

  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'square_webhook_worker_url';
  SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets WHERE name = 'square_webhook_worker_secret';

  IF v_url IS NULL OR v_secret IS NULL THEN
    RAISE LOG 'kick_square_webhook_worker: Vault secrets not set; jobs are waiting';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 5000
  );
END;
$$;

REVOKE ALL ON FUNCTION public.kick_square_webhook_worker() FROM PUBLIC, anon, authenticated;

SELECT cron.unschedule('square_webhook_worker')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'square_webhook_worker');

SELECT cron.schedule(
  'square_webhook_worker',
  '* * * * *',
  $$ SELECT public.kick_square_webhook_worker(); $$
);

COMMIT;
