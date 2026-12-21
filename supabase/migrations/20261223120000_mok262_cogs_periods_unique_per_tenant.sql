-- MOK-262: a COGS period's date range only has to be unique within its tenant.
-- The old index was global, so two tenants could not both close the same month.
DROP INDEX IF EXISTS public.idx_cogs_periods_unique_range;

CREATE UNIQUE INDEX IF NOT EXISTS idx_cogs_periods_unique_range
  ON public.cogs_periods (tenant_id, start_at, end_at);
