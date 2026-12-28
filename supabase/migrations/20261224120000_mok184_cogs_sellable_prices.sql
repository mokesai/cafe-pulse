-- MOK-184: Square menu prices per sellable, dated so past periods keep the price
-- that applied then. Written by the COGS catalog sync; read by the margins view.

BEGIN;

CREATE TABLE IF NOT EXISTS public.cogs_sellable_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  sellable_id uuid NOT NULL REFERENCES public.cogs_sellables(id) ON DELETE CASCADE,
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  currency text NOT NULL DEFAULT 'USD',
  source text NOT NULL DEFAULT 'square_catalog' CHECK (source IN ('square_catalog', 'simulation')),
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_to timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to > effective_from)
);

COMMENT ON TABLE public.cogs_sellable_prices IS
  'MOK-184: menu sale price per sellable (Square ITEM_VARIATION price_money). At most one open row (effective_to IS NULL) per sellable.';

-- One current price per sellable.
CREATE UNIQUE INDEX IF NOT EXISTS uq_cogs_sellable_prices_open
  ON public.cogs_sellable_prices (tenant_id, sellable_id)
  WHERE effective_to IS NULL;

CREATE INDEX IF NOT EXISTS idx_cogs_sellable_prices_lookup
  ON public.cogs_sellable_prices (tenant_id, sellable_id, effective_from DESC);

-- Service role only, like the other COGS tables written by server routes.
ALTER TABLE public.cogs_sellable_prices ENABLE ROW LEVEL SECURITY;

COMMIT;
