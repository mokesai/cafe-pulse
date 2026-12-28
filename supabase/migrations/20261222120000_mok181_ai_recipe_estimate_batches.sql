-- MOK-181: background batches that ask the AI to estimate recipes for many products.
--
-- A batch holds one item per product. Items are claimed one at a time (claim_ai_recipe_batch_item)
-- so a resumed or overlapping run never estimates the same product twice. Only the service role
-- touches these tables; the admin API scopes every query by tenant.

CREATE TABLE IF NOT EXISTS public.ai_recipe_estimate_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'cancelled')),
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  total integer NOT NULL DEFAULT 0,
  estimated_cost_usd numeric(10,4),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

-- One running batch per tenant.
CREATE UNIQUE INDEX IF NOT EXISTS ai_recipe_estimate_batches_one_running
  ON public.ai_recipe_estimate_batches (tenant_id) WHERE status = 'running';

CREATE INDEX IF NOT EXISTS idx_ai_recipe_estimate_batches_tenant
  ON public.ai_recipe_estimate_batches (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.ai_recipe_estimate_batch_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  batch_id uuid NOT NULL REFERENCES public.ai_recipe_estimate_batches(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.cogs_products(id) ON DELETE CASCADE,
  position integer NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'done', 'skipped', 'failed')),
  estimate_id uuid REFERENCES public.ai_recipe_estimates(id) ON DELETE SET NULL,
  skip_reason text,
  error text,
  attempts integer NOT NULL DEFAULT 0,
  started_at timestamptz,
  finished_at timestamptz,
  UNIQUE (batch_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_recipe_estimate_batch_items_batch
  ON public.ai_recipe_estimate_batch_items (batch_id, status, position);

ALTER TABLE public.ai_recipe_estimate_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_recipe_estimate_batch_items ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE TRIGGER handle_updated_at_ai_recipe_estimate_batches
    BEFORE UPDATE ON public.ai_recipe_estimate_batches
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Claim the next queued item of a running batch (or one stuck in 'running' for 10+ minutes,
-- e.g. after a function timeout). Returns no row when there is nothing left to do.
CREATE OR REPLACE FUNCTION public.claim_ai_recipe_batch_item(p_tenant_id uuid, p_batch_id uuid)
RETURNS SETOF public.ai_recipe_estimate_batch_items
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE ai_recipe_estimate_batch_items i
     SET status = 'running', started_at = now(), attempts = i.attempts + 1
   WHERE i.id = (
     SELECT c.id
       FROM ai_recipe_estimate_batch_items c
       JOIN ai_recipe_estimate_batches b ON b.id = c.batch_id
      WHERE c.tenant_id = p_tenant_id
        AND c.batch_id = p_batch_id
        AND b.status = 'running'
        AND (c.status = 'queued'
             OR (c.status = 'running' AND c.started_at < now() - interval '10 minutes' AND c.attempts < 2))
      ORDER BY c.position
      LIMIT 1
      FOR UPDATE OF c SKIP LOCKED
   )
  RETURNING i.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_ai_recipe_batch_item(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_ai_recipe_batch_item(uuid, uuid) TO service_role;
