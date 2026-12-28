-- MOK-262: date recipe-depletion stock movements at the time of the sale, not when the sales
-- sync ran. Point-in-time inventory (period close, valuations) reverses movements by created_at,
-- so a sale synced the next morning, or simulated history, landed in the wrong period.
-- Same function as MOK-179 with an optional created_at per movement.

-- p_movements: [{ sales_transaction_item_id, inventory_item_id, quantity, unit_cost, reference_id, notes, created_at? }]
-- created_at (optional): when the sale happened; the movement is dated then. Defaults to now().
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
      previous_stock, new_stock, unit_cost, reference_id, notes, sales_transaction_item_id, created_at
    ) VALUES (
      p_tenant_id, v_item_id, 'sale', -v_qty,
      coalesce(v_prev, 0), coalesce(v_prev, 0) - v_qty,
      nullif(m->>'unit_cost', '')::numeric, m->>'reference_id', m->>'notes', v_line_id,
      coalesce(nullif(m->>'created_at', '')::timestamptz, now())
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
