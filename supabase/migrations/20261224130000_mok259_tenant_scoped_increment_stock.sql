-- MOK-259: receiving adds stock only to the caller's tenant.
--
-- The old increment_inventory_stock(item_id, quantity integer) updated any row by id, with no
-- tenant check, took whole numbers only (a pack row counted in packs can receive 0.5 of a case)
-- and wrote no stock movement. Its only caller is purchase-order receiving, which this release
-- moves to the new signature, as it does invoice confirm.

DROP FUNCTION IF EXISTS public.increment_inventory_stock(uuid, integer);

CREATE OR REPLACE FUNCTION public.increment_inventory_stock(
  p_tenant_id uuid,
  p_item_id uuid,
  p_quantity numeric,
  p_notes text DEFAULT NULL,
  p_reference_id text DEFAULT NULL,
  p_actor_id uuid DEFAULT NULL,
  p_unit_cost numeric DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_previous numeric;
  v_new numeric;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'increment_inventory_stock: tenant id is required';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'increment_inventory_stock: quantity must be positive';
  END IF;

  SELECT current_stock INTO v_previous
  FROM public.inventory_items
  WHERE id = p_item_id AND tenant_id = p_tenant_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'increment_inventory_stock: item % not found for tenant %', p_item_id, p_tenant_id
      USING ERRCODE = 'no_data_found';
  END IF;

  v_new := COALESCE(v_previous, 0) + p_quantity;

  UPDATE public.inventory_items
  SET current_stock = v_new,
      last_restocked_at = timezone('utc', now()),
      updated_at = timezone('utc', now())
  WHERE id = p_item_id AND tenant_id = p_tenant_id;

  INSERT INTO public.stock_movements (
    tenant_id, inventory_item_id, movement_type, quantity_change,
    previous_stock, new_stock, unit_cost, reference_id, notes, created_by
  ) VALUES (
    p_tenant_id, p_item_id, 'purchase', p_quantity,
    COALESCE(v_previous, 0), v_new, p_unit_cost, p_reference_id, p_notes, p_actor_id
  );

  RETURN v_new;
END;
$function$;

REVOKE ALL ON FUNCTION public.increment_inventory_stock(uuid, uuid, numeric, text, text, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_inventory_stock(uuid, uuid, numeric, text, text, uuid, numeric) TO service_role;
