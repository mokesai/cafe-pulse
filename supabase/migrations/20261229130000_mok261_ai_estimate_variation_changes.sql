-- MOK-261: AI drafts propose changes for each variation (size, multi-pack, flavour), and
-- approving writes them as sellable recipe overrides together with the base recipe.

ALTER TABLE public.ai_recipe_estimates
  ADD COLUMN IF NOT EXISTS variation_changes jsonb;

-- p_variations: [{ sellable_id, ops: [{ op_type, target_inventory_item_id, new_inventory_item_id,
--                                       qty, unit, multiplier }] }]
-- Approves the base recipe (approve_ai_recipe_estimate), then for each variation ends its override
-- in effect now and writes a new version with the ops, all in this one transaction.
-- The caller has already checked the ops and left out variations with a hand-entered override
-- the operator chose to keep. Ops are stamped a microsecond apart so they apply in order.
CREATE OR REPLACE FUNCTION public.approve_ai_recipe_estimate_with_variations(
  p_tenant_id uuid,
  p_estimate_id uuid,
  p_lines jsonb,
  p_actor_id uuid,
  p_edited boolean,
  p_variations jsonb
) RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_recipe_id uuid;
  v_product_id uuid;
  v_now timestamptz := now();
  v_var jsonb;
  v_sellable_id uuid;
  v_version integer;
  v_override_id uuid;
BEGIN
  v_recipe_id := approve_ai_recipe_estimate(p_tenant_id, p_estimate_id, p_lines, p_actor_id, p_edited);
  SELECT product_id INTO v_product_id FROM ai_recipe_estimates WHERE id = p_estimate_id;

  FOR v_var IN SELECT * FROM jsonb_array_elements(coalesce(p_variations, '[]'::jsonb)) LOOP
    v_sellable_id := (v_var->>'sellable_id')::uuid;
    IF jsonb_array_length(coalesce(v_var->'ops', '[]'::jsonb)) = 0 THEN
      CONTINUE;
    END IF;
    PERFORM 1 FROM cogs_sellables
      WHERE id = v_sellable_id AND tenant_id = p_tenant_id AND product_id = v_product_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'variation_not_of_product' USING ERRCODE = 'P0001';
    END IF;

    UPDATE cogs_sellable_recipe_overrides
       SET effective_to = v_now, updated_at = v_now
     WHERE tenant_id = p_tenant_id
       AND sellable_id = v_sellable_id
       AND effective_from < v_now
       AND (effective_to IS NULL OR effective_to > v_now);

    SELECT coalesce(max(version), 0) + 1 INTO v_version
      FROM cogs_sellable_recipe_overrides
     WHERE tenant_id = p_tenant_id AND sellable_id = v_sellable_id;

    INSERT INTO cogs_sellable_recipe_overrides (tenant_id, sellable_id, version, effective_from, notes, approved_by)
    VALUES (p_tenant_id, v_sellable_id, v_version, v_now,
            format('AI-estimated per-variation change. Estimate %s.', p_estimate_id), p_actor_id)
    RETURNING id INTO v_override_id;

    INSERT INTO cogs_sellable_recipe_override_ops (
      tenant_id, override_id, op_type, target_inventory_item_id, new_inventory_item_id, qty, unit, multiplier, created_at
    )
    SELECT p_tenant_id, v_override_id,
           o.op->>'op_type',
           nullif(o.op->>'target_inventory_item_id', '')::uuid,
           nullif(o.op->>'new_inventory_item_id', '')::uuid,
           (o.op->>'qty')::numeric,
           o.op->>'unit',
           (o.op->>'multiplier')::numeric,
           v_now + (o.ord * interval '1 microsecond')
      FROM jsonb_array_elements(v_var->'ops') WITH ORDINALITY AS o(op, ord);
  END LOOP;

  RETURN v_recipe_id;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_ai_recipe_estimate_with_variations(uuid, uuid, jsonb, uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_ai_recipe_estimate_with_variations(uuid, uuid, jsonb, uuid, boolean, jsonb) TO service_role;
