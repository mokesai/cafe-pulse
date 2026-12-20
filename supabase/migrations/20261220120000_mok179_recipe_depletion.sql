-- MOK-179: deduct recipe ingredients from stock when a prepared item sells.
--
-- 1. Stock can hold fractions (0.4 oz of syrup per drink) and can go below zero.
--    Negative stock is a signal that a recipe or a count is wrong, so we keep it
--    visible instead of stopping at zero.
-- 2. stock_movements can point at the sale line that caused it, and one sale line
--    deducts each ingredient at most once (the idempotency key).
-- 3. sales_transaction_items gets a new impact type, 'recipe'.
-- 4. apply_sale_depletions() writes the movements and the stock changes in one
--    transaction, skipping any movement that was already written.

ALTER TABLE public.inventory_items
  DROP CONSTRAINT IF EXISTS inventory_items_current_stock_check;

ALTER TABLE public.inventory_items
  ALTER COLUMN current_stock TYPE numeric(14,4) USING current_stock::numeric;

ALTER TABLE public.stock_movements
  ALTER COLUMN quantity_change TYPE numeric(14,4) USING quantity_change::numeric,
  ALTER COLUMN previous_stock TYPE numeric(14,4) USING previous_stock::numeric,
  ALTER COLUMN new_stock TYPE numeric(14,4) USING new_stock::numeric;

ALTER TABLE public.stock_movements
  ADD COLUMN IF NOT EXISTS sales_transaction_item_id uuid
    REFERENCES public.sales_transaction_items(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.stock_movements.sales_transaction_item_id IS
  'The sale line that caused this movement (MOK-179). With inventory_item_id it is unique per tenant, so a sale is never deducted twice.';

CREATE UNIQUE INDEX IF NOT EXISTS stock_movements_sale_line_item_uniq
  ON public.stock_movements (tenant_id, sales_transaction_item_id, inventory_item_id)
  WHERE sales_transaction_item_id IS NOT NULL;

ALTER TABLE public.sales_transaction_items
  DROP CONSTRAINT IF EXISTS sales_transaction_items_impact_type_check;

ALTER TABLE public.sales_transaction_items
  ADD CONSTRAINT sales_transaction_items_impact_type_check
  CHECK (impact_type IN ('auto', 'manual', 'ignored', 'recipe'));

-- p_movements: [{ sales_transaction_item_id, inventory_item_id, quantity, unit_cost, reference_id, notes }]
-- quantity is the amount to deduct (positive). Returns how many movements were newly applied.
CREATE OR REPLACE FUNCTION public.apply_sale_depletions(
  p_tenant_id uuid,
  p_movements jsonb
) RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  m jsonb;
  v_item_id uuid;
  v_line_id uuid;
  v_qty numeric;
  v_prev numeric;
  v_movement_id uuid;
  v_applied integer := 0;
BEGIN
  FOR m IN SELECT * FROM jsonb_array_elements(coalesce(p_movements, '[]'::jsonb))
  LOOP
    v_item_id := (m->>'inventory_item_id')::uuid;
    v_line_id := (m->>'sales_transaction_item_id')::uuid;
    v_qty := (m->>'quantity')::numeric;
    IF v_item_id IS NULL OR v_line_id IS NULL OR v_qty IS NULL OR v_qty <= 0 THEN
      CONTINUE;
    END IF;

    -- Lock the row and check it belongs to this tenant.
    SELECT current_stock INTO v_prev
      FROM inventory_items
     WHERE id = v_item_id AND tenant_id = p_tenant_id
     FOR UPDATE;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    INSERT INTO stock_movements (
      tenant_id, inventory_item_id, movement_type, quantity_change,
      previous_stock, new_stock, unit_cost, reference_id, notes, sales_transaction_item_id
    ) VALUES (
      p_tenant_id, v_item_id, 'sale', -v_qty,
      coalesce(v_prev, 0), coalesce(v_prev, 0) - v_qty,
      nullif(m->>'unit_cost', '')::numeric, m->>'reference_id', m->>'notes', v_line_id
    )
    ON CONFLICT (tenant_id, sales_transaction_item_id, inventory_item_id)
      WHERE sales_transaction_item_id IS NOT NULL
      DO NOTHING
    RETURNING id INTO v_movement_id;

    IF v_movement_id IS NULL THEN
      CONTINUE; -- already deducted for this sale line
    END IF;

    UPDATE inventory_items
       SET current_stock = coalesce(current_stock, 0) - v_qty,
           updated_at = now()
     WHERE id = v_item_id AND tenant_id = p_tenant_id;

    v_applied := v_applied + 1;
    v_movement_id := NULL;
  END LOOP;

  RETURN v_applied;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_sale_depletions(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_sale_depletions(uuid, jsonb) TO service_role;
