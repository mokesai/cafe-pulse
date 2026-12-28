-- MOK-180: AI recipe review.
--
-- 1. ai_recipe_estimates.product_id links an estimate to its cogs_products row. Before this,
--    generate stored the product's uuid in square_product_id and approve looked it up as a
--    Square id, found nothing, and created a duplicate empty product for the recipe.
-- 2. approve_ai_recipe_estimate() promotes an estimate in one transaction: ends the product's
--    current recipe, writes the new recipe and its lines, and marks the estimate approved.

ALTER TABLE public.ai_recipe_estimates
  ADD COLUMN IF NOT EXISTS product_id uuid REFERENCES public.cogs_products(id) ON DELETE CASCADE;

-- Backfill: square_product_id held either the product uuid (generate) or a Square item id.
UPDATE public.ai_recipe_estimates e
   SET product_id = p.id
  FROM public.cogs_products p
 WHERE e.product_id IS NULL
   AND p.tenant_id = e.tenant_id
   AND (p.id::text = e.square_product_id OR p.square_item_id = e.square_product_id);

-- square_product_id now always holds the Square item id (generate upserts on it).
UPDATE public.ai_recipe_estimates e
   SET square_product_id = p.square_item_id
  FROM public.cogs_products p
 WHERE p.id = e.product_id
   AND e.square_product_id <> p.square_item_id
   AND NOT EXISTS (
     SELECT 1 FROM public.ai_recipe_estimates o
      WHERE o.tenant_id = e.tenant_id AND o.square_product_id = p.square_item_id
   );

CREATE INDEX IF NOT EXISTS idx_ai_recipe_estimates_product
  ON public.ai_recipe_estimates (tenant_id, product_id);

COMMENT ON COLUMN public.ai_recipe_estimates.product_id IS
  'The cogs_products row this estimate is for (MOK-180). square_product_id holds its Square item id.';

-- p_lines: [{ inventory_item_id, qty, unit, loss_pct }], already validated by the caller.
-- Returns the new recipe id. Raises if the estimate is not pending for this tenant.
CREATE OR REPLACE FUNCTION public.approve_ai_recipe_estimate(
  p_tenant_id uuid,
  p_estimate_id uuid,
  p_lines jsonb,
  p_actor_id uuid,
  p_edited boolean
) RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_estimate ai_recipe_estimates%ROWTYPE;
  v_now timestamptz := now();
  v_version integer;
  v_recipe_id uuid;
BEGIN
  SELECT * INTO v_estimate
    FROM ai_recipe_estimates
   WHERE id = p_estimate_id AND tenant_id = p_tenant_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'estimate_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_estimate.review_status NOT IN ('pending', 'edited') THEN
    RAISE EXCEPTION 'estimate_not_pending' USING ERRCODE = 'P0001';
  END IF;
  IF v_estimate.product_id IS NULL THEN
    RAISE EXCEPTION 'estimate_has_no_product' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'no_recipe_lines' USING ERRCODE = 'P0001';
  END IF;

  -- End the recipe in effect now; recipes that start later are left alone.
  UPDATE cogs_product_recipes
     SET effective_to = v_now, updated_at = v_now
   WHERE tenant_id = p_tenant_id
     AND product_id = v_estimate.product_id
     AND effective_from < v_now
     AND (effective_to IS NULL OR effective_to > v_now);

  SELECT coalesce(max(version), 0) + 1 INTO v_version
    FROM cogs_product_recipes
   WHERE tenant_id = p_tenant_id AND product_id = v_estimate.product_id;

  INSERT INTO cogs_product_recipes (
    tenant_id, product_id, version, effective_from, yield_qty, yield_unit, notes, approved_by
  ) VALUES (
    p_tenant_id, v_estimate.product_id, v_version, v_now, 1, 'each',
    format('AI-estimated recipe (%s), approved%s. Estimate %s.',
           coalesce(v_estimate.ai_model, 'unknown model'),
           CASE WHEN p_edited THEN ' with edits' ELSE '' END,
           v_estimate.id),
    p_actor_id
  ) RETURNING id INTO v_recipe_id;

  INSERT INTO cogs_product_recipe_lines (tenant_id, recipe_id, inventory_item_id, qty, unit, loss_pct)
  SELECT p_tenant_id, v_recipe_id,
         (l->>'inventory_item_id')::uuid,
         (l->>'qty')::numeric,
         l->>'unit',
         coalesce((l->>'loss_pct')::numeric, 0)
    FROM jsonb_array_elements(p_lines) AS l;

  UPDATE ai_recipe_estimates
     SET review_status = 'approved',
         reviewed_by = p_actor_id,
         reviewed_at = v_now,
         promoted_recipe_id = v_recipe_id,
         approved_ingredients = CASE WHEN p_edited THEN p_lines ELSE NULL END
   WHERE id = p_estimate_id;

  RETURN v_recipe_id;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_ai_recipe_estimate(uuid, uuid, jsonb, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_ai_recipe_estimate(uuid, uuid, jsonb, uuid, boolean) TO service_role;
